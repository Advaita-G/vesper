import { readFileSync } from 'node:fs';
import { digest } from '../night/journal.mjs';
import { loadCompanies } from './boards.mjs';
import { hardRules, postText } from './rules.mjs';

const BATCH_SIZE = 4;
const MAX_PER_COMPANY = 2;
const MAX_DESCRIPTION = 12_000;
const MAX_MODEL_QUESTIONS = 2;
const MIN_QUOTE = 3;
const STOPS_ASKING = new Set(['plan_limit', 'budget_spent']);

const loadPrompt = () => readFileSync(new URL('../../prompts/pick-jobs.md', import.meta.url), 'utf8');

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const collapse = (value) => value.split(/\s+/).filter(Boolean).join(' ');
const isWordChar = (char) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

/**
 * True when the quote is in the text once whitespace is collapsed. A match that
 * cuts a word does not count: "paid role" is not a quote of "unpaid role".
 */
export function verifyQuote(quote, text) {
  if (typeof quote !== 'string' || typeof text !== 'string') return false;
  const wanted = collapse(quote);
  if (wanted.length < MIN_QUOTE) return false;
  const source = collapse(text);
  for (let at = source.indexOf(wanted); at >= 0; at = source.indexOf(wanted, at + 1)) {
    const end = at + wanted.length;
    const cutsStart = isWordChar(wanted[0]) && isWordChar(source[at - 1]);
    const cutsEnd = isWordChar(wanted.at(-1)) && isWordChar(source[end]);
    if (!cutsStart && !cutsEnd) return true;
  }
  return false;
}

// ---------- Checking the model's answer ----------

function reasonProblem(reason, job, factIds) {
  if (!isText(reason?.text)) return 'a reason has no text';
  if (!verifyQuote(reason.quote, postText(job))) return 'a quote is not in the post';
  if (!Array.isArray(reason.factIds)) return 'a reason has no list of fact ids';
  return reason.factIds.every((id) => factIds.has(id)) ? null : 'a reason names a fact that does not exist';
}

/** Keep the reasons that hold up and say what was wrong with the others. */
function checkReasons(reasons, job, factIds) {
  const kept = [];
  const problems = [];
  for (const reason of Array.isArray(reasons) ? reasons : []) {
    const problem = reasonProblem(reason, job, factIds);
    if (problem) problems.push(problem);
    else kept.push({ text: reason.text.trim(), quote: reason.quote, factIds: [...reason.factIds] });
  }
  return { kept, problems };
}

function toQuestion(raw, job) {
  if (!isText(raw?.text)) return null;
  const options = Array.isArray(raw.options) ? raw.options.filter(isText) : [];
  const isChoice = raw.kind === 'choice' && options.length >= 2;
  const plainKind = raw.kind === 'yesno' ? 'yesno' : 'text';
  return {
    id: `q_${digest(raw.text.trim().toLowerCase())}`,
    text: raw.text.trim(),
    why: isText(raw.why) ? raw.why.trim() : 'The post asks about this.',
    kind: isChoice ? 'choice' : plainKind,
    options: isChoice ? options : [],
    required: false,
    from: 'job',
    jobId: job.id,
  };
}

const modelQuestions = (unknowns, job) => (Array.isArray(unknowns) ? unknowns : [])
  .map((raw) => toQuestion(raw, job)).filter(Boolean).slice(0, MAX_MODEL_QUESTIONS);

const isScore = (score) => typeof score === 'number' && score >= 0 && score <= 100;

const undecided = (why, unknowns = []) => ({ decision: { fit: 'unknown', reasons: [], unknowns, score: 0 }, why });

/** Turn one raw answer into a Decision. An answer that does not hold up becomes "unknown", never a rejection. */
function checkAnswer(raw, { job, factIds, blocking }) {
  const { kept: reasons, problems } = checkReasons(raw.reasons, job, factIds);
  const unknowns = [...blocking, ...modelQuestions(raw.unknowns, job)];
  if (raw.fit !== 'finalist' && raw.fit !== 'turned_down') return { ...undecided('the model gave no clear verdict', unknowns), problems };
  if (reasons.length === 0) return { ...undecided('the model gave no reason that could be checked', unknowns), problems };
  if (raw.fit === 'turned_down') return { decision: { fit: 'turned_down', reasons, unknowns: [], score: 0 }, why: reasons[0].text, problems };
  if (!isScore(raw.score)) return { ...undecided('the model gave no valid score', unknowns), problems };
  const fit = blocking.length > 0 ? 'unknown' : 'finalist';
  const why = blocking.length > 0 ? 'an answer from you is needed first' : reasons[0].text;
  return { decision: { fit, reasons, unknowns, score: raw.score }, why, problems };
}

// ---------- Asking the model ----------

const jobInput = (job) => ({
  id: job.id,
  company: job.company,
  title: job.title,
  location: job.location,
  remote: job.remote,
  description: String(job.description ?? '').slice(0, MAX_DESCRIPTION),
  isShortened: String(job.description ?? '').length > MAX_DESCRIPTION,
});

/** The model's answers by job id. A job answered twice has no usable answer. */
function answersById(reply) {
  if (!Array.isArray(reply?.decisions)) throw new Error('the model did not return a list of decisions');
  const answers = new Map();
  for (const raw of reply.decisions) {
    if (isText(raw?.jobId)) answers.set(raw.jobId, answers.has(raw.jobId) ? null : raw);
  }
  return answers;
}

/** Ask about one batch. Returns {answers} or {why, stop} when there is no usable reply. */
async function askBatch(batch, { ask, prompt, facts }) {
  try {
    const reply = await ask(prompt, { facts, jobs: batch.map(({ job }) => jobInput(job)) });
    if (reply?.hold) return { why: `the model stopped: ${reply.hold}`, stop: true };
    return { answers: answersById(reply) };
  } catch (error) {
    return { why: `the model call failed: ${error?.message ?? error}`, stop: STOPS_ASKING.has(error?.kind) };
  }
}

function judge({ job, blocking }, result, factIds) {
  if (!result.answers) return { ...undecided(result.why, blocking), problems: [result.why] };
  const raw = result.answers.get(job.id);
  if (!raw) return { ...undecided('the model gave no single answer for this job', blocking), problems: ['no single answer from the model'] };
  return checkAnswer(raw, { job, factIds, blocking });
}

async function judgeAll(open, context) {
  const factIds = new Set(context.facts.map((fact) => fact.id));
  const judged = [];
  let stopped = null;
  for (let at = 0; at < open.length; at += BATCH_SIZE) {
    const batch = open.slice(at, at + BATCH_SIZE);
    const result = stopped ?? await askBatch(batch, context);
    if (result.stop) stopped = result;
    for (const item of batch) judged.push({ job: item.job, ...judge(item, result, factIds) });
  }
  return judged;
}

// ---------- Ranking ----------

const companyKey = (value) => String(value.slug ?? value.company ?? value.name).toLowerCase();

function rank(entries, companies) {
  const withGithub = new Set(companies.filter((company) => company.github).map(companyKey));
  const github = (entry) => Number(withGithub.has(companyKey(entry.job)));
  return [...entries].sort((a, b) => b.decision.score - a.decision.score
    || github(b) - github(a)
    || a.job.id.localeCompare(b.job.id));
}

function choose(ranked, maxFinalists) {
  const perCompany = new Map();
  const finalists = [];
  const notChosen = [];
  for (const entry of ranked) {
    const key = companyKey(entry.job);
    const count = perCompany.get(key) ?? 0;
    if (count >= MAX_PER_COMPANY) {
      notChosen.push({ ...entry, why: `${MAX_PER_COMPANY} better roles at ${entry.job.company} were chosen` });
    } else if (finalists.length >= maxFinalists) {
      notChosen.push({ ...entry, why: `the limit of ${maxFinalists} finalists was reached` });
    } else {
      finalists.push(entry);
      perCompany.set(key, count + 1);
    }
  }
  return { finalists, notChosen };
}

// ---------- The whole step ----------

function sortByRules(jobs, profile) {
  const turnedDown = [];
  const open = [];
  for (const job of new Map(jobs.map((item) => [item.id, item])).values()) {
    const { verdict, reasons, unknowns } = hardRules(job, profile);
    if (verdict === 'turned_down') turnedDown.push({ job, decision: { fit: 'turned_down', reasons, unknowns: [], score: 0 }, why: reasons[0].text });
    else open.push({ job, blocking: unknowns });
  }
  return { turnedDown, open };
}

/**
 * Choose finalists. ask(promptText, input) resolves to a JSON object. Every entry is
 * { job, decision, why }. Jobs in `unknown` have decision.fit "unknown": they wait for
 * the person or could not be judged. `notChosen` fit, but lost on rank or a limit.
 */
export async function pickJobs({ jobs, profile, ask, maxFinalists, companies = loadCompanies(), prompt = loadPrompt() }) {
  if (!Number.isInteger(maxFinalists) || maxFinalists < 0) throw new RangeError('maxFinalists must be a non-negative integer');
  const { turnedDown, open } = sortByRules(jobs, profile);
  const facts = (profile?.facts ?? [])
    .filter((fact) => fact.status === 'confirmed' && fact.kind !== 'contact') // contact details do not help the choice
    .map(({ id, kind, text }) => ({ id, kind, text }));
  const judged = await judgeAll(open, { ask, prompt, facts });
  const problems = judged.flatMap(({ job, problems: list }) => list.map((message) => ({ jobId: job.id, message })));
  const entries = judged.map(({ job, decision, why }) => ({ job, decision, why }));
  const withFit = (fit) => entries.filter((entry) => entry.decision.fit === fit);
  return {
    ...choose(rank(withFit('finalist'), companies), maxFinalists),
    turnedDown: [...turnedDown, ...withFit('turned_down')],
    unknown: rank(withFit('unknown'), companies),
    problems,
  };
}
