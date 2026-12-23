import { coreQuestion } from '../profile/questions.mjs';

/**
 * Fixed rules that run before any model. A job is turned down only when a clear
 * statement in the post meets a clear confirmed fact. Anything less is a question
 * or is left for the model.
 */

// ---------- The post ----------

const SOFT = /\b(?:prefer(?:red|ably|ence)?|nice[- ]to[- ]haves?|bonus|a plus|pluses|ideal(?:ly)?|optional|desired|desirable|not required|not necessary|encouraged|helpful)\b/i;
const SOFT_HEADING = /^(?:nice[- ]to[- ]haves?|bonus|preferred|pluses|extra credit|ideally|even better|great if)\b/i;
const HARD_HEADING = /^(?:(?:minimum|basic|required|key|core) |requirements?\b|qualifications?\b|responsibilities\b|eligibility\b|must[- ]haves?\b|what you|who you|about (?:us|you|the)\b|benefits\b|compensation\b)/i;
const HEADING_MAX = 60;

const COMPANY_TALK = /^(?:- )?(?:our|we|we've|we're|we\u2019ve|we\u2019re|founded|the team|the founders)\b/i;
const COMPANY_ASKS = /\b(?:looking for|seeking|require|hiring|accept|consider|need)\b/i;

const splitSentences = (line) => line.split(/(?<=[a-z\d)][.!?;])\s+(?=[A-Z])/);

function isSoftHeading(line) {
  if (line.length > HEADING_MAX || line.endsWith('.')) return false;
  return SOFT_HEADING.test(line) || (line.endsWith(':') && SOFT.test(line));
}

const isHardHeading = (line) => line.length <= HEADING_MAX && (line.endsWith(':') || HARD_HEADING.test(line));

/** Sentences that state something firm: no "preferred" lines and nothing under a "nice to have" heading. */
function firmSentences(description) {
  const firm = [];
  let isSoftSection = false;
  for (const raw of String(description ?? '').split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    if (isSoftHeading(line)) isSoftSection = true;
    else if (isHardHeading(line)) isSoftSection = false;
    if (!isSoftSection) firm.push(...splitSentences(line).map((part) => part.trim()).filter((part) => part && !SOFT.test(part)));
  }
  return firm;
}

/** A sentence about the company itself is not a demand on the applicant. */
const isAboutCompany = (sentence) => COMPANY_TALK.test(sentence) && !COMPANY_ASKS.test(sentence);

/** All text of a post that a quote may come from. */
export const postText = (job) => [job.title, job.location, job.description].filter(Boolean).join('\n');

// ---------- The person ----------

/** A saved answer. `asked` is the question's id, which says what a short answer such as "No" is about. */
const answerEntry = (answer) => ({
  factId: answer.factId ?? null, asked: answer.questionId ?? '', kind: '', label: '', text: String(answer.value ?? ''),
});

/** A fact. Facts made from answers start with a label, such as "Age range: 16 to 17". */
function factEntry({ id, kind, text }) {
  const [, label = '', value = text] = /^([^:]{1,40}): (.*)$/s.exec(text) ?? [];
  return { factId: id, asked: '', kind, label, text: value };
}

/** What the person confirmed: their answers first, then the other facts. An answer they took back is left out. */
function confirmedEntries(profile) {
  const all = profile?.facts ?? [];
  const facts = all.filter((fact) => fact.status === 'confirmed' && typeof fact.text === 'string');
  const confirmed = new Set(facts.map((fact) => fact.id));
  const saved = new Set(all.map((fact) => fact.id));
  const answers = (profile?.answers ?? []).filter(({ factId }) => !saved.has(factId) || confirmed.has(factId));
  const answered = new Set(answers.map((answer) => answer.factId));
  return [answers.map(answerEntry), facts.filter((fact) => !answered.has(fact.id)).map(factEntry)];
}

/** The value on which the first group that has any agrees, or null. */
function agreed(groups, parse) {
  for (const group of groups) {
    const found = group.map((entry) => ({ entry, value: parse(entry) })).filter(({ value }) => value !== null);
    if (found.length === 0) continue;
    if (new Set(found.map(({ value }) => JSON.stringify(value))).size > 1) return null;
    return { value: found[0].value, factIds: found.map(({ entry }) => entry.factId).filter(Boolean) };
  }
  return null;
}

function parseAge({ asked, kind, label, text }) {
  const isAge = asked === 'q_age' || /\bage\b/i.test(label) || (kind === 'eligibility' && /\bage\b|years old|or older|\bunder \d/i.test(text));
  if (!isAge) return null;
  const under = /\b(?:under|younger than) (\d\d)\b/i.exec(text);
  if (under) return { min: 0, max: Number(under[1]) - 1 };
  const range = /\b(\d\d) ?(?:to|-|\u2013) ?(\d\d)\b/i.exec(text);
  if (range) return { min: Number(range[1]), max: Number(range[2]) };
  const over = /\b(\d\d)(?:\+| (?:years )?(?:or|and) (?:older|over|above))/i.exec(text);
  if (over) return { min: Number(over[1]), max: 120 };
  const exact = /\b(\d\d)\b/.exec(text);
  return exact ? { min: Number(exact[1]), max: Number(exact[1]) } : null;
}

/** Answers to "Are you at least N years old?", by N. */
function parseMinimumAges(groups) {
  const answers = groups[0].filter(({ asked }) => /^q_min_age_\d\d$/.test(asked));
  return new Map(answers.map(({ asked, text, factId }) => [
    Number(asked.slice(-2)),
    { isMet: /^yes\b/i.test(text), factIds: [factId].filter(Boolean) },
  ]));
}

const SCHOOL_QUESTIONS = new Set(['q_grade', 'q_school_level', 'q_graduation_year']);
const isAboutSchool = ({ asked, kind }) => SCHOOL_QUESTIONS.has(asked) || kind === 'education';

const LEVELS = {
  'high school': /\bhigh[- ]?school|\b(?:9|10|11|12)th[- ](?:grade|grader|standard)\b|^(?:9|10|11|12)th$|\bgrade (?:9|10|11|12)\b|\bsecondary school/i,
  undergraduate: /\b(?:university|college|undergrad(?:uate)?|bachelor|b\.?tech|b\.?sc?|b\.?a)\b/i,
  graduate: /\b(?:master|ph\.?d|doctora(?:l|te)|(?:graduate|grad) (?:student|school))/i,
  'not in school': /\bnot in school\b/i,
};

function parseLevel(thisYear) {
  return (entry) => {
    const { text } = entry;
    if (!isAboutSchool(entry) || /\b(?:graduated|diploma|completed)\b/i.test(text)) return null;
    const years = (text.match(/\b20\d\d\b/g) ?? []).map(Number);
    if (years.length > 0 && Math.max(...years) < thisYear) return null; // finished some time ago
    const levels = Object.keys(LEVELS).filter((level) => LEVELS[level].test(text));
    return levels.length === 1 ? levels[0] : null;
  };
}

function parseGraduation(thisYear) {
  return (entry) => {
    if (!isAboutSchool(entry) || /\bgraduated\b/i.test(entry.text)) return null;
    const isBareYear = SCHOOL_QUESTIONS.has(entry.asked) || /graduat/i.test(entry.label);
    const stated = /\b(?:class of|graduat\w{0,6}|expected)[^.\d]{0,30}(20\d\d)\b/i.exec(entry.text)
      ?? /\b(20\d\d)[^.\d]{0,12}\bgraduat/i.exec(entry.text)
      ?? (isBareYear ? /^(?:[a-z]{1,12} )?(20\d\d)$/i.exec(entry.text.trim()) : null);
    const year = stated ? Number(stated[1]) : 0;
    return year >= thisYear ? year : null;
  };
}

function parseExperience({ asked, text }) {
  if (/\bno (?:professional|work|industry) experience\b/i.test(text)) return 0;
  const total = /\b(\d{1,2})\+? years? of (?:professional|work|industry) experience\b/i.exec(text);
  if (total) return Number(total[1]);
  if (asked !== 'q_experience_years') return null;
  if (/^(?:none|no|zero)\b/i.test(text)) return 0;
  const answer = /\b(\d{1,2})\b/.exec(text);
  return answer ? Number(answer[1]) : null;
}

function parseSponsorship({ asked, kind, label, text }) {
  const isAsked = asked === 'q_sponsorship' || /\bneeds? sponsorship\b/i.test(label);
  if (!isAsked && !(kind === 'eligibility' && /\bsponsor/i.test(text))) return null;
  if (/\b(?:no|not|don't|don\u2019t|doesn't|doesn\u2019t|without|never)\b/i.test(text)) return false;
  return /\b(?:yes|needs?|requires?)\b/i.test(text) ? true : null;
}

function parseRemoteOnly({ asked, kind, text }) {
  if (asked !== 'q_remote' && kind !== 'preference') return null;
  if (/\bnot (?:just |only )?remote|\bremote or\b|\bor remote\b|\bhybrid\b|\beither\b|\bon[- ]?site (?:only|is (?:fine|ok))/i.test(text)) return false;
  return /\bremote[- ]only\b|\bonly remote\b|\b(?:no|not|never) (?:work )?on[- ]?site\b/i.test(text) ? true : null;
}

function parsePaidOnly({ asked, kind, text }) {
  if (asked !== 'q_paid' && kind !== 'preference') return null;
  if (/\bpaid[- ]only\b|\bonly paid\b|\bmust be paid\b|\b(?:no|not|never) unpaid\b|\bunpaid is not\b/i.test(text)) return true;
  return /\bunpaid\b/i.test(text) ? false : null;
}

const REFUSAL = /^(?:i )?(?:no|not|never|avoid|refuse|won't work|will not work|do not want|don't want|don\u2019t want)\b ?/i;
const FILLER = /^(?:in|at|for|any|anything|to|do|work|related) /i;
const COMPANY_WORDS = / (?:companies|company|work|jobs?|roles?|industry|startups?)$/i;

function cleanTerm(piece) {
  let term = piece.replace(REFUSAL, '').replace(/\.$/, '');
  while (FILLER.test(term)) term = term.replace(FILLER, '');
  return term.replace(COMPANY_WORDS, '').trim().toLowerCase();
}

/** Every item of a "refused" list counts. Elsewhere only the items that say "no" or "not" do. */
function refusedTerms({ asked, kind, label, text }) {
  const isList = asked === 'q_fields_refused' || /\brefused\b/i.test(label);
  const mayRefuse = asked === 'q_location' || (kind === 'preference' && !/\bmention\b/i.test(label));
  if (!isList && !mayRefuse) return [];
  return text.split(/[,;\n]|\b(?:or|and)\b/i)
    .map((piece) => piece.trim())
    .filter((piece) => isList || REFUSAL.test(piece))
    .map(cleanTerm)
    .filter((term) => term.length >= 2 && !/^(?:none|nothing|no|n\/a)\b/i.test(term));
}

const refusals = (groups) => groups.flat()
  .flatMap((entry) => refusedTerms(entry).map((term) => ({ term, factIds: [entry.factId].filter(Boolean) })));

function readPerson(profile, thisYear) {
  const groups = confirmedEntries(profile);
  return {
    age: agreed(groups, parseAge),
    minimumAges: parseMinimumAges(groups),
    level: agreed(groups, parseLevel(thisYear)),
    graduation: agreed(groups, parseGraduation(thisYear)),
    experience: agreed(groups, parseExperience),
    sponsorship: agreed(groups, parseSponsorship),
    remoteOnly: agreed(groups, parseRemoteOnly),
    paidOnly: agreed(groups, parsePaidOnly),
    refusals: refusals(groups),
  };
}

// ---------- Questions ----------

/** Questions the core list does not ask clearly enough. The others are core questions, so one answer serves every job. */
const OWN_QUESTIONS = {
  q_school_level: { text: 'What school level are you in now?', kind: 'choice', options: ['High school', 'Undergraduate college student', 'Graduate student', 'Not in school'] },
  q_graduation_year: { text: 'What year do you expect to graduate?', kind: 'text', options: [] },
  q_experience_years: { text: 'How many years of work experience do you have?', kind: 'text', options: [] },
};

function questionBase(id) {
  if (id.startsWith('q_min_age_')) return { text: `Are you at least ${id.slice(-2)} years old?`, kind: 'yesno', options: ['Yes', 'No'] };
  return OWN_QUESTIONS[id] ?? coreQuestion(id);
}

function toQuestion({ ask: id, quote }, job) {
  const { text, kind, options } = questionBase(id);
  return { id, text, why: `The post says: "${quote}"`, kind, options: [...options], required: true, from: 'job', jobId: job.id };
}

const turnDown = (text, quote, factIds) => ({ reason: { text, quote, factIds } });
const askFor = (id, quote) => ({ ask: id, quote });

// ---------- Rules: each reads one firm sentence and returns {reason}, {ask} or null ----------

const AGE_DEMAND = /\b(?:must|minimum|at least|applicants?|candidates?|you|interns?|eligible)\b/i;
const AGE_EXCEPTION = /\b(?:users|customers|players|permit|parental|guardian|unless)\b/i;
const AGE_PATTERNS = [
  /\b(1[4-9]|2[01])\+?(?: years?)?(?: of age| old)?,? (?:or|and) (?:older|over|above)\b/i,
  /\b(1[4-9]|2[01])\+? years? (?:of age|old)\b/i,
  /\bminimum age(?: requirement)?(?: is| of|:)? (1[4-9]|2[01])\b/i,
  /\bmust be (?:at least |over )?(1[4-9]|2[01])\b(?! (?:hours|days|weeks|months|minutes|credits|people))/i,
];

function ageRule(sentence, person) {
  if (!AGE_DEMAND.test(sentence) || AGE_EXCEPTION.test(sentence)) return null;
  const match = AGE_PATTERNS.map((pattern) => pattern.exec(sentence)).find(Boolean);
  if (!match) return null;
  const minimum = Number(match[1]);
  const tooYoung = (factIds) => turnDown(`You must be at least ${minimum}.`, sentence, factIds);
  const answer = person.minimumAges.get(minimum);
  if (answer) return answer.isMet ? null : tooYoung(answer.factIds);
  if (!person.age) return askFor('q_age', sentence);
  const { min, max } = person.age.value;
  if (min >= minimum) return null;
  return max < minimum ? tooYoung(person.age.factIds) : askFor(`q_min_age_${minimum}`, sentence);
}

const DEGREE = /\b(?:bachelor|undergraduate|college|university|master['\u2019]?s|ph\.?d|doctora(?:l|te)|(?:associate|graduate|technical|bs|ba|ms) degree|degree|bs\/ms|b\.s\.)/i;
const ENROLLED = /\b(?:pursuing|enrolled|enrollment|enrolment|working towards?|studying (?:for|towards?))\b|\b(?:current|currently an?|rising|full-time|must be an?|open to|only) [^.]{0,40}\bstudents?\b/i;
const HAS_DEGREE = /\b(?:have|hold|holds|completed|requires?|minimum) [^.,]{0,25}\b(?:bachelor|master|ph\.?d|degree)|\b(?:bachelor|master|ph\.?d|degree)[^.]{0,60}\b(?:is )?required\b/i;
const GRADUATE_ONLY = /\b(?:master['\u2019]?s|ph\.?d|doctora(?:l|te)|graduate (?:student|degree|program))/i;
const BELOW_GRADUATE = /\b(?:bachelor|undergrad|college|university|b\.?s\b|b\.?a\b)/i;
const OPEN_DEGREE = /\bhigh[- ]?school|\bno degree|\ball levels\b|\bboot ?camp|\bself[- ]taught/i;
// A related field changes the major. Equivalent experience can replace the degree.
const DEGREE_ALTERNATIVE = /\bor (?:have )?(?:equivalent|similar|related|relevant)\b(?! (?:field|discipline|major|degree|program|subject|area)s?\b)/i;

const asksForDegree = (sentence) => !isAboutCompany(sentence) && !OPEN_DEGREE.test(sentence) && !DEGREE_ALTERNATIVE.test(sentence)
  && DEGREE.test(sentence) && (ENROLLED.test(sentence) || HAS_DEGREE.test(sentence));

/** Why someone at this school level cannot meet the sentence, or null when they may. */
function degreeGap(level, sentence) {
  if (level === 'high school') return 'The post needs a college student or a degree, and you are in high school.';
  if (level === 'not in school' && ENROLLED.test(sentence)) return 'The post needs a current student, and you are not in school.';
  const isGraduateOnly = GRADUATE_ONLY.test(sentence) && !BELOW_GRADUATE.test(sentence);
  return level === 'undergraduate' && isGraduateOnly ? 'The post needs a graduate student or degree, and you are an undergraduate.' : null;
}

function degreeRule(sentence, person) {
  if (!asksForDegree(sentence)) return null;
  if (!person.level) return askFor('q_school_level', sentence);
  const gap = degreeGap(person.level.value, sentence);
  return gap ? turnDown(gap, sentence, person.level.factIds) : null;
}

/** The graduation years a sentence accepts, as {min, max}, or null when it does not say. */
function graduationWindow(sentence) {
  const start = sentence.search(/\bgraduat(?:e|es|ing|ion)\b|\bclass of\b/i);
  if (start < 0) return null;
  const [scope] = sentence.slice(start, start + 90).split(/\b(?:intern|start|role|position)/i);
  const years = (scope.match(/\b20\d\d\b/g) ?? []).map(Number);
  if (years.length === 0) return null;
  const min = Math.min(...years);
  const max = Math.max(...years);
  if (years.length > 1) return { min, max };
  if (/\b(?:or later|after|earlier than|onwards?|beyond)\b/i.test(scope)) return { min, max: Infinity };
  if (/\b(?:later than|by|before|or earlier|or sooner)\b/i.test(scope)) return { min: 0, max };
  return { min, max };
}

function graduationRule(sentence, person) {
  const window = isAboutCompany(sentence) ? null : graduationWindow(sentence);
  if (!window) return null;
  if (!person.graduation) return askFor('q_graduation_year', sentence);
  const { value: year, factIds } = person.graduation;
  if (year >= window.min && year <= window.max) return null;
  return turnDown(`You graduate in ${year}, outside the years the post accepts.`, sentence, factIds);
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const YEARS = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten) ?(?:\+|(?:-|\u2013|to) ?\d{1,2}\+?)? ?(?:or more )?years?\b(?! (?:old|of age))/i;
const EXPERIENCE_DEMAND = /\+|\b(?:minimum|at least|must|requires?|required|need|have|you|or more)\b/i;
const OTHER_EXPERIENCE = /\b(?:up to|less than|no more than|or equivalent|team|mentors?|engineers|colleagues|leaders|people|who have)\b/i;

/** How many years of experience a sentence demands, or 0. */
function demandedYears(sentence) {
  if (isAboutCompany(sentence) || !/\bexperience\b/i.test(sentence) || OTHER_EXPERIENCE.test(sentence)) return 0;
  const match = YEARS.exec(sentence);
  if (!match) return 0;
  const isDemand = match.index === 0 || /^[-*\u2022]/.test(sentence) || EXPERIENCE_DEMAND.test(sentence);
  const word = match[1].toLowerCase();
  const years = NUMBER_WORDS.includes(word) ? NUMBER_WORDS.indexOf(word) : Number(word);
  return isDemand ? years : 0;
}

function experienceRule(sentence, person) {
  const years = demandedYears(sentence);
  if (years === 0) return null;
  if (!person.experience) return askFor('q_experience_years', sentence);
  const { value, factIds } = person.experience;
  return value < years ? turnDown(`Years of experience: the post asks for ${years} and you have ${value}.`, sentence, factIds) : null;
}

const NO_SPONSOR = /\b(?:not|cannot|can't|can\u2019t|unable|won't|won\u2019t|no|without)\b.{0,80}\bsponsor/i;
const CITIZENS_ONLY = /\bcitizens? only\b|\bcitizenship (?:is )?required\b|\bmust be an? (?:u\.?s\.?|united states) citizen\b(?!.{0,40}\bor\b)/i;

function sponsorshipRule(sentence, person) {
  if (/\b(?:if|whether|regard|regardless|discriminate)\b/i.test(sentence)) return null;
  const isRefused = NO_SPONSOR.test(sentence) && /\b(?:visas?|sponsorship|authoriz\w*|authoris\w*|immigration)\b/i.test(sentence);
  if (!isRefused && !CITIZENS_ONLY.test(sentence)) return null;
  if (!person.sponsorship) return askFor('q_sponsorship', sentence);
  const { value: isNeeded, factIds } = person.sponsorship;
  return isNeeded ? turnDown('You need visa sponsorship and the post does not offer it.', sentence, factIds) : null;
}

const ON_SITE = /\bon[- ]?site\b|\bin[- ]person\b|\bin[- ]office\b|\b(?:in|from) (?:the|our) (?:[a-z]+ ){0,3}office\b/i;
const NOT_THE_JOB = /\b(?:remote|remotely|interviews?|lunch(?:es)?|gym|meals?|snacks|parking|events?|perks?|not|no|can|may)\b/i;

function onSiteRule(sentence, person, job) {
  if (job.remote || !ON_SITE.test(sentence) || NOT_THE_JOB.test(sentence)) return null;
  if (!person.remoteOnly) return askFor('q_remote', sentence);
  const { value: isRemoteOnly, factIds } = person.remoteOnly;
  return isRemoteOnly ? turnDown('The work is on site and you want remote only.', sentence, factIds) : null;
}

const UNPAID = /\bunpaid\b(?! (?:leave|time|break|lunch|holiday|pto))|\bno (?:monetary |financial )?compensation\b|\bvolunteer (?:position|role|internship)\b/i;
const NOT_UNPAID = /\b(?:not|never|isn't|isn\u2019t|don't|don\u2019t|no) (?:an? |offer |do )?unpaid\b/i;

function unpaidRule(sentence, person) {
  if (!UNPAID.test(sentence) || NOT_UNPAID.test(sentence)) return null;
  if (!person.paidOnly) return askFor('q_paid', sentence);
  const { value: isPaidOnly, factIds } = person.paidOnly;
  return isPaidOnly ? turnDown('The work is unpaid and you want paid work.', sentence, factIds) : null;
}

const SENTENCE_RULES = [ageRule, degreeRule, graduationRule, experienceRule, sponsorshipRule, onSiteRule, unpaidRule];

// ---------- Rules about the person's refusals ----------

const wordsOf = (value) => ` ${String(value ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `;

/** True when text holds the words as whole words, in any case. */
const hasWords = (text, words) => wordsOf(words).trim() !== '' && wordsOf(text).includes(wordsOf(words));

/** A refused field counts when the title names it or the post says "We are a <field> company". */
function refusedField(sentences, person, job) {
  const talk = sentences.filter((sentence) => isAboutCompany(sentence) && !/\bnot\b/i.test(sentence));
  for (const { term, factIds } of person.refusals) {
    const quote = hasWords(job.title, term) ? job.title : talk.find((sentence) => hasWords(sentence, `${term} company`));
    if (quote) return turnDown(`You ruled out ${term}.`, quote, factIds);
  }
  return null;
}

/** Turn down a place only when every place the job offers is one the person refused. */
function refusedPlace(person, job) {
  const places = String(job.location ?? '').split(';').map((place) => place.trim()).filter(Boolean);
  if (job.remote || places.length === 0) return null;
  const matches = places.map((place) => person.refusals.find(({ term }) => hasWords(place, term)));
  if (!matches.every(Boolean)) return null;
  return turnDown(`You ruled out working in ${places[0]}.`, places[0], matches[0].factIds);
}

// ---------- All rules ----------

/** The first turn-down a rule finds in the post, else its first question. */
function applyRule(rule, sentences, person, job) {
  const found = sentences.map((sentence) => rule(sentence, person, job)).filter(Boolean);
  return found.find((result) => result.reason) ?? found[0] ?? null;
}

const yearOf = (job) => new Date(job.seenAt).getUTCFullYear() || new Date().getUTCFullYear();

/** Returns { verdict: "pass"|"turned_down"|"unknown", reasons, unknowns }. */
export function hardRules(job, profile) {
  const person = readPerson(profile, yearOf(job));
  const sentences = firmSentences(job.description);
  const results = [
    ...SENTENCE_RULES.map((rule) => applyRule(rule, sentences, person, job)),
    refusedPlace(person, job),
    refusedField(sentences, person, job),
  ].filter(Boolean);
  const reasons = results.filter((result) => result.reason).map((result) => result.reason);
  if (reasons.length > 0) return { verdict: 'turned_down', reasons, unknowns: [] };
  const unknowns = results.map((result) => toQuestion(result, job));
  return { verdict: unknowns.length > 0 ? 'unknown' : 'pass', reasons: [], unknowns };
}
