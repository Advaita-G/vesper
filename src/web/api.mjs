/**
 * The JSON API behind the website. Every handler takes (ctx, { params, body }) and returns a plain
 * object. server.mjs checks who is asking before any of this runs. Only Apply sends something, through deliver.mjs.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkClaims, tidy } from '../apply/claims.mjs';
import { formProblems } from '../apply/writer.mjs';
import { verifyQuote } from '../jobs/picker.mjs';
import { postText } from '../jobs/rules.mjs';
import {
  LockHeldError, acquireLock, digest, readJournal, readJson, redact, writeFileAtomic, writeJsonAtomic,
} from '../night/journal.mjs';
import { ModelBudget, ModelCallError, createClaudeCliProvider } from '../night/model.mjs';
import { RunStore } from '../night/store.mjs';
import { ProfileError, ProfileStore } from '../profile/profile.mjs';
import { coreQuestions, isEmail, resumeQuestions } from '../profile/questions.mjs';
import { MAX_RESUME_BYTES, ResumeError, extractFacts, readResumePdf } from '../profile/resume.mjs';
import { cancel, deliveryDefaults, deliveryView, schedule } from './deliver.mjs';
import { openLive } from './live.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const HOUR_MS = 3_600_000;
const MAX_NIGHT_MS = 24 * HOUR_MS;
const REPORT_IS_NEW_MS = 24 * HOUR_MS;
const RESUME_CALLS = 4; // two questions to the model, each with one retry
const PRACTICE = { hours: 1, maxModelCalls: 30 };
const MAX_CALLS = 2000;
const DEFAULT_FINALISTS = 3;
const MAX_SUBJECT = 200;
const MAX_BODY = 20_000;
const MAX_ANSWER = 5_000;
const REVIEWABLE = ['ready', 'needs_answer'];
const DECIDED = ['approved', 'rejected_by_person'];
const CAN_APPLY_AGAIN = [null, 'stopped', 'failed', 'opened'];

/** An answer other than success. The message is shown to the person as it is. */
export class ApiError extends Error {
  name = 'ApiError';

  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const badRequest = (message) => new ApiError(400, 'bad_request', message);
const conflict = (code, message) => new ApiError(409, code, message);

const PROFILE_STATUS = { unknown_fact: 404, damaged: 500 };
const RESUME_STATUS = { too_large: 413, bad_reply: 502 };
const MODEL_MESSAGES = {
  plan_limit: 'Your AI plan has reached its limit. Wait until it resets, then try again.',
  budget_spent: 'The AI did not give a usable answer in the allowed number of calls. Try again.',
  transient: 'The AI did not answer in time. Try again.',
  invalid_output: 'The AI gave an answer Vesper could not read. Try again.',
};

/** Turn any error into { status, code, message }. An unknown one says nothing about its cause. */
export function toReply(error) {
  if (error instanceof ApiError) return error;
  if (error instanceof ProfileError) return { status: PROFILE_STATUS[error.code] ?? 400, code: error.code, message: redact(error.message) };
  if (error instanceof ResumeError) return { status: RESUME_STATUS[error.code] ?? 422, code: error.code, message: error.message };
  if (error instanceof LockHeldError) return conflict('run_is_working', 'The night shift is still working on this run. Wait until it ends, or stop it first.');
  if (error instanceof ModelCallError) {
    const message = MODEL_MESSAGES[error.kind] ?? 'The AI could not be used. Check that Claude is installed and signed in, then try again.';
    return { status: 502, code: 'ai_unavailable', message };
  }
  return { status: 500, code: 'internal', message: 'Something went wrong inside Vesper. The terminal that runs it shows the details.' };
}

// ---------- Outside effects, replaced in tests ----------

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/** True when this process is the shift of this run. A process id can be reused, so its command is read too. */
function isShift(pid, runId) {
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return false;
  const { status, stdout } = spawnSync('/bin/ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  if (status !== 0 || !stdout) return isAlive(pid); // ps is not allowed here, or the process just ended
  return stdout.includes('shift.mjs') && stdout.includes(runId);
}

/** A shift started here leads its own process group, so its helpers stop with it. */
function stopProcess(pid, isLeader) {
  try {
    process.kill(isLeader ? -pid : pid, 'SIGTERM');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error; // it ended by itself
  }
}

/** Start the shift as its own process. It goes on when this server or the browser tab is closed. */
function launchShift({ shiftFile, runDir, configFile, practice, home }) {
  if (!existsSync(shiftFile)) throw new ApiError(503, 'night_missing', 'The night runner is not installed in this copy of Vesper.');
  const args = [shiftFile, '--config', configFile, '--run', runDir, ...(practice ? ['--practice'] : [])];
  const log = openSync(path.join(runDir, 'shift.log'), 'a', 0o600);
  try {
    const child = spawn(process.execPath, args, {
      cwd: ROOT, detached: true, stdio: ['ignore', log, log], env: { ...process.env, VESPER_HOME: home },
    });
    child.on('error', () => {}); // a failed start has no pid, which is reported below
    if (!child.pid) throw new ApiError(500, 'not_started', 'The night shift could not start. Try again.');
    child.unref();
    return child.pid;
  } finally {
    closeSync(log);
  }
}

/** ask(promptText, input) for the resume steps. Each upload gets its own small number of AI calls. */
function resumeAsk(home) {
  const file = path.join(home, 'resume-budget.json');
  savePrivate(file, { used: 0, hold: null });
  const provider = createClaudeCliProvider({ budget: new ModelBudget(file, RESUME_CALLS), validators: { resume: () => [] } });
  return async (prompt, input) => {
    const { content } = await provider.generate({
      agent: { id: 'resume' },
      messages: [{ role: 'system', content: prompt }, { role: 'user', content: JSON.stringify(input) }],
    });
    const reply = JSON.parse(content);
    if (reply.hold) throw new ModelCallError(reply.hold, 'the AI cannot be used now');
    return reply;
  };
}

function savePrivate(file, value) {
  writeJsonAtomic(file, value);
  chmodSync(file, 0o600);
}

export const defaultHome = (env = process.env) => path.resolve(env.VESPER_HOME || path.join(homedir(), '.vesper'));

/** Everything the handlers need. Tests replace makeAsk, launch, isShift, stopProcess, now and log. */
export function createContext({ home = defaultHome(), now = () => new Date(), ...rest } = {}) {
  mkdirSync(path.join(home, 'runs'), { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  return {
    home,
    now,
    profile: new ProfileStore({ home, now }),
    makeAsk: resumeAsk,
    readResumePdf,
    launch: launchShift,
    isShift,
    stopProcess,
    shiftFile: path.join(ROOT, 'src/night/shift.mjs'),
    baseConfigFile: path.join(ROOT, 'vesper.config.json'),
    log: (error) => process.stderr.write(`${error?.stack ?? error}\n`),
    live: {},
    isReadingResume: false,
    ...deliveryDefaults(home),
    ...rest,
  };
}

// ---------- Runs on disk ----------

const runsDir = (ctx) => path.join(ctx.home, 'runs');

function runDirOf(ctx, id) {
  const dir = path.join(runsDir(ctx), id);
  if (!RUN_ID.test(id) || !existsSync(dir)) throw new ApiError(404, 'unknown_run', 'There is no run with this id.');
  return dir;
}

const storeOf = (ctx, id) => new RunStore(runDirOf(ctx, id));

function lockOwner(dir) {
  try {
    return readJson(path.join(dir, 'lock.json'))?.pid ?? null;
  } catch {
    return null; // half-written by an owner that died
  }
}

const readLaunch = (dir) => readJson(path.join(dir, 'launch.json'), {});

function runningPid(ctx, id) {
  const dir = runDirOf(ctx, id);
  return [lockOwner(dir), readLaunch(dir).pid].find((pid) => pid && ctx.isShift(pid, id)) ?? null;
}

/** running | stopping | finished | stopped | interrupted */
function statusOf(ctx, id) {
  const dir = runDirOf(ctx, id);
  if (readJson(path.join(dir, 'state.json'))?.status === 'finished') return 'finished';
  const isStopAsked = Boolean(readLaunch(dir).stopAskedAt);
  if (runningPid(ctx, id)) return isStopAsked ? 'stopping' : 'running';
  return isStopAsked ? 'stopped' : 'interrupted';
}

const isWorking = (run) => run.status === 'running' || run.status === 'stopping';

function countBy(items, keyOf) {
  const counts = {};
  for (const item of items) counts[keyOf(item)] = (counts[keyOf(item)] ?? 0) + 1;
  return counts;
}

function runSummary(ctx, id) {
  const store = storeOf(ctx, id);
  const state = store.state() ?? {};
  const launch = readLaunch(store.dir);
  return {
    id,
    status: statusOf(ctx, id),
    practice: launch.practice === true,
    startedAt: state.startedAt ?? launch.startedAt ?? null,
    stopAt: launch.stopAt ?? null,
    endedAt: state.endedAt ?? null,
    endReason: redact(state.endReason ?? null),
    note: redact(state.note ?? null),
    cases: countBy(store.cases(), (item) => item.status),
  };
}

/** All runs, newest first. */
function allRuns(ctx) {
  return readdirSync(runsDir(ctx), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && RUN_ID.test(entry.name))
    .map((entry) => runSummary(ctx, entry.name))
    .sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')) || b.id.localeCompare(a.id));
}

// ---------- Resume, questions and facts ----------

const followUpsFile = (ctx) => path.join(ctx.home, 'resume-questions.json');
const resumeFile = (ctx) => path.join(ctx.home, 'resume.json');

/** Follow-up questions are a help. When they fail, the facts are still saved and the person is told. */
async function saveFollowUps(ctx, ask) {
  try {
    savePrivate(followUpsFile(ctx), await resumeQuestions({ facts: ctx.profile.load().facts, ask }));
    return null;
  } catch (error) {
    ctx.log(error);
    return 'Your facts are saved, but the AI could not write follow-up questions. You can go on without them.';
  }
}

async function readResume(ctx, bytes) {
  const { text, pages } = await ctx.readResumePdf(bytes);
  ctx.profile.load(); // a damaged profile must be reported before AI calls are spent
  const ask = ctx.makeAsk(ctx.home);
  const { facts, dropped } = await extractFacts({ text, ask });
  const added = ctx.profile.addFacts(facts);
  const pdf = path.join(ctx.home, 'resume.pdf');
  writeFileAtomic(pdf, bytes);
  chmodSync(pdf, 0o600);
  savePrivate(resumeFile(ctx), { uploadedAt: ctx.now().toISOString(), pages, found: facts.length, dropped: dropped.length, text });
  const notice = await saveFollowUps(ctx, ask);
  return { pages, found: facts.length, added, dropped, notice };
}

/** The person's own PDF, so the page can show the real résumé next to what Vesper found. */
function getResumePdf(ctx, { res }) {
  let bytes;
  try {
    bytes = readFileSync(path.join(ctx.home, 'resume.pdf'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new ApiError(404, 'not_found', 'No résumé is saved yet.');
    throw error;
  }
  res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': bytes.length });
  res.end(bytes);
}

async function postResume(ctx, { body }) {
  if (ctx.isReadingResume) throw conflict('busy', 'Vesper is still reading the last resume. Wait a moment.');
  ctx.isReadingResume = true;
  try {
    return await readResume(ctx, body);
  } finally {
    ctx.isReadingResume = false;
  }
}

function isAnswered({ id }, { answers, facts }) {
  const answer = answers.find((item) => item.questionId === id);
  return Boolean(answer) && facts.some((fact) => fact.id === answer.factId && fact.status === 'confirmed');
}

/** Questions of one case, from the picker, the checker and the form. */
const caseQuestions = ({ decision, check, form }) => [decision?.unknowns, check?.questions, form?.questions]
  .flatMap((list) => (Array.isArray(list) ? list : [])).filter((question) => question?.id && question.text);

const uniqueById = (items) => [...new Map(items.map((item) => [item.id, item])).values()];

function blockingQuestions(cases, profile) {
  return uniqueById(cases.filter((item) => item.status === 'needs_answer').flatMap(caseQuestions))
    .filter((question) => !isAnswered(question, profile));
}

function followUps(ctx, { facts }) {
  const refused = new Set(facts.filter((fact) => fact.status === 'rejected').map((fact) => fact.id));
  return readJson(followUpsFile(ctx), []).filter((question) => !refused.has(question.factId));
}

/** Everything still open: core questions, resume follow-ups, then what blocks applications of the newest run. */
function openQuestions(ctx, profile, newest = allRuns(ctx)[0]) {
  const jobs = newest ? blockingQuestions(storeOf(ctx, newest.id).cases(), profile) : [];
  const resume = followUps(ctx, profile).filter((question) => !isAnswered(question, profile));
  return uniqueById([...coreQuestions(profile), ...resume, ...jobs]);
}

function getQuestions(ctx) {
  return { questions: openQuestions(ctx, ctx.profile.load()), core: coreQuestions({ facts: [], answers: [] }) };
}

/** Find the question in Vesper's own records, so its words never come from the request. */
function findQuestion(ctx, id, profile) {
  const inCases = () => allRuns(ctx).flatMap((run) => storeOf(ctx, run.id).cases()).flatMap(caseQuestions);
  const saved = [...followUps(ctx, profile), ...inCases()].find((question) => question.id === id);
  if (saved) return saved;
  const earlier = profile.answers.find((answer) => answer.questionId === id);
  return earlier ? { id, text: earlier.question, kind: 'text', options: [] } : null;
}

const asOption = (value) => (typeof value === 'boolean' ? { true: 'Yes', false: 'No' }[value] : value);

function checkOptions(question, value) {
  const given = question.options ?? [];
  const options = question.kind === 'yesno' && given.length === 0 ? ['Yes', 'No'] : given;
  if (options.length === 0) return value;
  const values = (question.kind === 'multi' && Array.isArray(value) ? value : [value]).map(asOption);
  if (values.length === 0 || !values.every((item) => options.includes(item))) throw badRequest(`Pick from these answers: ${options.join(', ')}.`);
  return question.kind === 'multi' ? values : values[0];
}

function postAnswer(ctx, { body }) {
  const { questionId, value } = body;
  if (typeof questionId !== 'string' || value === undefined) throw badRequest('Send questionId and value.');
  if (JSON.stringify(value).length > MAX_ANSWER) throw badRequest(`This answer is too long. Keep it under ${MAX_ANSWER} characters.`);
  const profile = ctx.profile.load();
  const question = findQuestion(ctx, questionId, profile);
  const fact = ctx.profile.answer(questionId, question ? checkOptions(question, value) : value, question?.text);
  return { fact, open: openQuestions(ctx, ctx.profile.load()).length };
}

function getFacts(ctx) {
  const { facts, answers, updatedAt } = ctx.profile.load();
  return {
    facts,
    answers: answers.map(({ questionId, question, value, factId }) => ({ questionId, question, value, factId })),
    resumeText: readJson(resumeFile(ctx), {}).text ?? null,
    updatedAt,
    ready: ctx.profile.isReady(),
  };
}

/** An edit also confirms: the person wrote these words. */
function factChange({ action, text }) {
  if (action === 'confirm') return { status: 'confirmed' };
  if (action === 'reject') return { status: 'rejected' };
  if (action !== 'edit') throw badRequest('The action must be confirm, edit or reject.');
  if (typeof text !== 'string' || text.length > MAX_ANSWER) throw badRequest(`Send the new text, up to ${MAX_ANSWER} characters.`);
  return { status: 'confirmed', text };
}

function patchFact(ctx, { params, body }) {
  return { fact: ctx.profile.setFact(params.id, factChange(body)), ready: ctx.profile.isReady() };
}

// ---------- What to do next ----------

/** test: a pretend inbox. smtp: email leaves by itself. compose: email opens ready to send. */
const sendingMode = (ctx) => (ctx.isTestInbox ? 'test' : ctx.mailer.mode);

const isWaiting = (run) => REVIEWABLE.some((status) => run.cases[status] > 0);

function hasNewReport(ctx, run) {
  if (!run) return false;
  const ended = Date.parse(run.endedAt ?? run.startedAt ?? '');
  return isWaiting(run) || ctx.now().getTime() - ended < REPORT_IS_NEW_MS;
}

function nextStep(ctx, { profile, runs, required }) {
  if (runs.some(isWorking)) return 'running';
  if (!existsSync(resumeFile(ctx)) && profile.facts.length === 0) return 'resume';
  if (required > 0) return 'questions';
  if (profile.facts.some((fact) => fact.status === 'proposed') || !ctx.profile.isReady()) return 'facts';
  return hasNewReport(ctx, runs[0]) ? 'report' : 'ready';
}

function getState(ctx) {
  const profile = ctx.profile.load();
  const runs = allRuns(ctx);
  const required = ctx.profile.unansweredRequired().length;
  return {
    next: nextStep(ctx, { profile, runs, required }),
    runId: (runs.find(isWorking) ?? runs[0])?.id ?? null,
    counts: {
      facts: { proposed: 0, confirmed: 0, rejected: 0, ...countBy(profile.facts, (fact) => fact.status) },
      questions: { open: openQuestions(ctx, profile, runs[0]).length, required },
      runs: runs.length,
      cases: runs[0]?.cases ?? {},
    },
    sending: sendingMode(ctx),
  };
}

// ---------- Starting and stopping a run ----------

function readStopAt(ctx, stopAt, practice) {
  const now = ctx.now().getTime();
  if (stopAt === undefined && practice) return new Date(now + PRACTICE.hours * HOUR_MS).toISOString();
  const time = typeof stopAt === 'string' ? Date.parse(stopAt) : Number.NaN;
  if (!(time > now && time <= now + MAX_NIGHT_MS)) throw badRequest('Pick a stop time in the next 24 hours.');
  return new Date(time).toISOString();
}

/** The settings of this run: the shared config file, with the stop time and call limit the person picked. */
function runConfig(ctx, { practice, stopAt, maxModelCalls }) {
  const base = readJson(ctx.baseConfigFile, {});
  const calls = maxModelCalls ?? (practice ? PRACTICE.maxModelCalls : base.maxModelCalls);
  if (!Number.isInteger(calls) || calls < 1 || calls > MAX_CALLS) throw badRequest(`Pick a limit on AI calls from 1 to ${MAX_CALLS}.`);
  return { ...base, stopAt: readStopAt(ctx, stopAt, practice), maxModelCalls: calls, maxFinalists: base.maxFinalists ?? DEFAULT_FINALISTS };
}

const newRunId = (ctx) => `${ctx.now().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`;

function requireStartable(ctx) {
  if (!ctx.profile.isReady()) throw conflict('not_ready', 'Answer the required questions and confirm your facts first.');
  if (allRuns(ctx).some(isWorking)) throw conflict('already_running', 'A run is already going. Stop it before you start another.');
}

function postRun(ctx, { body }) {
  const practice = body.practice ?? false;
  if (typeof practice !== 'boolean') throw badRequest('practice must be true or false.');
  const config = runConfig(ctx, { ...body, practice });
  requireStartable(ctx);
  const id = newRunId(ctx);
  const runDir = path.join(runsDir(ctx), id);
  const configFile = path.join(runDir, 'config.json');
  const launchFile = path.join(runDir, 'launch.json');
  const launch = { pid: null, practice, startedAt: ctx.now().toISOString(), stopAt: config.stopAt };
  mkdirSync(runDir, { mode: 0o700 });
  savePrivate(configFile, config);
  savePrivate(launchFile, launch);
  try {
    const pid = ctx.launch({ shiftFile: ctx.shiftFile, runDir, configFile, practice, home: ctx.home });
    savePrivate(launchFile, { ...launch, pid });
  } catch (error) {
    rmSync(runDir, { recursive: true, force: true }); // nothing ran, so there is no run to show
    throw error;
  }
  return { run: runSummary(ctx, id) };
}

function stopRun(ctx, { params }) {
  const pid = runningPid(ctx, params.id);
  if (!pid) throw conflict('not_running', 'This run is not going any more.');
  const dir = runDirOf(ctx, params.id);
  const launch = readLaunch(dir);
  savePrivate(path.join(dir, 'launch.json'), { ...launch, stopAskedAt: ctx.now().toISOString() });
  ctx.stopProcess(pid, pid === launch.pid);
  return { run: runSummary(ctx, params.id) };
}

function getLive(ctx, { params, headers, res }) {
  const store = storeOf(ctx, params.id);
  openLive({
    res,
    file: store.path('journal.jsonl'),
    lastEventId: headers['last-event-id'],
    statusOf: () => statusOf(ctx, params.id),
    companyOf: (caseId) => store.getCase(String(caseId))?.job?.company ?? null,
    onError: ctx.log,
    ...ctx.live,
  });
}

// ---------- Cases ----------

function readCase(store, id) {
  const found = store.getCase(id);
  if (found?.id !== id) throw new ApiError(404, 'unknown_case', 'There is no application with this id in this run.');
  return found;
}

/** Only web links leave here, so a job post cannot plant a script link. */
const webLink = (url) => (/^https?:\/\//i.test(url ?? '') ? url : null);

const jobView = ({ job = {} }) => ({
  id: job.id, company: job.company, title: job.title, location: job.location, remote: job.remote, url: webLink(job.url), applyUrl: webLink(job.applyUrl), seenAt: job.seenAt,
});

/** A quote is shown only when it really is in the post. */
const reasonViews = ({ job, decision }) => (decision?.reasons ?? []).map(({ text, quote, factIds }) => ({
  text, factIds, quote: job && verifyQuote(quote, postText(job)) ? quote : null,
}));

const listOf = (value) => (Array.isArray(value) ? value : []);
const problemsOf = ({ check }) => listOf(check?.problems);
const isFixed = ({ proof }) => proof?.status === 'fixed';

/** What the person approves: the email, every answer, the fix that goes with them and the known problems. */
function seenText(item) {
  const { to = null, subject, body } = item.draft.email;
  return {
    email: { to, subject, body },
    answers: listOf(item.draft.answers).map(({ field, label, value }) => ({ field, label, value })),
    form: item.form?.filled ?? [],
    fix: isFixed(item) ? { repo: item.proof.repo, branch: item.proof.branch, diff: item.proof.diff } : null,
    problems: problemsOf(item),
  };
}

const versionOf = (item) => (item.draft ? digest(seenText(item)) : null);

const caseSummary = (item) => ({
  id: item.id,
  company: item.job?.company,
  title: item.job?.title,
  status: item.status,
  reason: redact(item.reason ?? (isTurnedDown(item) ? item.decision?.reasons?.[0]?.text : null) ?? null),
  score: item.decision?.score ?? null,
  hasFix: isFixed(item),
  problems: problemsOf(item).length,
});

const caseView = (ctx, runId, item) => ({
  id: item.id,
  status: item.status,
  reason: redact(item.reason ?? null),
  version: versionOf(item),
  job: jobView(item),
  decision: item.decision ? { fit: item.decision.fit, score: item.decision.score, reasons: reasonViews(item) } : null,
  proof: item.proof ? redact(item.proof) : null,
  email: item.draft?.email ?? null,
  answers: listOf(item.draft?.answers),
  form: item.form ? { filled: item.form.filled ?? [], questions: listOf(item.form.questions) } : null,
  problems: problemsOf(item),
  questions: uniqueById(caseQuestions(item)),
  claims: listOf(item.draft?.claims).map(({ text, factIds, proof }) => ({ text, factIds: listOf(factIds), proof: proof === true })),
  approval: item.approval ? { version: item.approval.version, at: item.approval.at } : null,
  delivery: deliveryView(ctx, runId, item),
});

const getRuns = (ctx) => ({ runs: allRuns(ctx) });
const getCases = (ctx, { params }) => ({ cases: storeOf(ctx, params.id).cases().map(caseSummary) });
const getCase = (ctx, { params }) => ({ case: caseView(ctx, params.id, readCase(storeOf(ctx, params.id), params.caseId)) });

/**
 * Change one case while holding the run lock, so the night shift and the person never write
 * the same case at once. change gets the case and returns what to save.
 */
function updateCase(ctx, { id, caseId }, change) {
  const store = storeOf(ctx, id);
  const lock = acquireLock(store.dir);
  try {
    const item = readCase(store, caseId);
    const patch = change(item);
    return { case: caseView(ctx, id, patch ? store.saveCase(caseId, patch) : item), sending: sendingMode(ctx) };
  } finally {
    lock.release();
  }
}

function requireSeen(item, version) {
  if (typeof version !== 'string') throw badRequest('Send the version of the text you read.');
  if (!item.draft) throw conflict('no_draft', 'This application has no draft yet.');
  if (version !== versionOf(item)) throw conflict('draft_changed', 'This application changed after you opened it. Read it again before you go on.');
}

function requireStatus(item, allowed) {
  if (allowed.includes(item.status)) return;
  const hint = DECIDED.includes(item.status) ? ' Undo your decision first.' : '';
  throw conflict('wrong_status', `This cannot be done while the application is "${String(item.status).replaceAll('_', ' ')}".${hint}`);
}

// ---------- Editing a draft ----------

function readText(value, what, max) {
  if (typeof value !== 'string' || !value.trim()) throw badRequest(`The ${what} cannot be empty.`);
  if (value.length > max) throw badRequest(`The ${what} is too long. Keep it under ${max} characters.`);
  return value;
}

function editEmail(email, change = {}) {
  if (change === null || typeof change !== 'object') throw badRequest('email must hold to, subject or body.');
  const next = { to: email.to ?? null, subject: email.subject, body: email.body };
  if (change.to !== undefined) next.to = change.to || null;
  if (change.subject !== undefined) next.subject = readText(change.subject, 'subject', MAX_SUBJECT);
  if (change.body !== undefined) next.body = readText(change.body, 'email', MAX_BODY);
  if (next.to !== null && (typeof next.to !== 'string' || !isEmail(next.to))) throw badRequest('Write one email address, or leave it empty.');
  if (/[\r\n]/.test(next.subject)) throw badRequest('The subject must stay on one line.');
  return next;
}

/** New values by field name. Only fields the draft already has can be edited. */
function readAnswerEdits(changes, answers) {
  if (!Array.isArray(changes)) throw badRequest('answers must be a list of field and value.');
  const known = new Set(answers.map((answer) => answer.field));
  return new Map(changes.map((change) => {
    if (!known.has(change?.field)) throw badRequest('One of these answers is for a field this application does not have.');
    return [change.field, readText(change.value, 'answer', MAX_ANSWER)];
  }));
}

/** An edited answer no longer rests on the facts the old one named. */
const editAnswer = (answer, edits) => (edits.has(answer.field) && edits.get(answer.field) !== answer.value
  ? { ...answer, value: edits.get(answer.field), factIds: [] } : answer);

function editForm(form, edits) {
  if (!Array.isArray(form?.filled)) return form ?? null;
  return { ...form, filled: form.filled.map((entry) => (edits.has(entry.field) ? { ...entry, value: edits.get(entry.field) } : entry)) };
}

const wordsOfDraft = ({ email, answers }) => tidy([email.subject, email.body, email.to ?? '', ...answers.map((answer) => answer.value)].join('\n'));

function editDraft(item, body) {
  const answers = listOf(item.draft.answers);
  const edits = readAnswerEdits(body.answers ?? [], answers);
  const draft = { ...item.draft, email: editEmail(item.draft.email, body.email), answers: answers.map((answer) => editAnswer(answer, edits)) };
  const text = wordsOfDraft(draft);
  draft.claims = listOf(draft.claims).filter((claim) => text.includes(tidy(claim.text)));
  return { draft, form: editForm(item.form, edits) };
}

// ---------- Checking a draft against today's facts ----------

/** What plain code finds wrong now. An answer only the person can give counts as a problem too. */
function factProblems(ctx, { job, proof }, draft) {
  const { problems, questions } = checkClaims({ draft: { ...draft, claims: listOf(draft.claims) }, facts: ctx.profile.load().facts, proof, job });
  return [...problems, ...questions.map(({ text }) => ({ text, why: 'No confirmed answer of yours backs this up.' }))];
}

const isSameProblem = (a) => (b) => a.text === b.text && a.why === b.why;
const without = (problems, others) => problems.filter((problem) => !others.some(isSameProblem(problem)));

/** Findings of the AI checker cannot be made again by code, so they stay while their words are still there. */
function problemsAfterEdit(ctx, item, draft) {
  const { job, proof } = item;
  const byCode = [...factProblems(ctx, item, item.draft), ...formProblems({ draft: item.draft, job, facts: ctx.profile.load().facts, proof })];
  const text = wordsOfDraft(draft);
  const kept = without(problemsOf(item), byCode).filter((problem) => text.includes(tidy(problem.text)));
  const found = factProblems(ctx, item, draft);
  return [...without(kept, found), ...found];
}

const hasOpenQuestions = (ctx, item) => blockingQuestions([item], ctx.profile.load()).length > 0;

function patchDraft(ctx, { params, body }) {
  return updateCase(ctx, params, (item) => {
    requireStatus(item, REVIEWABLE);
    requireSeen(item, body.version);
    const { draft, form } = editDraft(item, body);
    const problems = problemsAfterEdit(ctx, item, draft);
    const status = hasOpenQuestions(ctx, item) ? item.status : 'ready';
    return { draft, form, status, check: { ...item.check, ok: problems.length === 0, problems }, editedAt: ctx.now().toISOString() };
  });
}

// ---------- The person's decision ----------

const decided = (ctx, item, status, extra) => ({ status, decidedFrom: item.status, decidedAt: ctx.now().toISOString(), ...extra });

/** Facts can change after the draft was checked. What is new must be read before it is approved. */
function requireNothingNew(ctx, item) {
  if (without(factProblems(ctx, item, item.draft), problemsOf(item)).length > 0) {
    throw conflict('facts_changed', 'This application no longer matches your confirmed facts. Edit it, or confirm the fact again.');
  }
}

function approval(ctx, item, body) {
  requireSeen(item, body.version);
  requireNothingNew(ctx, item);
  if (problemsOf(item).length > 0 && body.acceptProblems !== true) {
    throw conflict('has_problems', 'This application has open problems. Fix them, or approve it with acceptProblems after you read them.');
  }
  return { version: body.version, at: ctx.now().toISOString(), ...seenText(item) };
}

function approveCase(ctx, { params, body }) {
  return updateCase(ctx, params, (item) => {
    if (item.status === 'approved' && item.approval?.version === body.version) return null; // pressed twice
    requireStatus(item, ['ready']);
    return decided(ctx, item, 'approved', { approval: approval(ctx, item, body), delivery: null });
  });
}

const saveQuietly = (ctx, { id, caseId }) => (change) => {
  const store = storeOf(ctx, id);
  const lock = acquireLock(store.dir);
  try {
    return store.saveCase(caseId, change(readCase(store, caseId)));
  } finally {
    lock.release();
  }
};

/** Approve these exact words and send them after a short wait. Pressing twice sends once. */
function applyCase(ctx, { params, body }) {
  return updateCase(ctx, params, (item) => {
    const state = deliveryView(ctx, params.id, item)?.state ?? null;
    if (['waiting', 'sending'].includes(state)) return null;
    if (state === 'unsure') throw conflict('unsure', 'This may already have been sent. Check first, then say what you found.');
    requireStatus(item, CAN_APPLY_AGAIN.includes(state) ? ['ready', 'approved'] : ['ready']);
    const seen = approval(ctx, item, body);
    schedule(ctx, params, saveQuietly(ctx, params));
    const start = item.status === 'ready' ? decided(ctx, item, 'approved', {}) : {};
    return { ...start, approval: seen, delivery: { state: 'waiting', at: ctx.now().toISOString(), waitMs: ctx.undoMs } };
  });
}

/** The person finished or checked it themselves, and says if the application went out. */
function settleCase(ctx, { params, body }) {
  if (typeof body.sent !== 'boolean') throw badRequest('sent must be true or false.');
  return updateCase(ctx, params, (item) => {
    const view = deliveryView(ctx, params.id, item);
    if (!['opened', 'unsure'].includes(view?.state)) throw conflict('nothing_to_settle', 'There is nothing to confirm for this application.');
    const at = ctx.now().toISOString();
    if (body.sent) return { status: 'sent', delivery: { state: 'sent', by: 'person', at } };
    const message = view.messageId && ctx.outbox.get(view.messageId);
    if (message?.status === 'unsure') ctx.outbox.confirmNotSent(message.id);
    return { delivery: { state: 'stopped', reason: 'Not sent yet.', at } };
  });
}

function rejectCase(ctx, { params }) {
  return updateCase(ctx, params, (item) => {
    if (item.status === 'rejected_by_person') return null;
    requireStatus(item, REVIEWABLE);
    return decided(ctx, item, 'rejected_by_person', { approval: null });
  });
}

function undoCase(ctx, { params }) {
  return updateCase(ctx, params, (item) => {
    if (!DECIDED.includes(item.status)) throw conflict('nothing_to_undo', 'There is no decision to undo here.');
    if (deliveryView(ctx, params.id, item)?.state === 'unsure') throw conflict('unsure', 'This may already have been sent. Check first, then say what you found.');
    if (!cancel(ctx, params)) throw conflict('already_sending', 'This is already on its way, so it cannot be undone.');
    return { delivery: null, status: item.decidedFrom ?? 'ready', decidedFrom: null, decidedAt: null, approval: null };
  });
}

// ---------- The report ----------

const isTurnedDown = (item) => item.status === 'turned_down';
const isFinalist = (item) => item.decision?.fit === 'finalist' && !isTurnedDown(item);
const companiesOf = (cases) => new Set(cases.map((item) => item.job?.company).filter(Boolean));

function reportTotals(cases) {
  const kept = companiesOf(cases.filter((item) => !isTurnedDown(item)));
  const count = (test) => cases.filter(test).length;
  return {
    jobs: cases.length,
    companies: companiesOf(cases).size,
    companiesTurnedDown: [...companiesOf(cases.filter(isTurnedDown))].filter((company) => !kept.has(company)).length,
    turnedDown: count(isTurnedDown),
    finalists: count(isFinalist),
    fixes: count(isFixed),
    failed: count((item) => item.status === 'failed'),
    byStatus: countBy(cases, (item) => item.status),
  };
}

function turnedDownView(item) {
  const reasons = reasonViews(item);
  const best = reasons.find((reason) => reason.quote) ?? reasons[0];
  return { id: item.id, job: jobView(item), reason: best?.text ?? redact(item.reason ?? null), quote: best?.quote ?? null };
}

const failureView = (item) => ({ id: item.id, company: item.job?.company, title: item.job?.title, url: webLink(item.job?.url), reason: redact(item.reason ?? 'No reason was recorded.') });

/** A finalist without a fix is a failure worth telling, even when the application itself is fine. */
const noFixView = (item) => ({ id: item.id, company: item.job?.company, title: item.job?.title, reason: redact(item.proof.reason || 'No reason was recorded.') });

function getReport(ctx, { params }) {
  const store = storeOf(ctx, params.id);
  const cases = store.cases();
  const { records, torn } = readJournal(store.path('journal.jsonl'));
  return {
    run: runSummary(ctx, params.id),
    totals: {
      ...reportTotals(cases),
      modelCalls: readJson(store.path('model-budget.json'))?.used ?? null,
      restarts: records.filter((record) => record.stage === 'shift' && record.decision === 'resumed').length,
      damagedLogLines: torn,
    },
    finalists: cases.filter(isFinalist).map((item) => caseView(ctx, params.id, item)),
    turnedDown: cases.filter(isTurnedDown).map(turnedDownView),
    failures: cases.filter((item) => item.status === 'failed').map(failureView),
    withoutFix: cases.filter((item) => item.proof?.status === 'none').map(noFixView),
    questions: blockingQuestions(cases, ctx.profile.load()),
  };
}

// ---------- Routes ----------

const CASE = '/api/runs/:id/cases/:caseId';

/** The newest run that holds this case. */
function runOfCase(ctx, caseId) {
  const run = allRuns(ctx).find(({ id }) => storeOf(ctx, id).getCase(caseId)?.id === caseId);
  if (!run) throw new ApiError(404, 'unknown_case', 'There is no application with this id.');
  return run.id;
}

/** /api/cases/:caseId names only the case. The body can name its run as runId, else the newest run counts. */
const withRun = (handler) => (ctx, { params, body }) => {
  const id = body.runId ?? runOfCase(ctx, params.caseId);
  if (typeof id !== 'string') throw badRequest('runId must be the id of a run.');
  return handler(ctx, { params: { ...params, id }, body });
};

/** body: json by default for writes, or pdf. stream: the handler answers by itself. */
export const ROUTES = [
  { method: 'GET', path: '/api/state', run: getState },
  { method: 'POST', path: '/api/resume', run: postResume, body: 'pdf', limit: MAX_RESUME_BYTES },
  { method: 'GET', path: '/api/resume', run: getResumePdf, stream: true },
  { method: 'GET', path: '/api/questions', run: getQuestions },
  { method: 'POST', path: '/api/answers', run: postAnswer },
  { method: 'GET', path: '/api/facts', run: getFacts },
  { method: 'PATCH', path: '/api/facts/:id', run: patchFact },
  { method: 'GET', path: '/api/runs', run: getRuns },
  { method: 'POST', path: '/api/runs', run: postRun, status: 201 },
  { method: 'POST', path: '/api/runs/:id/stop', run: stopRun },
  { method: 'GET', path: '/api/runs/:id/live', run: getLive, stream: true },
  { method: 'GET', path: '/api/runs/:id/cases', run: getCases },
  { method: 'GET', path: CASE, run: getCase },
  { method: 'GET', path: '/api/runs/:id/report', run: getReport },
  { method: 'PATCH', path: '/api/cases/:caseId/draft', run: withRun(patchDraft) },
  { method: 'POST', path: '/api/cases/:caseId/approve', run: withRun(approveCase) },
  { method: 'POST', path: '/api/cases/:caseId/apply', run: withRun(applyCase) },
  { method: 'POST', path: '/api/cases/:caseId/settle', run: withRun(settleCase) },
  { method: 'POST', path: '/api/cases/:caseId/reject', run: withRun(rejectCase) },
  { method: 'POST', path: '/api/cases/:caseId/undo', run: withRun(undoCase) },
];
