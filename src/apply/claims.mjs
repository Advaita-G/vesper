/**
 * Plain code that compares a draft with what the person confirmed. No model is used here.
 * Every rule leans to the strict side: a false alarm costs one redraft, a missed lie costs trust.
 */
import { jobQuestion } from '../profile/questions.mjs';
import { cleanText } from '../profile/resume.mjs';

// ---------- Words ----------

const list = (value) => (Array.isArray(value) ? value : []);
const straightQuotes = (text) => text.replace(/[\u2018\u2019]/g, "'");
export const tidy = (value) => straightQuotes(cleanText(value));
export const wordsOf = (value) => straightQuotes(String(value ?? '')).match(/[\p{L}\p{N}']+/gu) ?? [];

/** True when one of the phrases is in the text as whole words, in any case. */
export function mentions(text, phrases) {
  const padded = ` ${wordsOf(text).join(' ').toLowerCase()} `;
  return phrases.some((phrase) => padded.includes(` ${phrase} `));
}

function trimEndOf(text, characters) {
  let end = text.length;
  while (end > 0 && characters.includes(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

const bare = (text) => trimEndOf(tidy(text), '.,;:!? ');

/** Sentences of a text. A line break always ends one, so a greeting stays apart from what follows. */
export const sentencesOf = (text) => String(text ?? '').split('\n')
  .flatMap((line) => line.split(/(?<=[.!?])\s/)).map(tidy).filter(Boolean);

// ---------- Facts and proof ----------

export const confirmedFacts = (facts) => list(facts).filter((fact) => fact?.status === 'confirmed');

/** A fix counts only when it says "fixed" and no check behind it failed. */
export const isFixed = (proof) => proof?.status === 'fixed' && list(proof.checks).every((check) => check.ok === true);

const factText = (fact) => `${fact.text} ${fact.source?.quote ?? ''}`;

const jobText = (job) => [job?.title, job?.company, job?.location, job?.description, job?.url, job?.applyUrl].filter(Boolean).join('\n');

// Positions in a diff header are not something the proof says.
const diffText = (diff) => String(diff ?? '').split('\n').filter((line) => !/^(?:@@|index )/.test(line)).join('\n');

function proofText(proof) {
  if (!isFixed(proof)) return '';
  const { commit, diff, repo, ...rest } = proof;
  return [JSON.stringify(rest), diffText(diff), repo, repo && `https://github.com/${repo}`].filter(Boolean).join('\n');
}

function citedFacts(draft, facts) {
  const ids = new Set([...draft.claims, ...draft.answers].flatMap((item) => item.factIds));
  return confirmedFacts(facts).filter((fact) => ids.has(fact.id));
}

// ---------- Links and addresses ----------

const LINK_ENDINGS = new Set(['com', 'org', 'net', 'io', 'dev', 'ai', 'app', 'co', 'edu', 'gov', 'me', 'sh', 'tech', 'xyz']);
const LINK_STARTS = ['mailto:', 'https://', 'http://', 'www.'];

function readLink(token) {
  const raw = trimEndOf(token, '.:!?/');
  let link = raw.toLowerCase();
  let isLink = false;
  for (const start of LINK_STARTS) {
    if (!link.startsWith(start)) continue;
    link = link.slice(start.length);
    isLink = true;
  }
  const host = link.split('/')[0];
  const isAddress = link.includes('@') && link.split('@').at(-1).includes('.');
  const isDomain = host.includes('.') && LINK_ENDINGS.has(host.split('.').at(-1));
  return isLink || isAddress || isDomain ? { raw, link } : null;
}

const linksIn = (text) => text.split(/[\s<>()[\]{}"'`,;]/).filter(Boolean).map(readLink).filter(Boolean);

/** The web and email addresses in a text, in one plain form. */
export const addressesIn = (text) => linksIn(String(text ?? '')).map(({ link }) => link);

function withoutLinks(text) {
  return linksIn(text).reduce((rest, { raw }) => rest.replaceAll(raw, ' '), text);
}

// ---------- Numbers and months ----------

const NUMBER_WORDS = new Map(Object.entries({
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000, million: 1_000_000,
}));
const SCALES = { k: 1000, m: 1_000_000 };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_WORDS = new Set([...MONTHS, ...MONTHS.map((month) => month.slice(0, 3)), 'sept']);
const ALSO_PLAIN_WORDS = new Set(['may', 'march', 'mar']);

function numberValue(digits, scale) {
  const value = Number(digits.replaceAll(',', ''));
  return Number.isNaN(value) ? digits : String(value * (SCALES[scale?.toLowerCase()] ?? 1));
}

/** Each number as { shown, value }, so "1,200", "1200" and "1.2k" are the same. */
function numbersIn(text) {
  const digits = [...text.matchAll(/(\d+(?:,\d{3}(?!\d))*(?:\.\d+)*)([km]\b)?/gi)]
    .map(([shown, number, scale]) => ({ shown, value: numberValue(number, scale) }));
  const words = wordsOf(text).filter((word) => NUMBER_WORDS.has(word.toLowerCase()))
    .map((word) => ({ shown: word, value: String(NUMBER_WORDS.get(word.toLowerCase())) }));
  return [...digits, ...words];
}

function isMonth(word, next) {
  const lower = word.toLowerCase();
  if (!MONTH_WORDS.has(lower)) return false;
  if (!ALSO_PLAIN_WORDS.has(lower)) return true;
  return word !== lower && !['i', 'we'].includes(next?.toLowerCase()); // "I may" and "May I" name no month
}

const monthsIn = (text) => wordsOf(text).filter((word, at, all) => isMonth(word, all[at + 1]))
  .map((word) => ({ shown: word, value: word.toLowerCase().slice(0, 3) }));

const isoMonths = (text) => [...text.matchAll(/\b\d{4}-(\d\d)\b/g)].map(([, month]) => MONTHS[Number(month) - 1]?.slice(0, 3));

/** Everything a draft may repeat: the cited facts, the proof and the job. */
function readSources(texts) {
  const text = straightQuotes(texts.join('\n'));
  const numbers = new Set(numbersIn(text).map(({ value }) => value));
  if (mentions(text, ['one'])) numbers.add('1');
  return {
    numbers,
    months: new Set([...monthsIn(text).map(({ value }) => value), ...isoMonths(text)]),
    links: addressesIn(text),
  };
}

const isKnownLink = (link, known) => known.some((source) => source === link || source.startsWith(`${link}/`));

function detailProblems(text, sources) {
  const problem = (shown, what) => ({ text: shown, why: `This ${what} is not in a cited fact, the proof or the job.` });
  const plain = withoutLinks(text);
  return [
    ...linksIn(text).filter(({ link }) => !isKnownLink(link, sources.links)).map(({ raw }) => problem(raw, 'address')),
    ...numbersIn(plain).filter(({ value }) => !sources.numbers.has(value)).map(({ shown }) => problem(shown, 'number')),
    ...monthsIn(plain).filter(({ value }) => !sources.months.has(value)).map(({ shown }) => problem(shown, 'month')),
  ];
}

function recipientProblems(to, job) {
  if (!to || addressesIn(jobText(job)).includes(to.toLowerCase())) return [];
  return [{ text: to, why: 'The company does not publish this address in the job post.' }];
}

// ---------- Claims ----------

const FIRST_PERSON = ['i', "i'm", "i've", "i'd", "i'll", 'my', 'mine', 'me', 'we', "we're", "we've", "we'd", "we'll", 'our', 'ours'];
const SHARED_FACT = ['we', 'our', 'helped', 'co', 'contributed', 'together'];
const SHARED_CLAIM = [...SHARED_FACT, 'team', 'teammate', 'teammates', 'partner', 'part'];

/** True when every fact behind an "I" claim tells of shared work and the claim hides that. */
function hidesTeam(text, facts) {
  if (facts.length === 0 || !mentions(text, ['i', 'my', "i've"]) || mentions(text, SHARED_CLAIM)) return false;
  return facts.every((fact) => mentions(factText(fact), SHARED_FACT) && !mentions(factText(fact), ['i']));
}

function supportProblem(item, confirmed) {
  const unknown = item.factIds.filter((id) => !confirmed.has(id));
  if (unknown.length > 0) return `It names a fact that is not confirmed: ${unknown.join(', ')}.`;
  return item.factIds.length === 0 && !item.proof ? 'It names no fact.' : null;
}

const isOnlyPersonal = (text) => mentions(text, FIRST_PERSON) && !mentions(text, ['bug', 'fix', 'fixed', 'test', 'patch', 'branch']);

function claimProblem(claim, { texts, confirmed, proof }) {
  const text = tidy(claim.text);
  if (!text) return 'A claim has no text.';
  if (!texts.some((part) => part.includes(text))) return 'These words are not in the email or the answers.';
  if (claim.proof && !isFixed(proof)) return 'It rests on a bug fix, but there is no finished fix.';
  if (claim.proof && claim.factIds.length === 0 && isOnlyPersonal(text)) return 'A bug fix cannot prove this about the person.';
  const support = supportProblem(claim, confirmed);
  if (support) return support;
  const facts = claim.factIds.map((id) => confirmed.get(id));
  return hidesTeam(text, facts) ? 'The fact tells of shared work, but this claims it for one person.' : null;
}

function claimProblems(draft, context) {
  const texts = [draft.email.subject, draft.email.body, ...draft.answers.map((answer) => answer.value)].map(tidy);
  return draft.claims.map((claim) => ({ text: claim.text, why: claimProblem(claim, { ...context, texts }) })).filter(({ why }) => why);
}

const answerProblems = (answers, confirmed) => answers
  .map((answer) => ({ text: answer.value, why: supportProblem(answer, confirmed) })).filter(({ why }) => why);

// ---------- Sentences about the person ----------

const JOINING_WORDS = new Set(['and', 'but', 'so', 'then', 'also', 'while']);
const GREETINGS = ['hi', 'hello', 'dear', 'thanks', 'thank you', 'best', 'regards', 'kind regards', 'best regards', 'sincerely'];
const REQUESTS = ['please', 'could', 'can', 'would', 'may', 'if', 'let me know',
  'i would like', 'i would love', 'i would be glad', 'i would be happy', 'i am applying', 'i am asking', 'i am writing', 'i am hoping'];
const ASKING_WORDS = new Set(['can', 'could', 'may', 'might', 'would', 'will', 'should', 'shall']);
const ASKING_ACTIONS = new Set(['applying', 'asking', 'writing', 'hoping']);
const OWN_THINGS = new Set(['application', 'resume', 'email', 'note', 'message', 'fix', 'test', 'patch', 'branch', 'code', 'work']);
const CLOSINGS = new Set(['best', 'thanks', 'thank you', 'regards', 'kind regards', 'best regards', 'sincerely', 'many thanks']);

/** True when claims account for every word of the sentence, apart from joining words. */
function isCovered(sentence, claimTexts) {
  const whole = bare(sentence);
  if (claimTexts.some((claim) => claim.includes(whole))) return true;
  const rest = claimTexts.reduce((text, claim) => text.split(claim).join(' '), whole);
  return wordsOf(rest).every((word) => JOINING_WORDS.has(word.toLowerCase()));
}

const openWords = (sentence) => wordsOf(sentence.toLowerCase()
  .replaceAll("'d", ' would').replaceAll("'ll", ' will').replaceAll("'m", ' am').replaceAll("'ve", ' have').replaceAll("'re", ' are'));

function statesSomething(word, at, words) {
  const next = words[at + 1];
  if (word === 'my') return !OWN_THINGS.has(next);
  if (word !== 'i' && word !== 'we') return false;
  if (next === 'am' && ASKING_ACTIONS.has(words[at + 2])) return false;
  return !ASKING_WORDS.has(next) && !ASKING_WORDS.has(words[at - 1]);
}

/** "Could we talk?" is a request. "Could we talk about how I ran a bank?" also states something. */
function isRequestOrGreeting(sentence) {
  const words = openWords(sentence);
  const text = `${words.join(' ')} `;
  const isPolite = sentence.endsWith('?') || [...GREETINGS, ...REQUESTS].some((start) => text.startsWith(`${start} `));
  return isPolite && !words.some(statesSomething);
}

function signatureLines(body) {
  const lines = String(body).split('\n').map(tidy).filter(Boolean);
  const at = lines.findLastIndex((line) => CLOSINGS.has(bare(line).toLowerCase()));
  return at < 0 ? [] : lines.slice(at + 1);
}

function uncoveredProblems(email, claimTexts) {
  const isOpen = (sentence) => !isCovered(sentence, claimTexts);
  const personal = [email.subject, email.body].flatMap(sentencesOf)
    .filter((sentence) => mentions(sentence, FIRST_PERSON) && !isRequestOrGreeting(sentence) && isOpen(sentence));
  const signature = signatureLines(email.body).filter((line) => !personal.includes(line) && isOpen(line));
  return [
    ...personal.map((text) => ({ text, why: 'This says something about the person that no claim covers in full.' })),
    ...signature.map((text) => ({ text, why: 'This signature line is not covered by a claim.' })),
  ];
}

// ---------- What the draft says about the fix ----------

const BUG_WORDS = ['bug', 'bugs', 'patch', 'fix for', 'a fix', 'the fix', 'failing test'];
const FIX_WORDS = [...BUG_WORDS, 'fix', 'fixed', 'pull request', 'pr', 'branch', 'change', 'it', 'issue'];
const DONE_WORDS = ['merged', 'reported', 'accepted', 'submitted', 'approved', 'released', 'shipped', 'landed', 'deployed',
  'opened a pull request', 'opened a pr', 'sent a pull request', 'filed an issue', 'opened an issue'];

const isDenied = (sentence) => mentions(sentence, ['not', 'never']) || sentence.includes("n't");
const claimsTooMuch = (sentence) => mentions(sentence, DONE_WORDS) && mentions(sentence, FIX_WORDS)
  && !sentence.endsWith('?') && !isDenied(sentence);

function fixProblems(draft, proof) {
  const own = draft.claims.filter((claim) => !claim.proof && claim.factIds.length > 0).map((claim) => bare(claim.text)).filter(Boolean);
  const sentences = [draft.email.subject, draft.email.body, ...draft.answers.map((answer) => answer.value)]
    .flatMap(sentencesOf).filter((sentence) => !isCovered(sentence, own)); // the person's own past fixes are theirs to tell
  if (isFixed(proof)) {
    return sentences.filter(claimsTooMuch)
      .map((text) => ({ text, why: 'The fix is only ready on a branch. It is not merged, reported or accepted.' }));
  }
  return sentences.filter((sentence) => mentions(sentence, BUG_WORDS))
    .map((text) => ({ text, why: 'There is no finished fix, so the draft must not mention a bug.' }));
}

// ---------- Form answers only the person can give ----------

const SENSITIVE_TOPICS = [
  ['age', 'how old', 'years old', 'at least 16', 'at least 18', 'over 18', 'over 16', '18 or older', '18 years'],
  ['birth', 'birthday', 'birthdate', 'dob'],
  ['work permit', 'work permission', 'work authorization', 'work authorisation', 'authorized', 'authorised', 'authorization',
    'eligible to work', 'legally', 'right to work', 'citizen', 'citizenship', 'nationality', 'permitted to work'],
  ['sponsor', 'sponsorship', 'visa'],
  ['gender', 'sex', 'pronouns', 'transgender', 'sexual orientation'],
  ['race', 'racial', 'ethnic', 'ethnicity', 'hispanic', 'latino'],
  ['disability', 'disabilities', 'disabled'],
  ['veteran', 'veterans', 'military'],
  ['criminal', 'convicted', 'conviction', 'convictions', 'felony', 'background check'],
  ['salary', 'compensation', 'current pay'],
  ['religion', 'religious'],
];

const fieldText = ({ field, label }) => `${String(field ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ')} . ${label ?? ''}`;

function saysTheSame(value, fact) {
  const said = fact.source.quote;
  return mentions(value, [wordsOf(said).join(' ').toLowerCase()]) || mentions(said, [wordsOf(value).join(' ').toLowerCase()]);
}

/** The cited answer must be the person's own, on the same topic, and say the same thing. */
function hasOwnAnswer(answer, topic, facts) {
  const isWithout = mentions(fieldText(answer), ['without']);
  return facts.some((fact) => answer.factIds.includes(fact.id)
    && fact.source?.type === 'answer'
    && mentions(fact.text, topic)
    && mentions(fact.text, ['without']) === isWithout // "without sponsorship" turns a yes into a no
    && saysTheSame(answer.value, fact));
}

function needsPerson(answer, facts) {
  if (!tidy(answer.value)) return true;
  const topics = SENSITIVE_TOPICS.filter((topic) => mentions(fieldText(answer), topic));
  return topics.some((topic) => !hasOwnAnswer(answer, topic, facts));
}

export const fieldName = (field) => cleanText(field?.name ?? field?.id);

function toQuestion(answer, job, fields) {
  const field = list(fields).find((item) => fieldName(item) === answer.field) ?? { name: answer.field, label: answer.label };
  return jobQuestion(field, { id: null, company: 'The company', ...job });
}

/**
 * Split the form answers into those that may be used and questions for the person.
 * An empty answer to an optional field is dropped without a question.
 */
export function sortAnswers({ draft, facts, job, fields }) {
  const confirmed = confirmedFacts(facts);
  const open = draft.answers.filter((answer) => needsPerson(answer, confirmed));
  const questions = open.map((answer) => ({ answer, question: toQuestion(answer, job, fields) }))
    .filter(({ answer, question }) => tidy(answer.value) || question.required).map(({ question }) => question);
  return { answers: draft.answers.filter((answer) => !open.includes(answer)), questions };
}

// ---------- The whole check ----------

/**
 * Compare a Draft with the facts, the proof and the job. Returns { problems, questions }.
 * problems is a list of { text, why }. The draft is not changed: sortAnswers gives the answers that may stay.
 */
export function checkClaims({ draft, facts, proof, job, fields }) {
  const { answers, questions } = sortAnswers({ draft, facts, job, fields });
  const confirmed = new Map(confirmedFacts(facts).map((fact) => [fact.id, fact]));
  const kept = { ...draft, answers };
  const sources = readSources([...citedFacts(kept, facts).map(factText), proofText(proof), jobText(job)]);
  const written = [draft.email.subject, draft.email.body, ...answers.map((answer) => answer.value)].map(straightQuotes);
  const claimTexts = draft.claims.map((claim) => bare(claim.text)).filter(Boolean).sort((a, b) => b.length - a.length);
  const problems = [
    ...claimProblems(draft, { confirmed, proof }),
    ...answerProblems(answers, confirmed),
    ...recipientProblems(draft.email.to, job),
    ...written.flatMap((text) => detailProblems(text, sources)),
    ...uncoveredProblems(draft.email, claimTexts),
    ...fixProblems(kept, proof),
  ];
  return { problems, questions };
}
