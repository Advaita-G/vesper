import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { submitForm } from '../../src/forms/submit.mjs';
import { finalist, readyProfile, saveRun, start, temp } from './helpers.mjs';

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function open(t, options, change = {}) {
  const home = temp();
  readyProfile(home);
  const site = await start({ home, undoMs: 40, ...options });
  t.after(async () => { await site.close(); rmSync(home, { recursive: true, force: true }); });
  const base = finalist('Acme');
  saveRun(home, 'night', [{ ...base, ...change, job: { ...base.job, description: `${base.job.description ?? ''} Questions? Write to jobs@example.com.`, applyUrl: 'https://example.com/apply' } }]);
  const read = async () => (await site.call('GET', '/api/runs/night/report')).json.finalists[0];
  const first = await read();
  const act = (name, body = {}) => site.call('POST', `/api/cases/${encodeURIComponent(first.id)}/${name}`, { runId: 'night', version: first.version, acceptProblems: true, ...body });
  const until = async (state) => {
    for (let i = 0; i < 100; i += 1) {
      const item = await read();
      if (item.delivery?.state === state) return item;
      await wait(20);
    }
    return assert.fail(`never became ${state}: ${JSON.stringify((await read()).delivery)}`);
  };
  return { site, act, read, until };
}

const withForm = (to) => {
  const base = finalist('Acme');
  return { draft: { ...base.draft, email: { ...base.draft.email, to } }, form: { filled: [{ field: 'name', label: 'Name', type: 'text', value: 'Ada' }] } };
};

test('Apply waits, submits the form once and says so', async (t) => {
  let sent = 0;
  const { act, until, read } = await open(t, { submitForm: async () => { sent += 1; return { state: 'sent', reason: null }; } }, withForm(null));
  const [a, b] = await Promise.all([act('apply'), act('apply')]);
  assert.ok([a, b].some((reply) => reply.json.case?.delivery.state === 'waiting'), JSON.stringify([a.json, b.json]));
  await until('sent');
  await wait(80);
  assert.equal(sent, 1);
  assert.equal((await read()).status, 'sent');
  assert.equal((await act('apply')).status, 409, 'a sent application cannot go out again');
});

test('undo stops it before anything leaves', async (t) => {
  let sent = 0;
  const { act, read } = await open(t, { undoMs: 120, submitForm: async () => { sent += 1; return { state: 'sent' }; } }, withForm(null));
  await act('apply');
  assert.equal((await act('undo')).status, 200);
  await wait(200);
  assert.equal(sent, 0);
  assert.equal((await read()).status, 'ready');
});

test('undo is refused once it is leaving', async (t) => {
  let finish;
  const { act, until } = await open(t, { submitForm: () => new Promise((resolve) => { finish = () => resolve({ state: 'sent' }); }) }, withForm(null));
  await act('apply');
  await until('sending');
  assert.equal((await act('undo')).json.error.code, 'already_sending');
  finish();
  await until('sent');
});

test('email goes through the outbox, and an unclear result is never sent again by itself', async (t) => {
  let tries = 0;
  const mailer = { mode: 'smtp', deliver: async () => { tries += 1; if (tries === 1) throw new Error('lost'); return { messageId: 'x' }; } };
  const { act, until, read } = await open(t, { mailer }, withForm('jobs@example.com'));
  assert.equal((await act('apply')).status, 200);
  await until('unsure');
  assert.equal((await act('apply')).json.error.code, 'unsure');
  assert.equal(tries, 1);
  assert.equal((await act('settle', { sent: false })).status, 200);
  await act('apply');
  await until('sent');
  assert.equal(tries, 2);
  assert.equal((await read()).status, 'sent');
});

test('without a connected email account the email opens ready to send', async (t) => {
  const { act, until, read } = await open(t, { mailer: { mode: 'compose', composeUrl: () => 'https://mail.google.com/mail/?x' } }, withForm('jobs@example.com'));
  await act('apply');
  assert.match((await until('opened')).delivery.link, /^https:\/\/mail\.google/);
  assert.equal((await act('settle', { sent: true })).status, 200);
  assert.equal((await read()).status, 'sent');
});

test('a wait cut short by a restart is told, not sent', async (t) => {
  const { read } = await open(t, {}, { ...withForm(null), status: 'approved', delivery: { state: 'waiting', at: '2026-12-22T19:00:00Z' } });
  assert.equal((await read()).delivery.state, 'stopped');
  const late = await open(t, {}, { ...withForm(null), status: 'approved', delivery: { state: 'sending', at: '2026-12-22T19:00:00Z' } });
  assert.equal((await late.read()).delivery.state, 'unsure');
});

test('a real form on this computer is filled and submitted once', async (t) => {
  const got = [];
  const page = (extra = '') => `<form method="post" action="/done"><label>Full name <input name="full_name" required></label>${extra}<button>Submit application</button></form>`;
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/invalid') return res.end('Thanks for your interest.' + page('<input name="new" required>'));
    if (req.url === '/stale') return res.end('Thank you for applying.' + page().replace('<button>', '<button type="button">'));
    if (req.url === '/news') return res.end('<form method="post" action="/done"><label>Full name <input name="full_name"></label><button>Subscribe</button></form><button>Apply now</button>');
    if (req.method !== 'POST') return res.end(page(req.url === '/human' ? '<div class="g-recaptcha"></div>' : ''));
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    return req.on('end', () => { got.push(body); res.end(req.url === '/done' ? '<h1>Thank you for applying</h1>' : ''); });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const browsers = [];
  const launch = async () => { const browser = await chromium.launch({ headless: true }); browsers.push(browser); return browser; };
  t.after(async () => { await Promise.all(browsers.map((browser) => browser.close())); server.closeAllConnections(); server.close(); });
  const plan = { filled: [{ field: 'full_name', label: 'Full name', type: 'text', value: 'Ada Example' }], left: [] };
  const url = `http://127.0.0.1:${server.address().port}`;
  const [sent, human, unfinished] = await Promise.all([
    submitForm({ url: `${url}/`, plan, launch }),
    submitForm({ url: `${url}/human`, plan, launch }),
    submitForm({ url: `${url}/`, plan: { filled: [], left: [{ label: 'I agree' }] }, launch }),
  ]);
  const invalid = await submitForm({ url: `${url}/invalid`, plan, launch, resultMs: 600 });
  assert.equal(invalid.state, 'opened');
  const stale = await submitForm({ url: `${url}/stale`, plan, launch, resultMs: 600 });
  assert.equal(stale.state, 'unsure');
  const unrelated = await submitForm({ url: `${url}/news`, plan, launch, resultMs: 500 });
  assert.equal(unrelated.state, 'opened');
  assert.equal(sent.state, 'sent');
  assert.equal(human.state, 'opened');
  assert.match(human.reason, /human/);
  assert.equal(unfinished.state, 'opened');
  assert.deepEqual(got, ['full_name=Ada+Example']);
});

test('a failed form can only be finished on the employer site', async (t) => {
  const reason = 'The form could not be filled: form changed';
  const { site, act, read } = await open(t, { submitForm: assert.fail }, {
    ...withForm(null), status: 'failed', reason, form: { filled: [], problem: reason },
  });
  const { id, version } = await read();
  for (const edit of [{}, { email: { body: 'New draft' } }]) {
    const result = await site.call('PATCH', `/api/cases/${encodeURIComponent(id)}/draft`, { runId: 'night', version, ...edit });
    assert.equal(result.json.error.code, 'wrong_status');
  }
  assert.equal((await act('apply')).json.error.code, 'wrong_status');
  assert.equal((await read()).reason, reason);
});
