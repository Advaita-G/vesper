import { cleanText, loadPrompt } from '../profile/resume.mjs';
import {
  addressesIn, confirmedFacts, fieldName, isFixed, mentions, sentencesOf, tidy, wordsOf,
} from './claims.mjs';

const MAX_DESCRIPTION = 12_000;
const MAX_DIFF = 6_000;
const MAX_SUBJECT = 60; // the subject stays under this
const MIN_WORDS = 90;
const MAX_WORDS = 150;
const ATTEMPTS = 2; // the first draft plus one repair of its form

const FILLER = [
  'passionate', 'finds you well', 'perfect fit', 'great fit', 'ideal candidate', 'dream job', 'dream company', 'huge fan', 'big fan',
  'impressed by', 'inspired by', 'long admired', 'excited to', 'thrilled', 'honored', 'world class', 'cutting edge', 'amazing',
  'incredible', 'groundbreaking', 'fast learner', 'hard worker', 'team player',
];
const SCHOOL_RULES = [
  'enrolled', 'pursuing', 'student', 'students', 'undergraduate', 'undergraduates', 'graduate', 'graduating', 'graduation', 'degree',
  'bachelor', "bachelor's", 'bachelors', 'master', "master's", 'masters', 'phd', 'university', 'college', 'high school', 'sophomore', 'penultimate',
  'eligible', 'eligibility', 'years old', 'or older', 'at least 18',
];
const SKIPPED_FIELDS = new Set(['file', 'hidden', 'password', 'submit', 'button']);
const MULTI_FIELDS = new Set(['checkbox', 'select-multiple', 'multi']);

export class WriterError extends Error {
  name = 'WriterError';

  /** code: held | bad_reply */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ---------- What the models may see ----------

const jobInput = (job) => ({
  company: job.company,
  title: job.title,
  location: job.location,
  remote: job.remote,
  url: job.url,
  description: String(job.description ?? '').slice(0, MAX_DESCRIPTION),
});

const factInput = ({ id, kind, text, source }) => ({ id, kind, text, from: source?.type ?? null, quote: source?.quote ?? '' });

function proofInput(proof) {
  if (!isFixed(proof)) return { status: 'none' };
  const { status, repo, title, promise, impact, testFile, diff, checks } = proof;
  return { status, repo, title, promise, impact, testFile, checks, diff: String(diff ?? '').slice(0, MAX_DIFF) };
}

const hasSchoolRule = (job) => mentions(`${job.title} ${job.description}`, SCHOOL_RULES);

/** The shared input of the Writer and the Checker: only confirmed facts, and a fix only when it is finished. */
export const applicationInput = ({ job, facts, proof }) => ({
  job: jobInput(job),
  facts: confirmedFacts(facts).map(factInput),
  proof: proofInput(proof),
  hasSchoolRule: hasSchoolRule(job),
});

// ---------- The form of the email ----------

function subjectProblems(subject, job) {
  const problems = [];
  if (!subject) problems.push('The subject is empty.');
  if (subject.length >= MAX_SUBJECT) problems.push(`The subject has ${subject.length} characters. It must stay under ${MAX_SUBJECT}.`);
  const titleWords = wordsOf(job.title).filter((word) => word.length > 3).map((word) => word.toLowerCase());
  if (titleWords.length > 0 && !mentions(subject, titleWords)) problems.push('The subject does not name the role.');
  return problems;
}

function bodyProblems(body) {
  const count = body.split(/\s/).filter(Boolean).length;
  const problems = [];
  if (count < MIN_WORDS || count > MAX_WORDS) problems.push(`The body has ${count} words. It must have ${MIN_WORDS} to ${MAX_WORDS}.`);
  if (/\*\*|^#{1,6} |\]\(|<\/[a-z]/m.test(body)) problems.push('The body must be plain text, with no Markdown or HTML.');
  return problems;
}

function fixOpeningProblems({ email, claims }, proof) {
  if (!isFixed(proof)) return [];
  const isGreeting = (sentence) => sentence.endsWith(',') || mentions(sentence.split(' ')[0], ['hi', 'hello', 'dear']);
  const opening = sentencesOf(email.body).find((sentence) => !isGreeting(sentence)) ?? '';
  const isAboutFix = claims.some(({ proof: usesProof, text }) => {
    const claim = tidy(text);
    return usesProof && claim && (claim.includes(opening) || opening.includes(claim));
  });
  const problems = isAboutFix ? [] : ['The email must open with the bug, marked as a claim with proof true.'];
  if (!mentions(email.body, ['fix']) || !mentions(email.body, ['test', 'tests'])) problems.push('The email must say that a fix with a test is ready.');
  return problems;
}

function schoolProblems({ claims }, job, facts) {
  const school = new Set(confirmedFacts(facts).filter((fact) => fact.kind === 'education').map((fact) => fact.id));
  if (!hasSchoolRule(job) || school.size === 0) return [];
  const isStated = claims.some((claim) => claim.factIds.some((id) => school.has(id)));
  return isStated ? [] : ['The post has an eligibility rule, so the email must state the school level from an education fact.'];
}

/** Only the résumé leaves with an application, so a letter may not say that a fix or a test is attached. */
function attachmentProblems(text) {
  return sentencesOf(text)
    .filter((sentence) => /\b(?:attach(?:ed|ing|ment|ments)?|enclosed)\b/i.test(sentence) && !/r[eé]sum[eé]|\bcv\b/i.test(sentence))
    .map((sentence) => ({ text: sentence, why: 'Only your résumé goes with an application. Nothing else is attached.' }));
}

/** What is wrong with the form of a draft, as { text, why }. Whether it is true is checked in claims.mjs. */
export function formProblems({ draft, job, facts, proof }) {
  const { subject, body } = draft.email;
  const everything = [subject, body, ...draft.answers.map((answer) => answer.value)].join('\n');
  const general = [
    ...bodyProblems(body), ...fixOpeningProblems(draft, proof), ...schoolProblems(draft, job, facts),
    ...(everything.includes('\u2014') ? ['The text has an em dash. Use a comma or a new sentence.'] : []),
  ];
  return [
    ...subjectProblems(subject, job).map((why) => ({ text: subject, why })),
    ...general.map((why) => ({ text: '', why })),
    ...attachmentProblems(everything),
    ...FILLER.filter((phrase) => mentions(everything, [phrase])).map((text) => ({ text, why: 'This is filler or flattery. Cut it.' })),
  ];
}

// ---------- Reading the reply ----------

const badReply = (what) => new WriterError('bad_reply', `The AI did not return a usable application: ${what}. Try again.`);

function readFactIds(value) {
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string')) throw badReply('a list of fact ids is missing');
  return [...new Set(value)];
}

function readClaim(raw) {
  if (!cleanText(raw?.text)) throw badReply('a claim has no text');
  return { text: raw.text.trim(), factIds: readFactIds(raw.factIds), proof: raw.proof === true };
}

function readEmail(raw, job) {
  if (!cleanText(raw?.subject) || !cleanText(raw?.body)) throw badReply('the email has no subject or no body');
  const to = cleanText(raw.to).toLowerCase();
  const isPublished = to.includes('@') && addressesIn(job.description).includes(to);
  return { to: isPublished ? to : null, subject: cleanText(raw.subject), body: raw.body.trim() };
}

const optionText = (option) => cleanText(typeof option === 'string' ? option : option?.label ?? option?.value);

/** The exact option of a choice field. Anything else becomes empty, and an empty answer becomes a question. */
function fitValue(value, { type, options }) {
  const choices = (Array.isArray(options) ? options : []).map(optionText).filter(Boolean);
  if (choices.length === 0 || MULTI_FIELDS.has(type)) return value;
  return choices.find((choice) => choice.toLowerCase() === value.toLowerCase()) ?? '';
}

function readAnswer(field, answers) {
  const name = fieldName(field);
  const raw = answers.find((answer) => answer?.field === name);
  const value = fitValue(typeof raw?.value === 'string' ? raw.value.trim() : '', field);
  return { field: name, label: cleanText(field.label) || name, value, factIds: value ? readFactIds(raw.factIds) : [] };
}

/** Build the Draft shape. Every form field gets one entry, and entries for unknown fields are dropped. */
function readDraft(reply, { job, fields }) {
  if (reply?.hold) throw new WriterError('held', `The AI cannot be used now: ${reply.hold}.`);
  if (!Array.isArray(reply?.claims)) throw badReply('there is no list of claims');
  const answers = Array.isArray(reply.answers) ? reply.answers : [];
  return {
    email: readEmail(reply.email, job),
    answers: fields.map((field) => readAnswer(field, answers)),
    claims: reply.claims.map(readClaim),
  };
}

// ---------- Writing ----------

const fieldInput = (field) => ({
  field: fieldName(field),
  label: cleanText(field.label),
  type: field.type ?? 'text',
  options: (Array.isArray(field.options) ? field.options : []).map(optionText).filter(Boolean),
  required: field.required !== false,
});

/**
 * Write the email and the form answers. ask(promptText, input) resolves to a JSON object.
 * problems are the Checker's findings to repair. A draft with a wrong form is repaired once here;
 * what is still wrong then is reported by the Checker. Throws a WriterError, or the error of ask.
 */
export async function writeApplication({ job, facts, proof, fields = [], ask, problems = [] }) {
  const prompt = await loadPrompt('write-application');
  const usable = fields.filter((field) => fieldName(field) && !SKIPPED_FIELDS.has(field.type));
  const input = { ...applicationInput({ job, facts, proof }), fields: usable.map(fieldInput) };
  let open = [...problems];
  let draft = null;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    draft = readDraft(await ask(prompt, { ...input, problems: open, previousDraft: draft }), { job, fields: usable });
    const found = formProblems({ draft, job, facts, proof });
    if (found.length === 0) return draft;
    open = [...problems, ...found];
  }
  return draft;
}
