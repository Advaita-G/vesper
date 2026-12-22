import { childEnv } from '../night/model.mjs';
import { runProcess } from './sandbox.mjs';

const DEFAULTS = { TIRION_BUILD_PROVIDER_PROFILE: 'claude_code', TIRION_BUILD_BASE_MODEL: 'claude-opus-5-6' };
const KILL_GRACE_MS = 5_000; // lets Tirion write its result after its own timeout
const TIMEOUT_EXIT = 143;
const SECRET_NAME = /(?:TOKEN|SECRET|PASSWORD|API_KEY)$/i;
const OWN_NAME = /^(?:CLAUDE_CODE|TIRION)_/;
const LOGIN = /not (?:signed|logged) in|sign in|log in|login|unauthori[sz]ed|authenticat|credential|\b401\b/i;
const MAX_JSON_ATTEMPTS = 500;

export class TirionError extends Error {
  /** kind: missing | login */
  constructor(kind, message) {
    super(message);
    this.name = 'TirionError';
    this.kind = kind;
  }
}

/** Index of the brace that closes the one at start, or -1. */
function closingBrace(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (char === '\\') i += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseAt(text, start) {
  const end = closingBrace(text, start);
  if (end === -1) return null;
  try {
    return { value: JSON.parse(text.slice(start, end + 1)), end };
  } catch {
    return null; // braces in prose or code, not JSON
  }
}

/** The last complete JSON object in a text that may also hold prose or a code fence. null when there is none. */
export function lastJsonObject(text) {
  const source = String(text ?? '');
  let found = null;
  let start = source.indexOf('{');
  for (let tries = 0; start !== -1 && tries < MAX_JSON_ATTEMPTS; tries += 1) {
    const parsed = parseAt(source, start);
    if (parsed) found = parsed.value;
    start = source.indexOf('{', parsed ? parsed.end + 1 : start + 1);
  }
  return found;
}

/** Tirion runs project tests, so it gets none of Vesper's own secrets. */
function tirionEnv(overrides) {
  const clean = Object.entries(childEnv()).filter(([name]) => OWN_NAME.test(name) || !SECRET_NAME.test(name));
  return { ...Object.fromEntries(clean), ...DEFAULTS, ...overrides };
}

function buildArgs(workspace, timeoutMs) {
  const seconds = Math.max(1, Math.floor(timeoutMs / 1000));
  return ['-C', workspace, '--mode', 'build', '--timeout', String(seconds), '--prompt', '-', '--format', 'result-json',
    '--prompt-permission-mode', 'allow-and-record'];
}

function checkLogin(reply, result, outcome) {
  if (reply.code === 0 || reply.timedOut || ['completed', 'incomplete'].includes(outcome)) return;
  const detail = `${JSON.stringify(result?.error ?? '')} ${JSON.stringify(result?.exit_classification ?? '')} ${reply.stderr}`;
  if (LOGIN.test(detail)) {
    throw new TirionError('login', `Tirion could not sign in. Run "tirion auth login", then try again. ${detail.trim().slice(0, 300)}`);
  }
}

/**
 * Give Tirion one job. The exit code, outcome and text are only for the log: Tirion can
 * report "incomplete" after perfect work, so the caller must judge by git and the tests.
 */
export async function runTirion({ command = 'tirion', workspace, prompt, timeoutMs, env = {}, execute = runProcess }) {
  let reply;
  try {
    reply = await execute(command, buildArgs(workspace, timeoutMs), {
      cwd: workspace, env: tirionEnv(env), input: prompt, timeoutMs: timeoutMs + KILL_GRACE_MS,
    });
  } catch (error) {
    if (!['ENOENT', 'EACCES'].includes(error.code)) throw error;
    throw new TirionError('missing', `Tirion could not start (${command}). Install it or fix its path in the settings.`);
  }
  const result = lastJsonObject(reply.stdout);
  const outcome = result?.outcome?.status ?? (typeof result?.outcome === 'string' ? result.outcome : null);
  checkLogin(reply, result, outcome);
  return {
    exitCode: reply.code,
    outcome,
    sessionId: result?.session_id ?? null,
    text: typeof result?.final_text === 'string' ? result.final_text : '',
    timedOut: reply.timedOut || reply.code === TIMEOUT_EXIT,
  };
}
