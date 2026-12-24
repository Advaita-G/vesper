import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findProgram } from '../builder/sandbox.mjs';
import { digest, readJson, writeJsonAtomic } from './journal.mjs';

export const MODEL_ID = 'claude-cli';

const STRIPPED_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'SONAR_TOKEN'];
const PLAN_LIMIT = /usage limit|rate limit|limit reached|hit your (?:[\w-]+ )?limit|out of (?:extra )?usage|quota|credit balance|plan limit|overage/i;
const TRANSIENT = /overloaded|temporar|timed? ?out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|network|\b5\d\d\b/i;
const MAX_OUTPUT_BYTES = 2_000_000;
const ATTEMPTS = 2; // the first try plus one retry for a transient failure

export class ModelCallError extends Error {
  /** kind: transient | plan_limit | invalid_output | failed */
  constructor(kind, message, { resetAt = null } = {}) {
    super(message);
    this.name = 'ModelCallError';
    this.kind = kind;
    this.resetAt = resetAt; // ISO time when a plan limit ends, if the reply said so
  }
}

// ---------- The plan limit ----------

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1_440;
const RESET_EPOCH = /\|(\d{10})\b/;
const RESET_TIME = /\bresets?\b[^()\n]{0,30}?\b(\d{1,2})(?::(\d{2}))? ?(am|pm)\b/i;
const RESET_DAY = /\bresets?\b[^()\n\d]{0,20}?\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6} (\d{1,2})\b/i;
const ZONE = /\(([A-Za-z_]{2,30}(?:\/[A-Za-z_+-]{1,30}){0,2})\)/;

function clockIn(timeZone) {
  const options = { month: 'short', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' };
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat('en-US', options); // an unknown zone: read the time as local
  }
}

function wantedTime(text) {
  const time = RESET_TIME.exec(text);
  if (!time) return null;
  const day = RESET_DAY.exec(text);
  const hour = (Number(time[1]) % 12) + (time[3].toLowerCase() === 'pm' ? 12 : 0);
  return { hour, minute: Number(time[2] ?? 0), month: day?.[1].toLowerCase() ?? null, day: day ? Number(day[2]) : null };
}

/** The next minute at which a clock in this zone shows the wanted time. This also holds when clocks change. */
function nextMoment(wanted, clock, now) {
  const start = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  const minutes = wanted.day === null ? DAY_MINUTES + 60 : 9 * DAY_MINUTES;
  for (let i = 0; i <= minutes; i += 1) {
    const at = start + i * MINUTE_MS;
    const parts = Object.fromEntries(clock.formatToParts(at).map(({ type, value }) => [type, value]));
    const isTime = Number(parts.hour) === wanted.hour && Number(parts.minute) === wanted.minute;
    const isDay = wanted.day === null || (Number(parts.day) === wanted.day && parts.month.toLowerCase() === wanted.month);
    if (isTime && isDay) return at;
  }
  return null;
}

function resetTime(text, now) {
  const epoch = RESET_EPOCH.exec(text);
  if (epoch) return Number(epoch[1]) * 1000;
  const wanted = wantedTime(text);
  return wanted ? nextMoment(wanted, clockIn(ZONE.exec(text)?.[1]), now) : null;
}

/** Null when a text says nothing about a plan limit, else { resetAt }: an ISO time one minute after the reset, or null. */
export function planLimit(text, now = Date.now()) {
  if (!PLAN_LIMIT.test(text)) return null;
  const at = resetTime(text, now);
  return { resetAt: at === null ? null : new Date(at + MINUTE_MS).toISOString() };
}

/** The environment the claude process gets: no API credentials, so it can only use the signed-in plan. */
export function childEnv(env = process.env) {
  const clean = { ...env };
  for (const name of STRIPPED_ENV) delete clean[name];
  return clean;
}

/**
 * Hard cap on model calls for a whole run. The count is saved before each
 * call starts, so a restart or a killed call can never hide a spent call.
 */
export class ModelBudget {
  constructor(file, max) {
    if (!Number.isInteger(max) || max < 0) throw new RangeError('maxModelCalls must be a non-negative integer');
    this.file = file;
    this.max = max;
  }

  #read() {
    return readJson(this.file, { used: 0, hold: null });
  }

  get used() {
    return this.#read().used;
  }

  get hold() {
    return this.#read().hold;
  }

  /** Take one call. Returns {ok:true} or {ok:false, reason}. */
  reserve() {
    const state = this.#read();
    if (state.hold) return { ok: false, reason: state.hold.reason };
    if (state.used >= this.max) return { ok: false, reason: 'budget_spent' };
    writeJsonAtomic(this.file, { ...state, used: state.used + 1 });
    return { ok: true, used: state.used + 1 };
  }

  /** Stop all further calls, for example after the plan limit. */
  setHold(reason, { resetAt = null, now = Date.now() } = {}) {
    writeJsonAtomic(this.file, { ...this.#read(), hold: { reason, at: new Date(now).toISOString(), resetAt } });
  }

  /** Allow calls again. The count stays. */
  clearHold() {
    writeJsonAtomic(this.file, { ...this.#read(), hold: null });
  }
}

/**
 * The image files a request may show the model. Each must be a real absolute path without
 * characters that mean something in a permission rule, so a rule names exactly one file.
 */
function imagePaths(images = []) {
  const isUsable = (file) => {
    if (typeof file !== 'string' || !path.isAbsolute(file) || !/\.(?:jpe?g|png)$/i.test(file) || /[()[\]{}*?!,\\\r\n]/.test(file)) return false;
    try {
      return realpathSync(file) === file && statSync(file).isFile();
    } catch {
      return false;
    }
  };
  if (!Array.isArray(images) || !images.every(isUsable)) throw new ModelCallError('failed', `not usable image files: ${JSON.stringify(images)}`);
  return images;
}

/**
 * Run `claude` in print mode with JSON output; the prompt goes in on stdin. Without images
 * it has no tools. With images it has only Read, allowed for exactly those files, and it
 * starts in an empty folder because Read needs no permission inside the working folder.
 */
export async function runClaude({ images = [], ...options }) {
  if (images.length === 0) return spawnClaude({ ...options, tools: ['--tools', ''] });
  const cwd = mkdtempSync(path.join(tmpdir(), 'vesper-view-'));
  const rules = images.map((file) => `Read(/${file})`); // a rule for an absolute path starts with "//"
  try {
    return await spawnClaude({ ...options, cwd, tools: ['--tools', 'Read', '--allowedTools', ...rules, '--strict-mcp-config'] });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function spawnClaude({ prompt, timeoutMs, model = null, command = 'claude', signal, tools, cwd }) {
  const args = ['-p', '--output-format', 'json', ...tools, '--setting-sources', '', '--no-session-persistence'];
  if (model) args.push('--model', model);
  const env = childEnv();
  const program = path.isAbsolute(command) ? command : findProgram(command, env.PATH ?? '');
  return new Promise((resolve, reject) => {
    if (!program) {
      reject(new ModelCallError('failed', `${command} could not start: spawn ${command} ENOENT`));
      return;
    }
    const child = spawn(program, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: false, env });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    signal?.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
    const keep = (text, chunk) => (text.length < MAX_OUTPUT_BYTES ? text + chunk : text);
    child.stdout.on('data', (chunk) => {
      stdout = keep(stdout, chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = keep(stderr, chunk);
    });
    child.stdin.on('error', () => {}); // a process that exits early closes the pipe
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new ModelCallError(error.code === 'EAGAIN' ? 'transient' : 'failed', `${command} could not start: ${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.end(prompt);
  });
}

const textOf = (message) => (typeof message.content === 'string'
  ? message.content
  : message.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n'));

/** Omega hands an agent step the previous tool result; the agent should see only that tool's content. */
function unwrapBrief(text) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && typeof value.name === 'string' && 'ok' in value && 'content' in value) {
      return typeof value.content === 'string' ? value.content : JSON.stringify(value.content);
    }
  } catch {
    // plain text input
  }
  return text;
}

/** Take off a code fence around the whole text, if there is one. */
function withoutFence(text) {
  if (!text.startsWith('```') || !text.endsWith('\n```')) return text;
  const inside = text.slice(text.startsWith('```json') ? 7 : 3, -4);
  const space = inside.slice(0, inside.length - inside.trimStart().length);
  const lineEnd = space.lastIndexOf('\n');
  return lineEnd === -1 ? text : inside.slice(lineEnd + 1); // the opening fence has a line of its own
}

function parseJson(text) {
  const bare = withoutFence(text.trim());
  let value;
  try {
    value = JSON.parse(bare);
  } catch {
    throw new ModelCallError('invalid_output', 'reply is not a single JSON value');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ModelCallError('invalid_output', 'reply must be one JSON object');
  }
  return value;
}

function exitError(code, detail, now) {
  const message = `claude exited with ${code}: ${detail.slice(0, 300) || 'no output'}`;
  const limit = planLimit(detail, now);
  if (limit) return new ModelCallError('plan_limit', message, limit);
  return new ModelCallError(TRANSIENT.test(detail) ? 'transient' : 'failed', message);
}

/** Turn the CLI result into the model's text, or throw a classified error. */
function readReply({ code, stdout, stderr, timedOut }, timeoutMs, now) {
  if (timedOut) throw new ModelCallError('transient', `claude timed out after ${timeoutMs} ms`);
  let envelope = null;
  try {
    envelope = JSON.parse(stdout);
    if (Array.isArray(envelope)) envelope = envelope.find((item) => item?.type === 'result') ?? null;
  } catch {
    envelope = null;
  }
  const detail = `${typeof envelope?.result === 'string' ? envelope.result : ''} ${stderr}`.trim();
  if (code !== 0 || envelope?.is_error) throw exitError(code, detail, now);
  if (typeof envelope?.result !== 'string') throw new ModelCallError('failed', 'claude returned no result text');
  return envelope.result;
}

/**
 * The Omega ModelProvider for the real model. Each agent has an output
 * validator; a reply that is not one valid JSON object is an error.
 * When the budget is spent or the plan limit is hit, generate() returns
 * {"hold": reason} instead of calling the model.
 */
export function createClaudeCliProvider({
  budget, validators, execute = runClaude, timeoutMs = 180_000, model = null, cacheDir = null, onCall = () => {}, now = Date.now,
}) {
  const respond = (content) => ({ content });
  const holdReply = (reason) => respond(JSON.stringify({ hold: reason }));

  return {
    id: MODEL_ID,
    supports: ['text'],

    async generate(request) {
      const agentId = request.agent.id;
      const validate = validators[agentId];
      if (!validate) throw new Error(`no output validator for agent ${agentId}`);

      const system = request.messages.filter((m) => m.role === 'system' || m.role === 'developer').map(textOf).join('\n\n');
      const lastUser = [...request.messages].reverse().find((m) => m.role === 'user');
      const brief = unwrapBrief(lastUser ? textOf(lastUser) : '');
      let briefValue = null;
      try {
        briefValue = JSON.parse(brief);
      } catch {
        briefValue = null;
      }
      const images = imagePaths(briefValue?.images);
      const look = images.length > 0 ? `\n\n## Images\nOpen each of these files with Read before you answer:\n${images.join('\n')}` : '';
      const prompt = `${system}${look}\n\n## Input\n${brief}\n\nAnswer with exactly one JSON object and nothing else: no prose, no code fence.`;
      const base = { agentId, caseId: request.metadata?.caseId ?? null, unit: request.metadata?.unit ?? null, inputDigest: digest(briefValue ?? brief) };

      // A finished answer whose checkpoint was lost to a crash is reused, not paid for twice.
      const cacheFile = cacheDir ? path.join(cacheDir, `${digest([agentId, request.metadata?.unit ?? null, prompt])}.json`) : null;
      const cached = cacheFile ? readJson(cacheFile) : null;
      if (cached) {
        onCall({ ...base, outcome: 'cache_hit', attempt: 0, elapsedMs: 0 });
        return respond(cached.content);
      }

      for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
        const slot = budget.reserve();
        if (!slot.ok) {
          onCall({ ...base, outcome: 'hold', reason: slot.reason, attempt, elapsedMs: 0 });
          return holdReply(slot.reason);
        }
        const started = Date.now();
        try {
          const reply = await execute({ prompt, images, timeoutMs, model, signal: request.signal });
          const value = parseJson(readReply(reply, timeoutMs, now()));
          const problems = validate(value, briefValue);
          if (problems.length > 0) throw new ModelCallError('invalid_output', problems.join('; '));
          const content = JSON.stringify(value);
          if (cacheFile) writeJsonAtomic(cacheFile, { content });
          onCall({ ...base, outcome: 'ok', attempt, elapsedMs: Date.now() - started, callsUsed: slot.used, outputDigest: digest(value) });
          return respond(content);
        } catch (error) {
          const kind = error.kind ?? 'failed';
          onCall({ ...base, outcome: kind, reason: error.message, attempt, elapsedMs: Date.now() - started, callsUsed: slot.used });
          if (kind === 'plan_limit') {
            budget.setHold('plan_limit', { resetAt: error.resetAt, now: now() });
            return holdReply('plan_limit');
          }
          if (kind !== 'transient' || attempt === ATTEMPTS) throw error;
        }
      }
      throw new ModelCallError('failed', 'unreachable');
    },
  };
}
