#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineTool, defineWorkflow, inputStep, outputStep, toolStep,
} from '@future-agi/omega-core';
import { checkApplication } from '../apply/checker.mjs';
import { writeApplication } from '../apply/writer.mjs';
import { STEPS, proveBug } from '../builder/fix.mjs';
import { RepoError, chooseRepo } from '../builder/repo.mjs';
import { reviewFix } from '../builder/review.mjs';
import { runProcess, sandboxAvailable } from '../builder/sandbox.mjs';
import { lastJsonObject, runTirion } from '../builder/tirion.mjs';
import { checkSonar } from '../doctor.mjs';
import { fillForm, planFill } from '../forms/fill.mjs';
import { readForm } from '../forms/read-form.mjs';
import { loadCompanies, scoutJobs } from '../jobs/boards.mjs';
import { pickJobs, verifyQuote } from '../jobs/picker.mjs';
import { postText } from '../jobs/rules.mjs';
import { ProfileStore } from '../profile/profile.mjs';
import { ConfigError, checkStopAt, loadConfig, runFolder } from './config.mjs';
import { Journal, acquireLock, digest, readJson, writeJsonAtomic } from './journal.mjs';
import {
  MODEL_ID, ModelBudget, childEnv, createClaudeCliProvider, planLimit,
} from './model.mjs';
import { RunStore, safe } from './store.mjs';

// One night, no one present. It prepares applications and never sends or submits anything:
//   node src/night/shift.mjs --config vesper.config.json --run runs/<id> [--resume] [--practice]

const MINUTE_MS = 60_000;
const HEARTBEAT_MS = 5 * MINUTE_MS;
const RETRY_LIMIT_MS = 30 * MINUTE_MS; // when the plan limit names no reset time
const RECHECK_MS = 120 * MINUTE_MS;
const WATCH_MS = 60 * MINUTE_MS; // when every board was read, look again for posts that are new
const WRITING_MS = 8 * MINUTE_MS; // kept free for each application that still needs its email
const MIN_BUILD_MS = 10 * MINUTE_MS;
const PAGE_TIMEOUT_MS = 45_000;
const MAX_REPOS = 3; // the first repo plus two more tries later in the night
const MAX_PER_COMPANY = 2;
const MAX_EXCERPT = 3_000;
const UNFINISHED = ['finalist', 'proof_done', 'drafted', 'needs_redraft'];
const SETTLED = ['ready', 'needs_answer'];
const ROLES = ['scout', 'picker', 'builder', 'writer', 'checker'];
const ROLE_PROMPTS = { picker: 'pick-jobs', writer: 'write-application', checker: 'check-application' };

/** No AI call is possible now. reason: budget_spent | plan_limit */
class HoldError extends Error {
  constructor(reason, resetAt = null) {
    super(`AI calls are on hold: ${reason}`);
    this.name = 'HoldError';
    this.reason = reason;
    this.resetAt = resetAt;
  }
}

class StopTimeError extends Error {
  name = 'StopTimeError';
}

const byScore = (a, b) => (b.decision?.score ?? 0) - (a.decision?.score ?? 0);
const isUnfinished = (c) => c.decision?.fit === 'finalist' && UNFINISHED.includes(c.status);
const isSettled = (c) => c.decision?.fit === 'finalist' && SETTLED.includes(c.status);
const noProof = (reason, repo = '') => ({ status: 'none', reason, repo, checks: [], attempts: 0, minutes: 0 });

// ---------- Model calls inside the modules ----------

/**
 * Run a module function with the answers it has so far. When it asks for one more, the run
 * ends as { request }. So every model call is its own Omega step with its own checkpoint,
 * and after a restart the module goes on from the saved answers. The modules have no other effects.
 */
export function play(run, replies) {
  return new Promise((resolve) => {
    let asked = 0;
    const ask = (prompt, input) => {
      const reply = replies[asked];
      asked += 1;
      if (reply?.error) return Promise.reject(new Error(reply.error));
      if (reply) return Promise.resolve(structuredClone(reply.value));
      resolve({ request: { prompt, input } });
      return new Promise(() => {}); // this run is dropped; the next one has the answer
    };
    Promise.resolve().then(() => run(ask)).then((value) => resolve({ value }), (error) => resolve({ error }));
  });
}

const readPrompt = (name) => readFileSync(new URL(`../../prompts/${name}.md`, import.meta.url), 'utf8').trim();

/** The section of prompts/agents.md with this heading. */
function readRole(text, role) {
  const section = text.split(/^## /m).find((part) => part.startsWith(`${role}\n`));
  if (!section) throw new Error(`prompts/agents.md has no section "## ${role}"`);
  return section.slice(role.length).trim();
}

function agentSpecs() {
  const text = readPrompt('agents');
  return ROLES.map((id) => {
    const parts = [readRole(text, id), ROLE_PROMPTS[id] && readPrompt(ROLE_PROMPTS[id])];
    return { id, name: id, instructions: parts.filter(Boolean).join('\n\n'), model: MODEL_ID, tools: [], modalities: ['text'] };
  });
}

const needsList = (name) => (value) => (Array.isArray(value[name]) ? [] : [`"${name}" must be a list`]);
const VALIDATORS = {
  scout: needsList('drop'),
  picker: needsList('decisions'),
  builder: needsList('order'),
  writer: needsList('claims'),
  checker: needsList('problems'),
};

/** Leave out posts that are plainly no open internship. A post goes only with a real quote from it. */
async function sortListings(ask, prompt, jobs) {
  const posts = jobs.map(({ id, company, title, location, description }) => ({
    id, company, title, location, description: String(description ?? '').slice(0, MAX_EXCERPT),
  }));
  const reply = await ask(prompt, { jobs: posts }).catch(() => ({ drop: [] })); // without an answer every post stays
  const answers = new Map(reply.drop.map((item) => [item?.jobId, item]));
  const isDropped = (job) => {
    const answer = answers.get(job.id);
    return typeof answer?.why === 'string' && answer.why.trim() !== '' && verifyQuote(answer.quote, postText(job));
  };
  return {
    kept: jobs.filter((job) => !isDropped(job)),
    dropped: jobs.filter(isDropped).map((job) => ({ job, why: answers.get(job.id).why, quote: answers.get(job.id).quote })),
  };
}

/** Put the repos in the order the Builder wants to look at them. Unknown names are ignored. */
async function orderRepos(ask, prompt, { job, facts, repos }) {
  const skills = facts.filter((fact) => fact.status === 'confirmed' && ['skill', 'project'].includes(fact.kind)).map((fact) => fact.text);
  const input = {
    job: { title: job.title, description: String(job.description ?? '').slice(0, MAX_EXCERPT) },
    skills,
    repos: repos.map(({ name, language }) => ({ name, language })),
  };
  const reply = await ask(prompt, input).catch(() => ({ order: [] })); // without an answer the ranking by rules stays
  const wanted = [...new Set(reply.order)].map((name) => repos.find((repo) => repo.name === name)).filter(Boolean);
  return [...wanted, ...repos.filter((repo) => !wanted.includes(repo))];
}

// ---------- Outside effects, replaced in tests ----------

async function withPage(url, work) {
  if (!['https:', 'http:'].includes(URL.parse(url)?.protocol)) throw new Error('the job has no web address for its form');
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'load', timeout: PAGE_TIMEOUT_MS });
    await page.locator('input:visible, select:visible, textarea:visible').first().waitFor({ timeout: PAGE_TIMEOUT_MS });
    return await work(page);
  } finally {
    await browser.close();
  }
}

/** Tirion hides a plan limit in its result, so its raw output is read too. */
function makeTirion({ run = runProcess, now }) {
  return async (options) => {
    let raw = null;
    const execute = async (...args) => {
      raw = await run(...args);
      return raw;
    };
    const result = await runTirion({ ...options, execute });
    if (result.outcome === 'completed') return result;
    const report = lastJsonObject(raw?.stdout) ?? {};
    const shortText = result.text.length < 300 ? result.text : ''; // a long answer can be about limits in the project's code
    const limit = planLimit([raw?.stderr, JSON.stringify(report.error ?? ''), JSON.stringify(report.exit_classification ?? ''), shortText].join('\n'), now());
    if (limit) throw new HoldError('plan_limit', limit.resetAt);
    return result;
  };
}

/** Review independently on the crew plan. Only an explicit Codex preference can use a second provider. */
function makeReview({ run = runProcess, review = reviewFix, reserve, now, reviewer, model }) {
  const askOnce = async (options, provider) => {
    let limit = null;
    const watched = async (command, args, settings) => {
      const reply = await run(command, args, { env: childEnv(), ...settings });
      if (reply.code !== 0) limit = planLimit(`${reply.stderr}\n${reply.stdout.slice(-500)}`, now());
      return reply;
    };
    const verdict = await review({ ...options, reviewer: provider, model, run: watched });
    return { verdict, limit: verdict.ok ? null : limit };
  };
  return async (options) => {
    let answer = await askOnce(options, reviewer);
    if (answer.limit && answer.verdict.reviewer === 'codex') {
      reserve();
      answer = await askOnce(options, 'claude');
    }
    if (answer.limit) throw new HoldError('plan_limit', answer.limit.resetAt);
    return answer.verdict;
  };
}

/** The files of one version of a change, alone in their own folder. The project's own settings never come along. */
async function copyVersion({ dir, commit, files, target, run }) {
  for (const file of files) {
    const from = path.join(dir, file);
    let content = null;
    if (commit) {
      const { code, stdout } = await run('git', ['-C', dir, 'cat-file', 'blob', `${commit}:${file}`], { timeoutMs: MINUTE_MS, maxOutputBytes: 20_000_000 });
      if (code === 0) content = stdout;
    } else if (lstatSync(from, { throwIfNoEntry: false })?.isFile()) content = readFileSync(from); // a link could lead to a private file
    if (content === null) continue; // the file is new, or the fix removed it
    mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    writeFileSync(path.join(target, file), content);
  }
}

/**
 * Let SonarQube judge one fix. The free plan reads only the main branch and gives no verdict on a first upload,
 * so the old files go up first and the fixed ones second. With "Previous version" as the new code setting of the
 * project, the gate then judges exactly what the fix changed. The project must be used for nothing else.
 */
export function makeScan({ sonar, token, run = runProcess }) {
  const upload = async ({ target, working, version, report, timeoutMs }) => {
    const settings = {
      'project.settings': '/dev/null',
      'sonar.projectKey': sonar.projectKey,
      ...(sonar.organization ? { 'sonar.organization': sonar.organization } : {}),
      'sonar.host.url': sonar.baseUrl,
      'sonar.projectBaseDir': target,
      'sonar.sources': '.',
      ...(report ? { 'sonar.javascript.lcov.reportPaths': report } : {}),
      'sonar.projectVersion': version,
      'sonar.scm.disabled': 'true', // the change is what differs from the upload before
      'sonar.working.directory': working,
      'sonar.qualitygate.wait': 'true',
    };
    const args = Object.entries(settings).map(([name, value]) => `-D${name}=${value}`);
    const reply = await run(sonar.scanner, args, { cwd: target, env: { ...childEnv(), SONAR_TOKEN: token }, timeoutMs });
    // Exit code 1 with a gate status means "analysed and refused". waitForGate then reads the findings.
    if (reply.code !== 0 && !`${reply.stdout}${reply.stderr}`.includes('QUALITY GATE STATUS')) throw new Error(reply.stderr.trim().slice(-300) || 'it did not finish');
  };
  return async ({ dir, commit, files, lcov, timeoutMs }) => {
    const root = mkdtempSync(path.join(tmpdir(), 'vesper-sonar-'));
    const id = randomBytes(12).toString('hex');
    try {
      for (const [name, from] of [['before', commit], ['after', null]]) {
        const target = path.join(root, name);
        mkdirSync(target);
        await copyVersion({ dir, commit: from, files, target, run });
        const report = name === 'after' && lcov ? path.join(root, 'lcov.info') : null;
        if (report) writeFileSync(report, lcov);
        await upload({ target, report, working: path.join(root, `${name}-work`), version: `${id}-${name}`, timeoutMs });
      }
      return { scanId: id };
    } catch (error) {
      throw new RepoError(`sonar-scanner could not check the change: ${error.message}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
}

function killProcess(pid) {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch (error) {
      if (!['ESRCH', 'EPERM'].includes(error.code)) throw error; // it already ended, or leads no group
    }
  }
}

/** After a kill, Tirion or a test may still be writing in the folder. Stop it before the step starts again. */
async function stopLeftovers(dir, run = runProcess) {
  const pattern = dir.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const { stdout } = await run('/usr/bin/pgrep', ['-f', pattern], { timeoutMs: 10_000 });
  stdout.split('\n').map(Number).filter((pid) => pid > 1 && pid !== process.pid).forEach(killProcess);
}

function loadReadyProfile(home) {
  const store = new ProfileStore({ home });
  if (!store.isReady()) throw new Error('your profile is not ready. Run "npm start", answer the required questions and confirm your facts.');
  return store.load();
}

/** Real adapters, built from the settings. */
const defaultDeps = (config) => ({
  loadProfile: () => loadReadyProfile(config.home),
  loadCompanies,
  scoutJobs,
  chooseRepo,
  checkSonar,
  sandboxAvailable,
  proveBug,
  builder: {},
  stopLeftovers,
  readForm: (job) => withPage(job.applyUrl || job.url, async (page) => {
    const fields = await readForm(page);
    if (!fields.length) throw new Error('no application fields found');
    return fields;
  }),
  fillForm: ({ job, ...options }) => withPage(job.applyUrl || job.url, (page) => fillForm({ page, ...options })),
  sleep,
  heartbeatMs: HEARTBEAT_MS,
  execute: undefined, // the real claude program
});

// ---------- The night ----------

class Night {
  held = null;
  current = { caseId: null, step: 'starting', unit: null };
  lastKey = null;
  watchUntil = null;

  constructor({ config, state, store, journal, deps, now }) {
    Object.assign(this, { config, state, store, journal, deps, now });
    this.stopMs = Date.parse(state.stopAt);
    this.maxFinalists = state.practice ? 1 : config.maxFinalists;
    this.budget = new ModelBudget(store.path('model-budget.json'), config.maxModelCalls);
    this.profile = this.loadProfile();
    this.companies = this.loadCompanies();
    this.agents = agentSpecs();
    this.roles = this.makeRoles();
    this.runtime = this.makeRuntime();
  }

  log(fields) {
    return this.journal.record(fields);
  }

  /** The facts stay the same all night, so a saved answer always fits the question it was given for. */
  loadProfile() {
    const file = this.store.path('profile.json');
    if (!existsSync(file)) {
      writeJsonAtomic(file, this.deps.loadProfile());
      chmodSync(file, 0o600);
    }
    return readJson(file);
  }

  loadCompanies() {
    const all = this.deps.loadCompanies();
    if (!this.state.practice) return all;
    const wanted = this.config.practiceCompany;
    const company = wanted ? all.find(({ slug }) => slug === wanted) : all[0];
    if (!company) throw new Error(`"practiceCompany" is "${wanted}", which is not in src/jobs/companies.json.`);
    return [company];
  }

  // ----- Omega -----

  makeRuntime() {
    const provider = createClaudeCliProvider({
      budget: this.budget,
      validators: VALIDATORS,
      execute: this.deps.execute,
      timeoutMs: this.config.modelTimeoutMs,
      model: this.config.models.crew,
      cacheDir: this.store.path('cache'),
      now: this.now,
      onCall: (call) => this.logCall(call),
    });
    const tools = new ToolRegistry({ validateInput: true });
    for (const tool of this.makeTools()) tools.register(tool);
    // The provider owns retries and counts every call against the budget.
    return new OmegaRuntime({ providers: new ProviderRegistry().register(provider), tools, autoTracing: false, modelRetry: false });
  }

  logCall({ agentId, caseId, unit, outcome, reason = null, attempt, elapsedMs, inputDigest, outputDigest = null, callsUsed }) {
    this.log({
      caseId, stage: 'model', agent: agentId, decision: outcome, inputDigest, attempt, elapsedMs,
      receipt: { unit, outputDigest, callsUsed: callsUsed ?? this.budget.used, reason },
    });
  }

  makeTools() {
    const work = () => this.work;
    const tools = {
      scout_read: () => this.readBoards(work().group),
      scout_recheck: () => this.recheck(work().caseId),
      builder_repos: () => this.findRepos(work().caseId),
      builder_prove: () => this.prove(work()),
      form_read: () => this.readForm(work().caseId),
      form_fill: () => this.fillForm(work().caseId),
    };
    for (const role of ROLES) {
      tools[`${role}_prep`] = () => this.prepare();
      tools[`${role}_apply`] = (input) => this.apply(input);
    }
    return Object.entries(tools).map(([name, run]) => defineTool({
      name,
      description: `Vesper step ${name.replace('_', ': ')}`,
      inputSchema: { type: 'object', additionalProperties: true },
      execute: (input) => this.runTool(name, () => run(input)),
    }));
  }

  /** A finished tool has a saved receipt and is never run again, even when the checkpoint after it was lost. */
  async runTool(name, run) {
    this.current.step = name;
    try {
      const { result } = await this.store.once(`${this.current.unit}.${name}`, this.work.stage, run);
      return result;
    } catch (error) {
      if (error instanceof HoldError) this.held = error;
      throw error;
    }
  }

  async runWorkflow(name, steps, caseId, checkpoint) {
    const stepOf = (id) => (ROLES.includes(id) ? agentStep(id, this.agents.find((agent) => agent.id === id)) : toolStep(id, id));
    const { workflow } = defineWorkflow({ name, steps: [inputStep('input'), ...steps.map(stepOf), outputStep('output')] });
    const metadata = { unit: name, caseId };
    const options = { input: metadata, sessionId: `${this.state.runId}-${name}`.replace(/[^A-Za-z0-9_-]/g, '-'), metadata };
    const runner = new AgentWorkflowRunner({
      runtime: this.runtime,
      agents: this.agents,
      journal: false,
      onCheckpoint: (saved) => {
        if (saved.phase === 'after_superstep') this.store.saveUnit(name, { status: 'running', checkpoint: saved });
      },
    });
    try {
      return checkpoint ? await runner.resume(workflow, options, { checkpoint }) : await runner.run(workflow, options);
    } catch (error) {
      return { status: 'failed', error: error.message };
    }
  }

  /** One Omega workflow. A finished unit is never run again, and a killed one goes on from its last checkpoint. */
  async runUnit(name, steps) {
    const saved = this.store.unit(name);
    if (['done', 'failed'].includes(saved.status)) return saved;
    if (this.isOver()) throw new StopTimeError('the stop time was reached');
    const { caseId = null, stage, role = null } = this.work;
    this.current = { caseId, step: name, unit: name };
    this.log({ caseId, stage, decision: saved.checkpoint ? 'resumed from checkpoint' : 'started', receipt: { unit: name, role, steps } });
    const started = this.now();
    const result = await this.runWorkflow(name, steps, caseId, saved.checkpoint);
    return this.closeUnit({ name, steps, result, elapsedMs: this.now() - started });
  }

  closeUnit({ name, steps, result, elapsedMs }) {
    if (this.held) {
      const hold = this.held;
      this.held = null;
      this.store.saveUnit(name, { status: 'new' }); // the question is asked again when calls are allowed
      throw hold;
    }
    const isDone = result.status === 'succeeded';
    const error = result.error ?? result.steps?.find((step) => step.status === 'failed')?.error ?? `workflow ${result.status}`;
    const unit = isDone ? { status: 'done' } : { status: 'failed', error: String(error?.message ?? error) };
    this.store.saveUnit(name, unit);
    const { caseId = null, stage, role = null } = this.work;
    const decision = isDone ? this.resultOf(name, steps.at(-1))?.decision ?? 'done' : `failed: ${unit.error}`;
    this.log({ caseId, stage, decision, elapsedMs, receipt: { unit: name, role } });
    return unit;
  }

  resultOf(unit, tool) {
    const receipt = this.store.receipt(`${unit}.${tool}`);
    return receipt?.done ? receipt.result : null;
  }

  // ----- Agent steps: prepare the input, ask the agent, apply the answer -----

  makeRoles() {
    const { facts } = this.profile;
    const jobsOf = (group) => this.store.group(group).open.map((id) => this.store.getCase(id).job);
    const caseOf = ({ caseId }) => this.store.getCase(caseId);
    return {
      scout: {
        run: (ask, { group }) => sortListings(ask, this.promptOf('scout'), this.store.group(group).jobs),
        save: ({ group }, sorted) => this.saveListings(group, sorted),
      },
      picker: {
        run: (ask, { group }) => pickJobs({
          jobs: jobsOf(group), profile: this.profile, ask, maxFinalists: this.store.group(group).slots, companies: this.companies,
        }),
        save: ({ group }, picks) => this.savePicks(group, picks),
      },
      builder: {
        run: (ask, work) => orderRepos(ask, this.promptOf('builder'), { ...caseOf(work), facts }),
        save: ({ caseId }, repos) => {
          this.store.saveCase(caseId, { repos: repos.slice(0, MAX_REPOS), needsChoice: false });
          return `done: ${repos[0].name} first`;
        },
      },
      writer: {
        run: (ask, work) => {
          const { job, proof, form, check, round } = caseOf(work);
          return writeApplication({ job, facts, proof, fields: form.fields, ask, problems: round > 1 ? check.problems : [] });
        },
        save: ({ caseId }, draft) => {
          this.store.saveCase(caseId, { draft, status: 'drafted', checked: false });
          return `done: ${draft.claims.length} claims`;
        },
      },
      checker: {
        run: (ask, work) => {
          const { job, proof, form, draft } = caseOf(work);
          return checkApplication({ job, draft, facts, proof, ask, fields: form.fields });
        },
        save: ({ caseId }, result) => this.saveCheck(caseId, result),
      },
    };
  }

  promptOf(role) {
    return this.agents.find((agent) => agent.id === role).instructions;
  }

  playRole(replies) {
    const { role } = this.work;
    return play((ask) => this.roles[role].run((prompt, input) => {
      if (!this.promptOf(role).includes(prompt.trim())) throw new Error(`the ${role} was asked with a prompt it does not have`);
      return ask(prompt, input);
    }, this.work), replies);
  }

  /** The saved answer to question n: undefined when it is not answered yet. A failed question is asked twice. */
  replyAt(n) {
    const { key, role } = this.work;
    let error;
    for (const name of [`${key}:${n}`, `${key}:${n}.retry`]) {
      const reply = this.resultOf(name, `${role}_apply`)?.reply;
      if (reply) return { value: reply };
      const unit = this.store.unit(name);
      if (unit.status !== 'failed') return undefined;
      error = unit.error;
    }
    return { error };
  }

  replies() {
    const list = [];
    for (let reply = this.replyAt(1); reply; reply = this.replyAt(list.length + 1)) list.push(reply);
    return list;
  }

  async prepare() {
    const { request } = await this.playRole(this.replies());
    if (!request) throw new Error('there is nothing to ask');
    return request.input;
  }

  async apply(input) {
    const reply = this.work.asks ? JSON.parse(input.content) : null;
    if (reply?.hold) throw new HoldError(reply.hold, this.budget.hold?.resetAt);
    const outcome = await this.playRole([...this.replies(), ...(reply ? [{ value: reply }] : [])]);
    if (outcome.error) throw outcome.error;
    if (outcome.request) return { reply, decision: 'running: one more question' };
    return { reply, isFinished: true, decision: this.roles[this.work.role].save(this.work, outcome.value) };
  }

  /** Ask and apply until the module is finished. Each question is one unit. */
  async runRole() {
    const { key, role } = this.work;
    for (;;) {
      const replies = this.replies();
      const outcome = await this.playRole(replies);
      if (outcome.error) throw outcome.error;
      this.work.asks = Boolean(outcome.request);
      const first = `${key}:${replies.length + 1}`;
      const name = this.store.unit(first).status === 'failed' ? `${first}.retry` : first;
      const unit = await this.runUnit(name, outcome.request ? [`${role}_prep`, role, `${role}_apply`] : [`${role}_apply`]);
      if (this.resultOf(name, `${role}_apply`)?.isFinished) return;
      if (unit.status === 'failed' && !outcome.request) throw new Error(unit.error);
    }
  }

  // ----- Scout and Picker -----

  async readBoards(n) {
    const blocked = this.store.state().blockedBoards ?? [];
    const companies = this.companies.filter(({ slug }) => this.store.group(n).companies.includes(slug))
      .map((company) => ({ ...company, boards: company.boards.filter((board) => !blocked.includes(board)) }))
      .filter((company) => company.boards.length > 0);
    const { jobs: found, stats, problems } = await this.deps.scoutJobs({ companies, now: () => new Date(this.now()) });
    const jobs = found.filter((job) => !this.store.getCase(job.id)); // a later look keeps only the new posts
    const refused = problems.filter((problem) => problem.kind === 'blocked').map((problem) => problem.board);
    if (refused.length > 0) this.store.saveState({ ...this.store.state(), blockedBoards: [...new Set([...blocked, ...refused])] });
    for (const { slug, board, message } of problems) this.log({ stage: 'scan', decision: `failed: ${message}`, receipt: { company: slug, board } });
    this.store.saveGroup(n, { jobs, stats, problems, stage: jobs.length > 0 ? 'sort' : 'done' });
    return { decision: `done: ${stats.internships} internships at ${stats.reached} of ${stats.companies} companies` };
  }

  saveListings(n, { kept, dropped }) {
    for (const { job, why, quote } of dropped) {
      const decision = { fit: 'turned_down', reasons: [{ text: why, quote, factIds: [] }], unknowns: [], score: 0 };
      this.store.saveCase(job.id, { job, status: 'turned_down', reason: why, decision });
    }
    for (const job of kept) this.store.saveCase(job.id, { job, status: 'found', reason: null });
    // The free places are saved now, so a restart in the middle of picking counts them the same way.
    this.store.saveGroup(n, { open: kept.map((job) => job.id), slots: this.freeSlots(), stage: kept.length > 0 ? 'pick' : 'done' });
    return `done: ${kept.length} open internships, ${dropped.length} left out`;
  }

  freeSlots() {
    const taken = this.store.cases().filter((c) => isUnfinished(c) || isSettled(c)).length;
    return Math.max(0, this.maxFinalists - taken);
  }

  savePicks(n, { finalists, turnedDown, unknown, notChosen, problems }) {
    const save = (entry, status, extra = {}) => {
      this.store.saveCase(entry.job.id, { decision: entry.decision, status, reason: entry.why, ...extra });
      this.log({ caseId: entry.job.id, stage: 'picker', decision: status, receipt: { score: entry.decision.score } });
    };
    for (const entry of finalists) save(entry, 'finalist', { reason: null, pass: 1, round: 1, tries: 0, tried: [] });
    for (const entry of turnedDown) save(entry, 'turned_down');
    for (const entry of unknown) save(entry, entry.decision.unknowns.length > 0 ? 'needs_answer' : 'failed');
    for (const { job, decision, why } of notChosen) {
      const reason = why.startsWith('the limit of') ? `the limit of ${this.maxFinalists} finalists was reached` : why;
      // A reserve is no finalist yet. It moves up when a finalist drops out.
      save({ job, decision: { ...decision, fit: 'unknown' }, why: reason }, 'found', { reserve: decision });
    }
    this.store.saveGroup(n, { stage: 'done' });
    const summary = `${finalists.length} finalists, ${turnedDown.length} turned down, ${unknown.length} open questions, ${notChosen.length} in reserve`;
    return `done: ${summary}, ${problems.length} answers that did not hold up`;
  }

  /** Give the free places of dropped finalists to the best reserves. */
  promote() {
    const cases = this.store.cases();
    const active = cases.filter((c) => isUnfinished(c) || isSettled(c));
    const hasRoom = (c) => active.filter((other) => other.job.slug === c.job.slug).length < MAX_PER_COMPANY;
    const reserves = cases.filter((c) => c.status === 'found' && c.reserve).sort(byScore);
    for (const c of reserves) {
      if (active.length >= this.maxFinalists) return;
      if (!hasRoom(c)) continue;
      active.push(this.store.saveCase(c.id, { decision: c.reserve, reserve: null, status: 'finalist', reason: null, pass: 1, round: 1, tries: 0, tried: [] }));
      this.log({ caseId: c.id, stage: 'picker', decision: 'finalist: moved up from the reserve' });
    }
  }

  async recheck(caseId) {
    const { job } = this.store.getCase(caseId);
    const checkedAt = new Date(this.now()).toISOString();
    this.store.saveCase(caseId, { checkedAt });
    const company = this.companies.find(({ slug }) => slug === job.slug);
    if (!company || this.store.state().blockedBoards?.includes(job.board)) return { decision: 'done: this board cannot be read now' };
    const { jobs, stats, problems } = await this.deps.scoutJobs({ companies: [{ ...company, boards: [job.board] }], now: () => new Date(this.now()) });
    if (stats.reached === 0 || problems.length > 0) return { decision: 'done: the board gave no clear answer' };
    if (jobs.some(({ id }) => id === caseId)) return { decision: 'done: still open' };
    this.settle(caseId, { status: 'failed', reason: 'The company took the post down during the night.' });
    return { decision: 'done: the post was taken down' };
  }

  // ----- Builder -----

  async findRepos(caseId) {
    const { job } = this.store.getCase(caseId);
    const skip = (reason) => {
      this.store.saveCase(caseId, { repos: [], proof: noProof(reason), status: 'proof_done' });
      return { decision: `skipped: ${reason}` };
    };
    const org = this.companies.find(({ slug }) => slug === job.slug)?.github;
    if (!org) return skip('Vesper knows no public code of this company');
    if (!(await this.deps.sandboxAvailable())) return skip('the sandbox does not work on this computer, so the Builder was skipped');
    const gate = await this.deps.checkSonar({ config: this.config });
    if (!gate.ok) return skip(`SonarQube unavailable. ${gate.detail}. Run npm run doctor before starting another shift.`);
    let repos;
    try {
      repos = await this.deps.chooseRepo(org, { now: this.now });
    } catch (error) {
      return skip(`the company's repos could not be read: ${error.message}`);
    }
    if (repos.length === 0) return skip('no public repo of this company fits the rules');
    this.store.saveCase(caseId, { repos: repos.slice(0, 8), needsChoice: repos.length > 1 });
    return { decision: `done: ${repos.length} usable repos` };
  }

  siblings(c) {
    return this.store.cases().filter((other) => other.id !== c.id && other.job?.slug === c.job.slug);
  }

  /** Two roles at one company share a proven fix. */
  sharedProof(c) {
    return this.siblings(c).find((other) => other.proof?.status === 'fixed')?.proof ?? null;
  }

  nextRepo(c) {
    const tried = [c, ...this.siblings(c)].flatMap((item) => item.tried ?? []);
    return c.repos?.find((repo) => !tried.includes(repo.name)) ?? null;
  }

  /** The Builder stops early enough to leave time for the emails that are not written yet. */
  buildDeadline() {
    const waiting = this.store.cases().filter(isUnfinished).length;
    return this.stopMs - WRITING_MS * Math.max(1, waiting);
  }

  hasTimeToBuild() {
    return this.buildDeadline() - this.now() >= MIN_BUILD_MS;
  }

  canTryAgain(c) {
    if (this.state.practice || !isSettled(c) || !c.draft || c.proof?.status !== 'none') return false;
    const hasRepo = c.tries < MAX_REPOS && this.nextRepo(c) !== null && this.hasTimeToBuild();
    return hasRepo || this.sharedProof(c) !== null;
  }

  async prove({ caseId, isExtra = false }) {
    const c = this.store.getCase(caseId);
    const repo = this.nextRepo(c);
    const shared = this.sharedProof(c);
    const proof = shared ?? await this.tryRepo(c, repo);
    const wasTried = !shared && repo && proof.wasTried !== false;
    const progress = { tries: c.tries + 1, tried: wasTried ? [...c.tried, repo.name] : c.tried };
    if (!isExtra) this.store.saveCase(caseId, { ...progress, proof, status: 'proof_done' });
    else if (proof.status === 'fixed') this.store.saveCase(caseId, { ...progress, ...this.restart(c), proof });
    else this.store.saveCase(caseId, progress);
    return { decision: proof.status === 'fixed' ? `done: ${proof.title}` : `failed: ${proof.reason}` };
  }

  /** Write the application again around a new fix. The finished one is kept in case the new one is worse. */
  restart({ pass, status, reason, proof, draft, check, form, checked }) {
    return { status: 'proof_done', pass: pass + 1, round: 1, checked: false, fallback: { status, reason, proof, draft, check, form, checked } };
  }

  async tryRepo(c, repo) {
    if (!repo) return noProof("Vesper already looked at this company's code tonight and found no fix");
    if (!this.hasTimeToBuild()) return { ...noProof('there was not enough time left before the stop time', repo.name), wasTried: false };
    const name = `${c.id}-${c.tries + 1}`;
    const dir = path.join(this.config.workDir, this.state.runId, safe(name));
    const saved = this.store.progress(name);
    await this.clearWay(dir, saved);
    let proof;
    try {
      proof = await this.deps.proveBug({
        repo: { name: repo.name, url: repo.url }, dir, saved, limits: this.config.builder, deps: this.builderDeps(), onStep: (progress) => this.saveStep(c.id, name, progress),
      });
    } catch (error) {
      if (error instanceof HoldError) throw error;
      const why = error instanceof StopTimeError ? error.message : `the Builder stopped: ${error.message}`;
      proof = noProof(why, repo.name);
    }
    if (proof.status === 'fixed') return { ...proof, dir };
    rmSync(dir, { recursive: true, force: true }); // a copy with its packages is large
    return proof;
  }

  async clearWay(dir, saved) {
    if (!existsSync(dir)) return;
    await this.deps.stopLeftovers(dir);
    if (!saved) rmSync(dir, { recursive: true, force: true }); // killed while the repo was copied
  }

  /** Called after each finished step of the Builder. It is saved before anything else happens. */
  saveStep(caseId, name, { step, attempt, state }) {
    this.store.saveProgress(name, state);
    this.log({ caseId, stage: 'builder', agent: 'builder', decision: 'done', attempt, receipt: { step } });
    this.current.step = step === 'next_try' ? 'fix_bug' : STEPS[STEPS.indexOf(step) + 1] ?? 'builder_prove';
    if (step !== 'commit' && this.now() >= this.buildDeadline()) throw new StopTimeError('the stop time came too close, so the fix was dropped');
  }

  reserveCall() {
    const slot = this.budget.reserve();
    if (!slot.ok) throw new HoldError(slot.reason, this.budget.hold?.resetAt);
    this.log({ caseId: this.current.caseId, stage: 'model', agent: 'builder', decision: 'started', receipt: { step: this.current.step, callsUsed: slot.used } });
    return slot;
  }

  builderDeps() {
    const { tirion, models, sonar } = this.config;
    const token = sonar ? process.env[sonar.tokenEnv] : null;
    const reserve = () => this.reserveCall();
    return {
      budget: { reserve },
      now: this.now,
      runTirion: makeTirion({ now: this.now }),
      reviewFix: makeReview({ now: this.now, reserve, reviewer: this.config.builder.reviewer, model: models.crew }),
      tirion: { command: tirion.path, env: { TIRION_BUILD_BASE_MODEL: models.builder, ...(tirion.home ? { TIRION_HOME: tirion.home } : {}) } },
      sonarConfig: sonar ? { projectKey: sonar.projectKey, baseUrl: sonar.baseUrl, token } : null,
      scan: sonar ? makeScan({ sonar, token }) : null,
      ...this.deps.builder,
    };
  }

  // ----- Form and check -----

  async readForm(caseId) {
    const { job } = this.store.getCase(caseId);
    const form = { fields: [], filled: [], questions: [], left: [], problem: null };
    try {
      const fields = await this.deps.readForm(job);
      form.fields = fields.map((field) => ({ ...field, name: field.field }));
    } catch (error) {
      form.problem = `The form could not be read: ${error.message}`; // the email can still be written
    }
    this.store.saveCase(caseId, { form });
    return { decision: form.problem ? `failed: ${form.problem}` : `done: ${form.fields.length} fields` };
  }

  /** One failed check sends the draft back once. After that the application waits for the person. */
  saveCheck(caseId, { draft, ...check }) {
    const { round } = this.store.getCase(caseId);
    if (!check.ok && !check.failed && round === 1) {
      this.store.saveCase(caseId, { draft, check, status: 'needs_redraft', round: 2 });
      return `done: ${check.problems.length} problems, back to the Writer`;
    }
    this.store.saveCase(caseId, { draft, check, checked: true });
    if (check.failed) return 'failed: the second check could not finish';
    return check.ok ? 'done: no problems' : `done: ${check.problems.length} problems stay`;
  }

  /** Fill the checked answers into the form in a hidden browser. Nothing is submitted. */
  async fillForm(caseId) {
    const { job, draft, check, form: before } = this.store.getCase(caseId);
    const plan = planFill({ fields: before.fields, facts: this.profile.facts, draft, job });
    const form = { ...before, ...plan, ...await this.tryFill({ caseId, job, plan, fields: before.fields }) };
    if (form.problem && !draft.email.to) {
      this.settle(caseId, { form, status: 'failed', reason: form.problem });
      return { decision: `failed: ${form.problem}` };
    }
    const isWaiting = !check.ok || plan.questions.length > 0;
    const problem = check.ok ? 'An answer from you is needed first.' : 'The check still found problems. Read them before you decide.';
    // The plan asks about every required field nothing answers, so the questions of the check are in it already.
    this.settle(caseId, { form, check: { ...check, questions: [] }, status: isWaiting ? 'needs_answer' : 'ready', reason: isWaiting ? problem : null });
    return { decision: `done: ${form.filled.length} of ${before.fields.length} fields filled` };
  }

  async tryFill({ caseId, job, plan, fields }) {
    if (fields.length === 0) return {};
    const resume = path.join(this.config.home, 'resume.pdf');
    const screenshotPath = this.store.path('work', `${safe(caseId)}-form.png`);
    try {
      const result = await this.deps.fillForm({ job, plan, resumePath: existsSync(resume) ? resume : null, screenshotPath });
      const { skipped, left, humanCheck, submitAttempts } = result;
      return { filled: plan.filled.filter(({ field }) => result.filled.includes(field)), skipped, left, humanCheck, submitAttempts, screenshotPath };
    } catch (error) {
      return { filled: [], problem: `The form could not be filled: ${error.message}` };
    }
  }

  /** End the work on an application. A second version never replaces a better first one. */
  settle(caseId, patch) {
    const { fallback } = this.store.getCase(caseId);
    const isWorse = fallback && (patch.status === 'failed' || (patch.status === 'needs_answer' && fallback.status === 'ready'));
    this.store.saveCase(caseId, { ...(isWorse ? fallback : patch), fallback: null });
  }

  // ----- What to do next -----

  caseWork(c) {
    const base = { caseId: c.id, onFail: (error) => this.failCase(c.id, error) };
    const turn = `${c.id}:${c.pass}.${c.round}`;
    if (c.status === 'finalist') return { ...base, ...this.buildWork(c) };
    if (c.status === 'proof_done' && !c.form) return { ...base, stage: 'form', key: `form:${c.id}`, tool: 'form_read' };
    if (c.status === 'drafted' && c.checked) return { ...base, stage: 'form', key: `fill:${turn}`, tool: 'form_fill' };
    if (c.status === 'drafted') return { ...base, stage: 'checker', key: `check:${turn}`, role: 'checker' };
    return { ...base, stage: 'writer', key: `write:${turn}`, role: 'writer' };
  }

  buildWork(c) {
    if (!c.repos) return { stage: 'repos', key: `repos:${c.id}`, tool: 'builder_repos' };
    if (c.needsChoice) return { stage: 'repos', key: `choose:${c.id}`, role: 'builder' };
    return { stage: 'builder', key: `build:${c.id}:1`, tool: 'builder_prove' };
  }

  groupWork({ n, stage }) {
    const base = { group: n, onFail: () => this.store.saveGroup(n, { stage: 'done' }) };
    if (stage === 'read') return { ...base, stage: 'scout', key: `scan:${n}:read`, tool: 'scout_read' };
    if (stage === 'sort') return { ...base, stage: 'scan', key: `scan:${n}:sort`, role: 'scout' };
    return { ...base, stage: 'scan', key: `scan:${n}:pick`, role: 'picker' };
  }

  recheckWork(cases) {
    const c = cases.find((item) => isSettled(item) && this.now() - Date.parse(item.checkedAt ?? item.job.seenAt) >= RECHECK_MS);
    if (!c) return null;
    const checks = (c.checks ?? 0) + 1;
    this.store.saveCase(c.id, { checks });
    return { caseId: c.id, stage: 'recheck', key: `recheck:${c.id}:${checks}`, tool: 'scout_recheck', onFail: () => {} }; // the application stays as it is
  }

  nextGroup(groups) {
    const seen = new Set(groups.flatMap((group) => group.companies));
    const companies = this.companies.map(({ slug }) => slug).filter((slug) => !seen.has(slug)).slice(0, this.config.companiesPerScan);
    return companies.length > 0 ? this.openGroup(groups, companies) : null;
  }

  openGroup(groups, companies) {
    const openedAt = new Date(this.now()).toISOString();
    return this.groupWork(this.store.saveGroup(groups.length + 1, { companies, stage: 'read', openedAt }));
  }

  /** When the boards were last read, plus the pause before the next look. */
  nextLookAt(groups) {
    return Date.parse(groups.at(-1)?.openedAt ?? this.state.startedAt) + WATCH_MS;
  }

  /** Every board was read before. Read them all again for posts that came in since. */
  lookAgain(groups) {
    if (this.state.practice || this.now() < this.nextLookAt(groups)) return null;
    return this.openGroup(groups, this.companies.map(({ slug }) => slug));
  }

  /** Nothing to do right now. Wait a minute, or return false when no further look fits before the stop time. */
  async keepWatch() {
    const until = this.nextLookAt(this.store.groups());
    if (this.state.practice || until >= this.stopMs) return false;
    if (this.watchUntil !== until) {
      this.watchUntil = until;
      this.current = { caseId: null, step: 'waiting for new posts', unit: null };
      this.log({ stage: 'wait', decision: 'every board was read; waiting before the next look for new posts', receipt: { until: new Date(until).toISOString() } });
    }
    await this.deps.sleep(Math.min(MINUTE_MS, Math.max(1, until - this.now())));
    return true;
  }

  anotherRepoWork(cases) {
    const c = cases.find((item) => this.canTryAgain(item));
    if (!c) return null;
    const onFail = () => this.store.saveCase(c.id, { tries: MAX_REPOS });
    return { caseId: c.id, stage: 'builder', key: `build:${c.id}:${c.tries + 1}`, tool: 'builder_prove', isExtra: true, onFail };
  }

  /** The most useful thing that is left, or null. An application that was begun is finished before the next one starts. */
  nextWork() {
    const groups = this.store.groups();
    const open = groups.find((group) => group.stage !== 'done');
    if (open) return this.groupWork(open);
    this.promote();
    const cases = this.store.cases().sort(byScore);
    const unfinished = cases.filter(isUnfinished);
    const next = unfinished.find((c) => c.status !== 'finalist' || c.repos) ?? unfinished[0];
    if (next) return this.caseWork(next);
    return this.recheckWork(cases) ?? this.nextGroup(groups) ?? this.anotherRepoWork(cases) ?? this.lookAgain(groups);
  }

  // ----- The loop -----

  failCase(caseId, error) {
    this.settle(caseId, { status: 'failed', reason: error.message });
    this.log({ caseId, stage: 'shift', decision: `case failed and skipped: ${error.message}` });
  }

  async runWork(work) {
    if (work.role) return this.runRole();
    const unit = await this.runUnit(work.key, [work.tool]);
    if (unit.status === 'failed') throw new Error(unit.error);
    return undefined;
  }

  async doWork(work) {
    this.work = work;
    const started = this.now();
    try {
      if (work.key === this.lastKey) throw new Error(`${work.key} ended without moving the work on`);
      this.lastKey = work.key;
      await this.runWork(work);
    } catch (error) {
      if (error instanceof HoldError || error instanceof StopTimeError) throw error;
      work.onFail(error);
    }
    if (!work.caseId) return;
    const { timings } = this.store.getCase(work.caseId);
    this.store.saveCase(work.caseId, { timings: { ...timings, [work.key.replace(`:${work.caseId}`, '')]: this.now() - started } });
  }

  isOver() {
    return this.now() >= this.stopMs;
  }

  /** Wait for the AI plan to reset. Returns why the night ends instead, or null to go on. */
  async waitForPlan(error) {
    if (error.reason !== 'plan_limit') return `the limit of ${this.budget.max} AI calls was reached`;
    if (!this.budget.hold) this.budget.setHold('plan_limit', { resetAt: error.resetAt, now: this.now() });
    const { at, resetAt } = this.budget.hold;
    const isNamed = resetAt !== null && Date.parse(resetAt) > Date.parse(at); // a reset in the past says nothing
    const until = Date.parse(isNamed ? resetAt : at) + (isNamed ? 0 : RETRY_LIMIT_MS);
    const time = new Date(until).toISOString();
    if (until >= this.stopMs) return `the AI plan limit was reached, and it resets at ${time}, after the stop time`;
    this.current = { ...this.current, step: 'waiting for the AI plan to reset' };
    this.log({ stage: 'wait', decision: isNamed ? 'waiting for the AI plan to reset' : 'waiting: the AI plan limit named no reset time', receipt: { until: time } });
    while (this.now() < until) await this.deps.sleep(Math.min(MINUTE_MS, until - this.now()));
    this.budget.clearHold();
    this.lastKey = null;
    this.log({ stage: 'wait', decision: 'going on after the AI plan limit' });
    return null;
  }

  /** Work until something ends the night. Returns the reason. */
  async loop() {
    for (;;) {
      if (this.isOver()) return 'the stop time was reached';
      const work = this.nextWork();
      if (!work && await this.keepWatch()) continue;
      if (!work) return this.state.practice ? 'nothing useful was left to do' : 'every board was read again and the stop time is near';
      try {
        await this.doWork(work);
      } catch (error) {
        if (error instanceof StopTimeError) return error.message;
        if (!(error instanceof HoldError)) throw error; // the disk is full, for example: stop, and --resume goes on
        const reason = await this.waitForPlan(error);
        if (reason) return reason;
      }
    }
  }

  startHeartbeat() {
    const beat = () => {
      const { caseId, step } = this.current;
      this.log({ caseId, stage: 'heartbeat', decision: 'working', receipt: { current: step, callsUsed: this.budget.used } });
    };
    const timer = setInterval(beat, this.deps.heartbeatMs);
    return () => clearInterval(timer);
  }

  /** Say on each open application why it is not finished, and bring back a finished version that was being replaced. */
  closeCases(endReason) {
    for (const c of this.store.cases()) {
      if (isUnfinished(c) && c.fallback) this.settle(c.id, { status: 'failed' });
      else if (isUnfinished(c)) this.store.saveCase(c.id, { reason: `Not finished: ${endReason}.` });
      else if (c.status === 'found' && !c.reserve) this.store.saveCase(c.id, { reason: `Not judged: ${endReason}.` });
    }
  }

  async run() {
    const stopHeartbeat = this.startHeartbeat();
    try {
      const endReason = await this.loop();
      this.closeCases(endReason);
      const endedAt = new Date(this.now()).toISOString();
      this.log({ stage: 'shift', decision: `finished: ${endReason}`, receipt: { callsUsed: this.budget.used } });
      this.store.saveState({ ...this.store.state(), status: 'finished', endedAt, endReason });
      return { runId: this.state.runId, endReason };
    } finally {
      stopHeartbeat();
    }
  }
}

// ---------- Starting and resuming ----------

const newRunId = (now) => `${new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`;

/** A clock time such as "07:00" keeps the day it had when the night began. A changed setting counts. */
function openState({ store, config, resume, now }) {
  const prior = store.state();
  if (prior && !resume) throw new Error(`${store.dir} already holds run ${prior.runId}. Add --resume to go on with it.`);
  if (!prior && resume) throw new Error(`there is nothing to resume in ${store.dir}. Start without --resume.`);
  if (prior) {
    const isSame = prior.stopAtSetting === config.stopAtSetting;
    return { ...prior, ...(isSame ? {} : { stopAt: config.stopAt, stopAtSetting: config.stopAtSetting }) };
  }
  checkStopAt(config.stopAt, now());
  return {
    runId: newRunId(now()), startedAt: new Date(now()).toISOString(), status: 'running', practice: config.practice === true,
    stopAt: config.stopAt, stopAtSetting: config.stopAtSetting,
  };
}

/**
 * Run the whole night. deps replaces outside effects (see defaultDeps); deps.execute replaces the claude
 * program and deps.builder the parts of the Builder. Returns { runId, endReason }.
 */
export async function runShift({ config, runDir, resume = false, deps = {}, now = Date.now }) {
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  chmodSync(runDir, 0o700); // a run holds drafts with contact details
  const lock = acquireLock(runDir);
  let journal = null;
  try {
    const store = new RunStore(runDir);
    const isResumed = store.state() !== null;
    const state = openState({ store, config, resume, now });
    if (state.status === 'finished') return { runId: state.runId, endReason: state.endReason, alreadyFinished: true };
    journal = new Journal({ file: store.path('journal.jsonl'), runId: state.runId, now: () => new Date(now()) });
    const night = new Night({ config, state, store, journal, deps: { ...defaultDeps(config), ...deps }, now });
    store.saveState({ ...store.state(), ...state });
    const { stopAt, practice } = state;
    journal.record({ stage: 'shift', decision: isResumed ? 'resumed' : 'started', receipt: { stopAt, practice, maxModelCalls: config.maxModelCalls, settings: digest(config) } });
    return await night.run();
  } finally {
    journal?.close();
    lock.release();
  }
}

const USAGE = 'usage: node src/night/shift.mjs --config vesper.config.json --run runs/<id> [--resume] [--practice]\n';

export function readArgs(argv) {
  const args = { config: null, run: null, resume: false, practice: false };
  const rest = [...argv];
  while (rest.length > 0) {
    const name = rest.shift();
    if (name === '--resume' || name === '--practice') args[name.slice(2)] = true;
    else if (name === '--config' || name === '--run') args[name.slice(2)] = rest.shift() ?? null;
    else return null;
  }
  return args.config && args.run ? args : null;
}

export async function main(argv) {
  const args = readArgs(argv);
  if (!args) {
    process.stderr.write(USAGE);
    return 2;
  }
  try {
    const config = { ...loadConfig(args.config), practice: args.practice };
    const runDir = runFolder(args.run, config.home);
    const { runId, endReason } = await runShift({ config, runDir, resume: args.resume });
    process.stdout.write(`Run ${runId} ended: ${endReason}.\nEverything is in ${runDir}\n`);
    return 0;
  } catch (error) {
    const isPlain = error instanceof ConfigError;
    process.stderr.write(`${isPlain ? '' : 'The night shift stopped: '}${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
