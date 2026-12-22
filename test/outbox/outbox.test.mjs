import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Outbox } from '../../src/outbox/outbox.mjs';

const CASE = 'ashby:exa:123';
const MESSAGE = { to: 'jobs@exa.example', subject: 'Intern role', body: 'Hello,\n\nI built a parser.  Two spaces stay.\n' };
const AT = '2026-12-22T01:02:03.000Z';

// Runs in a child process: puts the message in a mailbox file, says so, then hangs before the receipt.
const SEND_AND_HANG = `
  import { appendFileSync } from 'node:fs';
  import { Outbox } from ${JSON.stringify(new URL('../../src/outbox/outbox.mjs', import.meta.url).href)};
  const [dir, id, mailbox] = process.argv.slice(1);
  setInterval(() => {}, 1000);
  await new Outbox({ dir }).send(id, (entry) => {
    appendFileSync(mailbox, entry.id + '\\n');
    process.stdout.write('delivered');
    return new Promise(() => {});
  });
`;

const newDir = () => mkdtempSync(path.join(tmpdir(), 'vesper-outbox-'));
const newOutbox = (dir = newDir()) => new Outbox({ dir, now: () => new Date(AT) });
const mode = (file) => statSync(file).mode & 0o777;
const refused = (message) => Object.assign(new Error(message), { refused: true });
const neverCalled = () => assert.fail('deliver must not be called');

function editEntry(outbox, id, patch) {
  const file = path.join(outbox.entries, `${id}.json`);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...patch }));
}

describe('Outbox approval', () => {
  it('keeps the exact text in private files', () => {
    const outbox = newOutbox();
    const entry = outbox.approve(CASE, MESSAGE);
    assert.deepEqual(entry, { id: entry.id, caseId: CASE, ...MESSAGE, status: 'approved', reason: null, receipt: null, at: AT });
    assert.deepEqual(newOutbox(outbox.dir).get(entry.id), entry);
    assert.equal(mode(outbox.dir), 0o700);
    assert.equal(mode(path.join(outbox.entries, `${entry.id}.json`)), 0o600);
  });

  it('adds the same message once and gives any other text its own id', () => {
    const outbox = newOutbox();
    const first = outbox.approve(CASE, MESSAGE);
    assert.equal(outbox.approve(CASE, MESSAGE).id, first.id);
    assert.equal(outbox.approve('ashby:exa:456', MESSAGE).id, first.id, 'same company, person and text');
    assert.equal(outbox.list().length, 1);
    assert.notEqual(outbox.approve(CASE, { ...MESSAGE, body: 'Hello' }).id, first.id);
    assert.notEqual(outbox.approve('ashby:other:1', MESSAGE).id, first.id);
  });

  it('does not reopen a sent message when it is approved again', async () => {
    const outbox = newOutbox();
    const { id } = outbox.approve(CASE, MESSAGE);
    await outbox.send(id, async () => 'ok');
    assert.equal(outbox.approve(CASE, MESSAGE).status, 'sent');
    await assert.rejects(outbox.send(id, neverCalled), { code: 'not_sendable' });
  });

  it('refuses an empty message', () => {
    assert.throws(() => newOutbox().approve(CASE, { ...MESSAGE, body: ' ' }), { code: 'bad_message' });
    assert.throws(() => newOutbox().approve('', MESSAGE), { code: 'bad_message' });
  });
});

describe('Outbox sending', () => {
  it('has "sending" on disk before deliver runs, then saves the receipt', async () => {
    const outbox = newOutbox();
    const { id } = outbox.approve(CASE, MESSAGE);
    const sent = await outbox.send(id, async (entry) => {
      assert.equal(newOutbox(outbox.dir).get(id).status, 'sending');
      assert.equal(entry.body, MESSAGE.body);
      return { messageId: '<1>' };
    });
    assert.equal(sent.status, 'sent');
    assert.deepEqual(outbox.get(id).receipt, { messageId: '<1>' });
  });

  it('delivers once when send is called twice at the same time', async () => {
    const outbox = newOutbox();
    const { id } = outbox.approve(CASE, MESSAGE);
    let count = 0;
    const deliver = async () => { count += 1; };
    const results = await Promise.allSettled([outbox.send(id, deliver), outbox.send(id, deliver)]);
    assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected']);
    assert.equal(count, 1);
  });

  it('marks a clear refusal as failed with its reason and allows another try', async () => {
    const outbox = newOutbox();
    const { id } = outbox.approve(CASE, MESSAGE);
    const failed = await outbox.send(id, async () => { throw refused('The mail server refused the address.'); });
    assert.equal(failed.status, 'failed');
    assert.equal(outbox.get(id).reason, 'The mail server refused the address.');
    assert.equal((await outbox.send(id, async () => 'ok')).status, 'sent');
  });

  for (const code of ['ETIMEDOUT', 'ECONNRESET']) {
    it(`is unsure after ${code}, and only the person reopens it`, async () => {
      const outbox = newOutbox();
      const { id } = outbox.approve(CASE, MESSAGE);
      const unsure = await outbox.send(id, async () => { throw Object.assign(new Error(code), { code }); });
      assert.equal(unsure.status, 'unsure');
      assert.match(unsure.reason, /Sent folder/);
      await assert.rejects(outbox.send(id, neverCalled), { code: 'not_sendable' });
      assert.equal(outbox.approve(CASE, MESSAGE).status, 'unsure');
      assert.equal(outbox.confirmNotSent(id).status, 'approved');
      assert.equal((await outbox.send(id, async () => 'ok')).status, 'sent');
      assert.throws(() => outbox.confirmNotSent(id), { code: 'not_unsure' });
    });
  }

  it('refuses text that differs from the approved text', async () => {
    for (const patch of [{ body: 'Something else' }, { subject: 'Hi' }, { to: 'other@exa.example' }]) {
      const outbox = newOutbox();
      const { id } = outbox.approve(CASE, MESSAGE);
      editEntry(outbox, id, patch);
      await assert.rejects(outbox.send(id, neverCalled), { code: 'changed' });
    }
  });

  it('refuses a missing address and more than one address', async () => {
    for (const to of [null, '', 'jobs', 'a@x.example,b@x.example']) {
      const outbox = newOutbox();
      const { id } = outbox.approve(CASE, { ...MESSAGE, to });
      await assert.rejects(outbox.send(id, neverCalled), { code: 'no_address' });
    }
  });

  it('refuses a message without an approval, or with an older one', async () => {
    const outbox = newOutbox();
    const { id } = outbox.approve(CASE, MESSAGE);
    outbox.approve(CASE, { ...MESSAGE, body: 'A newer version' });
    await assert.rejects(outbox.send(id, neverCalled), { code: 'not_approved' });
    for (const name of readdirSync(outbox.approvals)) rmSync(path.join(outbox.approvals, name));
    await assert.rejects(outbox.send(id, neverCalled), { code: 'not_approved' });
    await assert.rejects(outbox.send('0123456789abcdef', neverCalled), { code: 'unknown' });
    await assert.rejects(outbox.send('../approvals/x', neverCalled), { code: 'unknown' });
  });

  it('does not send a new version while an older one may have arrived', async () => {
    const outbox = newOutbox();
    const { id } = outbox.approve(CASE, MESSAGE);
    await outbox.send(id, async () => { throw new Error('dropped'); });
    const newer = outbox.approve(CASE, { ...MESSAGE, body: 'A newer version' });
    await assert.rejects(outbox.send(newer.id, neverCalled), { code: 'not_sendable' });
  });

  it('stops on a damaged file instead of forgetting it', () => {
    const outbox = newOutbox();
    const { id } = outbox.approve(CASE, MESSAGE);
    writeFileSync(path.join(outbox.entries, `${id}.json`), '{"id":');
    assert.throws(() => outbox.recover(), { code: 'damaged' });
  });
});

describe('Outbox after a crash', () => {
  it('delivers once and is unsure when the process is killed during deliver', { timeout: 20_000 }, async () => {
    const outbox = newOutbox();
    const mailbox = path.join(outbox.dir, 'mailbox.txt');
    const { id } = outbox.approve(CASE, MESSAGE);
    const args = ['--input-type=module', '-e', SEND_AND_HANG, outbox.dir, id, mailbox];
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(child.stdout, 'data');
    child.kill('SIGKILL');
    const [, signal] = await once(child, 'exit');
    assert.equal(signal, 'SIGKILL');

    const restarted = newOutbox(outbox.dir);
    assert.equal(restarted.get(id).status, 'sending');
    assert.deepEqual(restarted.recover().map((entry) => entry.id), [id]);
    assert.equal(restarted.get(id).status, 'unsure');
    await assert.rejects(restarted.send(id, async () => appendFileSync(mailbox, 'again\n')), { code: 'not_sendable' });
    assert.equal(readFileSync(mailbox, 'utf8'), `${id}\n`);
    assert.deepEqual(restarted.recover(), []);
  });
});
