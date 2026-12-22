// Made-up people and companies for the tests of src/apply/.

const fact = (id, kind, text, type = 'resume', quote = text) => ({ id, kind, text, source: { type, quote }, status: 'confirmed' });

export const makeFacts = () => [
  fact('f_name', 'contact', 'Ada Moss'),
  fact('f_mail', 'contact', 'Email: ada@moss.dev', 'answer', 'ada@moss.dev'),
  fact('f_school', 'education', 'Second-year computer science student at Hill College, graduating in June 2028'),
  fact('f_parser', 'project', 'Built a log parser in JavaScript that reads 1,200 files a minute'),
  fact('f_team', 'project', 'We built a chat app used by 40 students'),
  fact('f_sponsor', 'eligibility', 'Needs sponsorship to work: No', 'answer', 'No'),
  fact('f_age', 'eligibility', 'Age range: 18 or older', 'answer', '18 or older'),
  { ...fact('f_guess', 'project', 'Worked at Google'), status: 'proposed' },
];

export const makeJob = (patch = {}) => ({
  id: 'ashby:exa:1',
  company: 'Lumen',
  title: 'Software Engineering Intern',
  location: 'Remote',
  url: 'https://jobs.example.com/lumen/1',
  applyUrl: 'https://jobs.example.com/lumen/1/apply',
  description: 'You will work on our JavaScript ingestion pipeline. You must be a student. Write to jobs@lumen.dev.',
  seenAt: '2026-12-22T01:00:00.000Z',
  ...patch,
});

export const noProof = () => ({ status: 'none', reason: 'No bug qualified', checks: [] });

export const fixedProof = () => ({
  status: 'fixed',
  repo: 'lumen/pipe',
  commit: 'abc7777',
  branch: 'fix-empty-line',
  title: 'Empty lines end the import',
  promise: { file: 'README.md', line: 12, quote: 'Empty lines are skipped.' },
  impact: 'An import stops at the first empty line and the other rows are lost.',
  diff: '@@ -90,6 +90,9 @@\n+  if (line === "") continue;',
  checks: [{ name: 'full_suite', ok: true, detail: '312 tests pass' }],
});

const PARSER = 'Last year I built a log parser in JavaScript that reads 1,200 files a minute.';
const SCHOOL = 'I am a second-year computer science student at Hill College, graduating in June 2028.';
const BUG = 'An import with lumen/pipe stops at the first empty line, and every row after it is lost without an error.';
const FIX = 'I have a fix with a test ready on a branch.';
const ASK = 'Could we talk for a short while about the internship, and about which part of the pipeline a new intern would work on first?';
const COMPANY = 'Your post says that the intern will work on the JavaScript ingestion pipeline, which is close to the kind of program described below.';
const DETAIL = 'The parser is the closest match to this role, because both jobs come down to reading a lot of text and losing none of it.';
const CLOSE = 'If a call is hard to arrange, a reply by email works just as well, and any question about the code is welcome.';

const parserClaim = { text: PARSER, factIds: ['f_parser'], proof: false };
const body = (...paragraphs) => ['Hi Lumen team,', ...paragraphs, 'Best,\nAda Moss\nada@moss.dev'].join('\n\n');
const base = () => [
  { ...parserClaim },
  { text: SCHOOL, factIds: ['f_school'], proof: false },
  { text: 'Ada Moss', factIds: ['f_name'], proof: false },
  { text: 'ada@moss.dev', factIds: ['f_mail'], proof: false },
];

export const text = { PARSER, SCHOOL, BUG, FIX, ASK };

/** A draft without a fix that passes every rule. */
export const plainDraft = () => ({
  email: { to: 'jobs@lumen.dev', subject: 'Software Engineering Intern: log parser work', body: body(COMPANY, `${PARSER} ${DETAIL}`, `${ASK} ${CLOSE}`, SCHOOL) },
  answers: [],
  claims: base(),
});

/** A draft that opens with a fix and passes every rule. */
export const fixDraft = () => ({
  email: { to: null, subject: 'Software Engineering Intern: a fix for lost rows', body: body(`${BUG} ${FIX}`, `${PARSER} ${DETAIL}`, ASK, SCHOOL) },
  answers: [],
  claims: [{ text: BUG, factIds: [], proof: true }, { text: FIX, factIds: [], proof: true }, ...base()],
});

/** Replace a sentence in the body and in the claim that quotes it. */
export function swap(draft, from, to, patch = {}) {
  return {
    ...draft,
    email: { ...draft.email, body: draft.email.body.replace(from, to) },
    claims: draft.claims.map((claim) => (claim.text === from ? { ...claim, text: to, ...patch } : claim)),
  };
}

/** Add a sentence to the body without a claim. */
export const add = (draft, sentence) => ({ ...draft, email: { ...draft.email, body: draft.email.body.replace('\n\nBest,', ` ${sentence}\n\nBest,`) } });

/** A fake model that gives the replies in order and remembers what it was sent. */
export function fakeAsk(...replies) {
  const calls = [];
  const ask = async (prompt, input) => {
    calls.push({ prompt, input });
    const reply = replies[Math.min(calls.length, replies.length) - 1];
    if (reply instanceof Error) throw reply;
    return structuredClone(reply);
  };
  return { ask, calls };
}
