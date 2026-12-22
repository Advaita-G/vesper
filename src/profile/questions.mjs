import { digest } from '../night/journal.mjs';
import { cleanText, loadPrompt } from './resume.mjs';

export const MAX_RESUME_QUESTIONS = 4;

/**
 * The core questions, in the order the person sees them.
 * factKind and label turn an answer into a fact. repeats spots a follow-up that asks the same thing.
 */
const CORE = [
  {
    id: 'q_contact',
    text: 'Which email address should companies reply to?',
    why: 'Your resume shows no email address, and a company needs one to answer you.',
    factKind: 'contact',
    label: 'Email',
    repeats: /\b(?:email address|phone number)\b/i,
  },
  {
    id: 'q_grade',
    text: 'What school year are you in, or when do you graduate?',
    why: 'Many internships are only open to certain years.',
    factKind: 'education',
    label: 'School year or graduation date',
    repeats: /\b(?:when (?:do|will|did) you graduate|graduation (?:date|year)|(?:school|college) year|which grade|what grade)\b/i,
  },
  {
    id: 'q_age',
    text: 'Which age range are you in?',
    why: 'Some internships have a minimum age. Vesper skips the ones you cannot take.',
    kind: 'choice',
    options: ['Under 16', '16 to 17', '18 or older'],
    factKind: 'eligibility',
    label: 'Age range',
    repeats: /\b(?:how old|your age|age range)\b/i,
  },
  {
    id: 'q_country',
    text: 'Which country do you want to work in?',
    why: 'The rules for interns depend on the country.',
    factKind: 'eligibility',
    label: 'Country to work in',
    repeats: /\b(?:which|what) country\b/i,
  },
  {
    id: 'q_sponsorship',
    text: 'Do you need a company to sponsor a visa or work permit for you there?',
    why: 'Application forms ask this, and Vesper never guesses it.',
    kind: 'yesno',
    options: ['Yes', 'No'],
    factKind: 'eligibility',
    label: 'Needs sponsorship to work',
    repeats: /\b(?:visa|sponsorship|work permit|(?:authorized|allowed|eligible) to work)\b/i,
  },
  {
    id: 'q_location',
    text: 'Where do you live, and which other places could you work in?',
    why: 'Vesper turns down jobs you could not get to.',
    factKind: 'preference',
    label: 'Location',
    repeats: /\b(?:where do you live|willing to (?:move|relocate))\b/i,
  },
  {
    id: 'q_remote',
    text: 'Do you want to work remotely or on site?',
    why: 'This decides which openings are worth your time.',
    kind: 'choice',
    options: ['Remote only', 'On site only', 'Either is fine'],
    factKind: 'preference',
    label: 'Remote or on site',
    repeats: /\b(?:remote or on.?site|want to work remotely|prefer remote)\b/i,
  },
  {
    id: 'q_dates',
    text: 'When can you start, and when do you have to stop?',
    why: 'Internships have fixed dates, and forms ask for yours.',
    factKind: 'preference',
    label: 'Dates available',
    repeats: /\b(?:when (?:can|could) you start|are you available)\b/i,
  },
  {
    id: 'q_hours',
    text: 'How many hours a week can you work?',
    why: 'Some internships are full time and some fit around school.',
    factKind: 'preference',
    label: 'Weekly hours',
    repeats: /\bhours (?:a|per|each) week (?:can|could) you\b/i,
  },
  {
    id: 'q_paid',
    text: 'Do you want paid internships only, or is unpaid fine?',
    why: 'Vesper turns down the ones that do not match.',
    kind: 'choice',
    options: ['Paid only', 'Unpaid is fine'],
    factKind: 'preference',
    label: 'Pay',
    repeats: /\bunpaid\b/i,
  },
  {
    id: 'q_fields',
    text: 'Which kinds of work do you want to do?',
    why: 'Vesper looks for these first. For example: web apps, machine learning, games.',
    factKind: 'preference',
    label: 'Fields wanted',
    repeats: /\b(?:fields?|roles?|kinds? of work) (?:do|would|are) you (?:want|like|interested)\b/i,
  },
  {
    id: 'q_fields_refused',
    text: 'Is there any kind of work or company you do not want?',
    why: 'Vesper will turn these down for you.',
    required: false,
    factKind: 'preference',
    label: 'Fields refused',
    repeats: /\byou (?:do not|don't|would not|wouldn't) want\b/i,
  },
  {
    id: 'q_links',
    text: 'Which links should companies see?',
    why: 'A GitHub profile, a portfolio or a demo lets them check your work.',
    required: false,
    factKind: 'link',
    label: 'Links to show',
    repeats: /\blinks? (?:should|to show|to your (?:github|portfolio))\b/i,
  },
  {
    id: 'q_proud',
    text: 'What are you proudest of building, and which parts did you do yourself?',
    why: 'This is often the strongest part of an application, and it has to be your own work.',
    factKind: 'story',
    label: 'Proudest of building',
    repeats: /\b(?:proud|proudest)\b/i,
  },
  {
    id: 'q_never_mention',
    text: 'Is there anything Vesper must never mention?',
    why: 'It will stay out of every email and form.',
    required: false,
    factKind: 'preference',
    label: 'Never mention',
    repeats: /\b(?:never|not) (?:to )?mention\b/i,
  },
];

const makeQuestion = ({ id, text, why, kind = 'text', options = [], required = true, from = 'core', jobId = null }) => ({
  id, text, why, kind, options: [...options], required, from, jobId,
});

/** The core question with this id, or null. */
export function coreQuestion(id) {
  const entry = CORE.find((item) => item.id === id);
  return entry ? makeQuestion(entry) : null;
}

export const isEmail = (text) => /^[^\s@]+@[^\s@]+$/.test(text);

/** A contact fact counts as a way to reply only when it holds an email address. */
export const isEmailContact = (fact) => fact.kind === 'contact' && fact.text.split(/\s/).some(isEmail);

/** An answer stops counting when the person takes back the fact made from it. */
function isAnswered(id, { facts, answers }) {
  const answer = answers.find((item) => item.questionId === id);
  if (!answer) return false;
  const fact = facts.find((item) => item.id === answer.factId);
  return !fact || fact.status === 'confirmed';
}

/** The core questions that still have no answer, in order. */
export function coreQuestions(profile) {
  const { facts = [], answers = [] } = profile ?? {};
  const hasEmail = facts.some((fact) => fact.status !== 'rejected' && isEmailContact(fact));
  return CORE
    .filter(({ id }) => !(id === 'q_contact' && hasEmail) && !isAnswered(id, { facts, answers }))
    .map(makeQuestion);
}

const plain = (text) => cleanText(text).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '');

const repeatsCore = (text) => CORE.some((entry) => entry.repeats.test(text) || plain(entry.text) === plain(text));

function toResumeQuestion(item) {
  const factId = cleanText(item?.factId);
  const text = cleanText(item?.text);
  const why = cleanText(item?.why) || 'Your resume leaves this open, and a company may ask.';
  const id = `q_resume_${digest({ factId, text })}`;
  return { ...makeQuestion({ id, text, why, required: false, from: 'resume' }), factId };
}

/**
 * Ask the model for a few follow-ups about the resume. Each names the fact it is about in factId.
 * Contact details and rejected facts are not sent to the model.
 */
export async function resumeQuestions({ facts, ask }) {
  const usable = facts.filter((fact) => fact.kind !== 'contact' && fact.status !== 'rejected');
  if (usable.length === 0) return [];
  const reply = await ask(await loadPrompt('resume-questions'), {
    facts: usable.map(({ id, kind, text, source }) => ({ id, kind, text, quote: source?.quote ?? '' })),
    alreadyAsked: CORE.map((entry) => entry.text),
    limit: MAX_RESUME_QUESTIONS,
  });
  if (!Array.isArray(reply?.questions)) throw new Error('The AI did not return a list of questions about the resume. Try again.');
  const known = new Set(usable.map((fact) => fact.id));
  const kept = new Map();
  for (const question of reply.questions.map(toResumeQuestion)) {
    const key = plain(question.text);
    if (key && known.has(question.factId) && !repeatsCore(question.text) && !kept.has(key)) kept.set(key, question);
  }
  return [...kept.values()].slice(0, MAX_RESUME_QUESTIONS);
}

const CHOICE_FIELDS = new Set(['select', 'select-one', 'radio', 'choice', 'combobox']);
const MULTI_FIELDS = new Set(['checkbox', 'select-multiple', 'multi']);
const YES_NO_FIELDS = new Set(['checkbox', 'yesno', 'boolean']);

function fieldKind(type, options) {
  if (options.length > 0 && CHOICE_FIELDS.has(type)) return 'choice';
  if (options.length > 0 && MULTI_FIELDS.has(type)) return 'multi';
  return YES_NO_FIELDS.has(type) ? 'yesno' : 'text';
}

const optionText = (option) => cleanText(typeof option === 'string' ? option : option?.label ?? option?.value);

/**
 * Make a question for a form field no confirmed fact answers.
 * field: { name or id, label, type, options, required }. An option is text or { label, value }.
 */
export function jobQuestion(field, job) {
  const name = cleanText(field.name ?? field.id);
  const text = cleanText(field.label) || name;
  if (!text) throw new Error('This form field has no label or name, so Vesper cannot ask about it.');
  const options = (field.options ?? []).map(optionText).filter(Boolean);
  const kind = fieldKind(field.type, options);
  return makeQuestion({
    id: `q_job_${digest({ jobId: job.id, name, text })}`,
    text,
    why: `${job.company} asks this on its form for ${job.title || 'this job'}, and none of your confirmed facts answers it.`,
    kind,
    options: kind === 'yesno' ? ['Yes', 'No'] : options,
    required: field.required !== false,
    from: 'job',
    jobId: job.id,
  });
}

// Topics a form may only answer from the person's explicit answer.
const ELIGIBILITY_TOPICS = [
  /\b(?:age|years old|date of birth|birthday)\b/i,
  /\b(?:visa|sponsorship|work permit|citizen|citizenship|nationality)\b/i,
  /\b(?:authorized|authorised|eligible|legally|right) to work\b/i,
  /\b(?:gender|sex|pronouns|race|ethnicity|disability|veteran|religion)\b/i,
  /\b(?:criminal|convicted|felony|background check)\b/i,
];

const isEligibility = (text) => ELIGIBILITY_TOPICS.some((topic) => topic.test(text));

/** What an answer turns into: the fact's kind, and the words that go before the answer so it makes sense alone. */
export function factFrame(questionId, questionText) {
  const core = CORE.find((entry) => entry.id === questionId);
  if (core) return { kind: core.factKind, prefix: `${core.label}: ` };
  const isFormQuestion = questionId.startsWith('q_job_');
  return {
    kind: isFormQuestion && isEligibility(questionText) ? 'eligibility' : 'story',
    prefix: `Asked: ${questionText} Answered: `,
  };
}
