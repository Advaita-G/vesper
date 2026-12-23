import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RunStore } from '../../src/night/store.mjs';
import { ProfileStore } from '../../src/profile/profile.mjs';
import { startServer } from '../../src/web/server.mjs';

export const NOW = new Date('2026-12-22T20:00:00.000Z');
export const temp = () => mkdtempSync(path.join(tmpdir(), 'vesper-web-'));

export const RESUME = 'Ada Example, ada@example.com. Built a tide simulation in Rust.';
export const RESUME_FACTS = [
  { kind: 'contact', text: 'ada@example.com', quote: 'ada@example.com' },
  { kind: 'project', text: 'Built a tide simulation in Rust', quote: 'Built a tide simulation in Rust' },
  { kind: 'skill', text: 'Knows Haskell', quote: 'Haskell' },
];
export const ANSWERS = {
  q_grade: 'Grade 12', q_age: '16 to 17', q_country: 'India', q_sponsorship: false, q_location: 'Pune', q_remote: 'Either is fine',
  q_dates: 'June to August 2027', q_hours: '20', q_paid: 'Paid only', q_fields: 'Web apps', q_proud: 'A tide simulation.',
};

/** The two model calls of a resume upload. */
export const fakeAsk = () => async (_prompt, input) => {
  if (input.resume) return { facts: RESUME_FACTS };
  const { id } = input.facts.find((fact) => fact.kind === 'project');
  return { questions: [{ factId: id, text: 'Which part of the solver did you write?', why: 'It is unclear.' }] };
};

/** A server with every outside effect replaced, and a small client that behaves like Vesper's page. */
export async function start(options = {}) {
  const home = options.home ?? path.join(temp(), 'home');
  const publicDir = path.join(temp(), 'public');
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(path.join(publicDir, 'index.html'), '<h1>Vesper</h1>');
  writeFileSync(path.join(path.dirname(publicDir), 'secret.txt'), 'secret');
  const alive = new Set();
  const errors = [];
  const server = await startServer({
    port: 0,
    home,
    publicDir,
    now: () => NOW,
    makeAsk: fakeAsk,
    readResumePdf: async () => ({ text: RESUME, pages: 1 }),
    launch: () => { alive.add(4242); return 4242; },
    isShift: (pid) => alive.has(pid),
    stopProcess: (pid) => alive.delete(pid),
    baseConfigFile: path.join(home, 'none.json'),
    log: (error) => errors.push(error),
    live: { pollMs: 10 },
    ...options,
  });
  const page = await send(server.port, 'GET', '/');
  const cookie = page.headers['set-cookie'][0].split(';')[0];
  const call = (method, address, body, headers = {}) => send(server.port, method, address, body, {
    cookie, origin: `http://127.0.0.1:${server.port}`, 'content-type': 'application/json', ...headers,
  });
  return { ...server, home, publicDir, alive, errors, cookie, call, setCookie: page.headers['set-cookie'][0] };
}

/** One raw request. The address is sent as written, so a path escape reaches the server. */
export function send(port, method, address, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path: address, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: asJson(res, text) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : body && JSON.stringify(body));
  });
}

const asJson = (res, text) => (res.headers['content-type']?.startsWith('application/json') ? JSON.parse(text) : null);

/** A profile that may start a night. Returns the id of the project fact. */
export function readyProfile(home) {
  const profile = new ProfileStore({ home });
  profile.answer('q_contact', 'ada@example.com');
  for (const [id, value] of Object.entries(ANSWERS)) profile.answer(id, value);
  profile.addFacts([{ id: 'f_tide', kind: 'project', text: 'Built a tide simulation in Rust', source: { type: 'resume', quote: 'Built a tide simulation in Rust' } }]);
  profile.setFact('f_tide', { status: 'confirmed' });
  return 'f_tide';
}

export const job = (company, extra = {}) => ({
  id: `ashby:${company.toLowerCase()}:1`, company, slug: company.toLowerCase(), board: 'ashby', title: 'Software Intern', location: 'Remote', remote: true,
  url: `https://jobs.example.com/${company}`, applyUrl: '', description: `${company} builds browsers. You need three years of experience.`, seenAt: NOW.toISOString(), ...extra,
});

export const finalist = (company, extra = {}) => ({
  job: job(company),
  status: 'ready',
  reason: null,
  decision: { fit: 'finalist', score: 80, unknowns: [], reasons: [{ text: 'It is about browsers', quote: `${company} builds browsers.`, factIds: ['f_tide'] }] },
  proof: { status: 'none', reason: 'no public code', checks: [] },
  draft: {
    email: { to: null, subject: 'Software Intern', body: 'Hi,\nI built a tide simulation in Rust.\nCould we talk?' },
    answers: [{ field: 'built', label: 'What did you build?', value: 'A tide simulation in Rust', factIds: ['f_tide'] }],
    claims: [{ text: 'I built a tide simulation in Rust.', factIds: ['f_tide'], proof: false }],
  },
  check: { ok: true, problems: [], questions: [] },
  form: { filled: [{ field: 'built', label: 'What did you build?', value: 'A tide simulation in Rust' }], questions: [] },
  ...extra,
});

export const turnedDown = (company, quote = 'You need three years of experience.') => ({
  job: job(company), status: 'turned_down', reason: null,
  decision: { fit: 'turned_down', score: 0, unknowns: [], reasons: [{ text: 'An intern with three years of experience', quote, factIds: [] }] },
});

/** Save a run as the night shift leaves it. */
export function saveRun(home, id, cases, state = {}) {
  const store = new RunStore(path.join(home, 'runs', id));
  store.saveState({ runId: id, status: 'finished', startedAt: '2026-12-22T12:00:00.000Z', endedAt: '2026-12-22T19:00:00.000Z', endReason: 'nothing left', ...state });
  for (const item of cases) store.saveCase(item.job.id, item);
  return store;
}
