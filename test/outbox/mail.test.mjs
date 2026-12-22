import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createMailer } from '../../src/outbox/mail.mjs';

const ENV = { VESPER_SMTP_HOST: 'smtp.moss.example', VESPER_SMTP_USER: 'ada@moss.example', VESPER_SMTP_PASS: 'secret-pass' };
const ENTRY = { id: '0123456789abcdef', to: 'jobs@exa.example', subject: 'Intern & more', body: 'Hello,\nI built a parser.' };

/** A mailer whose transport records instead of sending. */
function fakeMailer({ env = ENV, reply = async () => ({ response: '250 OK' }) } = {}) {
  const seen = { options: null, messages: [] };
  const createTransport = (options) => {
    seen.options = options;
    return {
      sendMail(message) {
        seen.messages.push(message);
        return reply();
      },
    };
  };
  return { seen, mailer: createMailer(env, { createTransport }) };
}

const failure = (fields) => Object.assign(new Error('550 jobs@exa.example secret-pass'), fields);

describe('createMailer', () => {
  it('sends over TLS with a fixed Message-ID', async () => {
    const { seen, mailer } = fakeMailer();
    assert.equal(mailer.mode, 'smtp');
    const receipt = await mailer.deliver(ENTRY);
    await mailer.deliver(ENTRY);
    assert.equal(seen.options.port, 465);
    assert.equal(seen.options.secure, true);
    assert.equal(seen.options.logger, false);
    const [first, second] = seen.messages;
    assert.equal(first.messageId, '<vesper-0123456789abcdef@moss.example>');
    assert.equal(second.messageId, first.messageId);
    assert.deepEqual([first.to, first.subject, first.text, first.attachments], [ENTRY.to, ENTRY.subject, ENTRY.body, []]);
    assert.deepEqual(receipt, { messageId: first.messageId, response: '250 OK' });
  });

  it('requires an upgrade to TLS on other ports and refuses a bad port', () => {
    const { seen } = fakeMailer({ env: { ...ENV, VESPER_SMTP_PORT: '587' } });
    assert.deepEqual([seen.options.port, seen.options.secure, seen.options.requireTLS], [587, false, true]);
    assert.throws(() => fakeMailer({ env: { ...ENV, VESPER_SMTP_PORT: 'mail' } }), /VESPER_SMTP_PORT/);
  });

  it('attaches the resume, and sends nothing when the file is missing', async () => {
    const { seen, mailer } = fakeMailer();
    const resumePath = path.join(mkdtempSync(path.join(tmpdir(), 'vesper-mail-')), 'ada.pdf');
    await assert.rejects(mailer.deliver(ENTRY, { resumePath }), { refused: true });
    assert.equal(seen.messages.length, 0);
    writeFileSync(resumePath, '%PDF-');
    await mailer.deliver(ENTRY, { resumePath });
    assert.deepEqual(seen.messages[0].attachments, [{ filename: 'ada.pdf', content: Buffer.from('%PDF-') }]);
  });

  it('tells a refusal from a lost connection', async () => {
    const cases = [
      [{ code: 'EENVELOPE', responseCode: 550 }, true],
      [{ code: 'EMESSAGE', responseCode: 554 }, true],
      [{ code: 'EAUTH', responseCode: 535 }, true],
      [{ code: 'ESOCKET', originalCode: 'ECONNREFUSED' }, true],
      [{ code: 'ETIMEDOUT' }, false],
      [{ code: 'ECONNECTION', responseCode: 421 }, false],
      [{ code: 'ESOCKET', originalCode: 'ECONNRESET' }, false],
      [{}, false],
    ];
    for (const [fields, refused] of cases) {
      const { mailer } = fakeMailer({ reply: async () => { throw failure(fields); } });
      await assert.rejects(mailer.deliver(ENTRY), (error) => {
        assert.equal(error.refused, refused, JSON.stringify(fields));
        assert.doesNotMatch(`${error.stack} ${error.cause}`, /secret-pass|jobs@exa/);
        return true;
      });
    }
  });

  it('writes nothing to the console', async (t) => {
    const spies = ['log', 'info', 'warn', 'error'].map((name) => t.mock.method(console, name, () => {}));
    await fakeMailer().mailer.deliver(ENTRY);
    assert.ok(spies.every((spy) => spy.mock.callCount() === 0));
  });

  it('makes a Gmail link when any mail setting is missing', () => {
    for (const name of Object.keys(ENV)) {
      const mailer = createMailer({ ...ENV, [name]: '' });
      assert.equal(mailer.mode, 'compose');
      assert.equal(mailer.deliver, undefined);
    }
    const url = new URL(createMailer({}).composeUrl(ENTRY));
    assert.equal(url.host, 'mail.google.com');
    assert.deepEqual(['to', 'su', 'body'].map((name) => url.searchParams.get(name)), [ENTRY.to, ENTRY.subject, ENTRY.body]);
    assert.equal(createMailer({}).composeUrl({ ...ENTRY, to: null }).includes('&to='), false);
  });
});
