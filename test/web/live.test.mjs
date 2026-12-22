import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { request } from 'node:http';
import { describe, it } from 'node:test';
import { Journal } from '../../src/night/journal.mjs';
import { describe as inWords } from '../../src/web/live.mjs';
import { finalist, saveRun, start } from './helpers.mjs';

const CASE = 'ashby:steel:1';

/** Read the stream until enough events came, then close it like a lost connection. */
function readEvents(site, address, count, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: site.port, path: address, headers: { cookie: site.cookie, ...headers } }, (res) => {
      let text = '';
      const events = () => text.split('\n\n').slice(0, -1).filter((part) => part.startsWith('id: ')).map((part) => {
        const [id, event, data] = part.split('\n').map((line) => line.slice(line.indexOf(': ') + 2));
        return { id, event, data: JSON.parse(data) };
      });
      const finish = () => resolve({ status: res.statusCode, events: events(), text });
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
        if (events().length < count) return;
        finish();
        req.destroy();
      });
      res.on('end', finish);
      res.on('error', () => {}); // closing the stream on purpose ends here
    });
    req.on('error', reject);
    req.end();
  });
}

describe('plain words', () => {
  it('says what each step means', () => {
    const say = (fields) => inWords({ stage: 'builder', ...fields }, 'Steel');
    assert.equal(inWords({ stage: 'unit', decision: 'started', receipt: { unit: `pick:${CASE}` } }, 'Steel'), "Reading Steel's job post");
    assert.equal(say({ decision: 'test_fails_first' }), 'The test failed as it should');
    assert.equal(say({ receipt: { step: 'fix_bug#2' }, decision: 'started' }), 'Writing the fix');
    assert.equal(say({ receipt: { step: 'sonar' }, decision: 'failed: 3 findings' }), 'SonarQube did not pass the fix');
    assert.equal(inWords({ stage: 'writer', decision: 'started' }), 'Writing the email to the company');
    assert.equal(inWords({ stage: 'constructor', decision: '__proto__' }), null);
    assert.equal(inWords({ stage: 'model', agent: 'writer', decision: 'ok' }), null);
    assert.match(inWords({ stage: 'model', decision: 'hold' }), /AI limit/);
  });
});

describe('GET /api/runs/:id/live', () => {
  const setUp = async () => {
    const site = await start();
    const store = saveRun(site.home, 'run-1', [finalist('Steel')], { status: 'running', endedAt: null });
    const journal = new Journal({ file: store.path('journal.jsonl'), runId: 'run-1' });
    site.alive.add(77);
    appendFileSync(store.path('lock.json'), JSON.stringify({ pid: 77 }));
    return { site, store, journal, address: '/api/runs/run-1/live' };
  };

  it('goes on after the last event when the browser reconnects', async () => {
    const { site, store, journal, address } = await setUp();
    journal.record({ caseId: CASE, stage: 'picker', decision: 'started' });
    journal.record({ caseId: CASE, stage: 'builder', decision: 'test_fails_first' });
    const first = await readEvents(site, address, 1);
    assert.equal(first.events[0].data.text, "Reading Steel's job post");

    const waiting = readEvents(site, address, 2, { 'last-event-id': first.events[0].id });
    journal.record({ caseId: CASE, stage: 'builder', receipt: { step: 'fix_bug' }, decision: 'started' });
    const second = await waiting;
    assert.deepEqual(second.events.map((event) => event.data.text), ['The test failed as it should', 'Writing the fix']);

    store.saveState({ status: 'finished' });
    const last = await readEvents(site, address, 9, { 'last-event-id': second.events[1].id });
    assert.deepEqual(last.events.map(({ event, data }) => [event, data]), [['end', { status: 'finished' }]]);
    assert.equal((await readEvents(site, address, 9, { 'last-event-id': last.events[0].id })).status, 204);
    await site.close();
  });

  it('starts over for an id that does not fit, and waits for a line to be whole', async () => {
    const { site, store, journal, address } = await setUp();
    journal.record({ caseId: CASE, stage: 'picker', decision: 'started' });
    for (const id of ['99999', '3', '-1', 'x']) {
      assert.equal((await readEvents(site, address, 1, { 'last-event-id': id })).events.length, 1, id);
    }
    appendFileSync(store.path('journal.jsonl'), '{"stage":"writer","deci');
    const waiting = readEvents(site, address, 2);
    setTimeout(() => appendFileSync(store.path('journal.jsonl'), 'sion":"started"}\n'), 40);
    assert.equal((await waiting).events[1].data.text, 'Writing the email to the company');
    await site.close();
  });

  it('never sends private text from the journal', async () => {
    const { site, store, journal, address } = await setUp();
    journal.record({ caseId: CASE, stage: 'writer', decision: 'failed: ada@example.com is 16', receipt: { prompt: 'secret prompt', reason: 'secret' } });
    journal.record({ caseId: 'secret case', stage: 'secret stage', decision: 'secret' });
    store.saveState({ status: 'finished' });
    const { events, text } = await readEvents(site, address, 9);
    assert.deepEqual(events.map((event) => event.event), ['step', 'end']);
    assert.ok(!text.includes('ada@') && !text.includes('secret'));
    await site.close();
  });
});
