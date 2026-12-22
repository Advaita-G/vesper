import { chmodSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { acquireLock, digest, LockHeldError, readJson, writeJsonAtomic } from '../night/journal.mjs';
import { isEmail } from '../profile/questions.mjs';

const ID = /^[0-9a-f]{16}$/;
const SENDABLE = new Set(['approved', 'failed']);
const MAY_HAVE_LEFT = new Set(['sending', 'sent', 'unsure']);
const UNSURE = 'Vesper cannot tell if this message was sent. Check your Sent folder.';
const REFUSALS = {
  sending: 'This message is being sent now.',
  sent: 'This message was already sent.',
  unsure: `${UNSURE} If it is not there, say so and Vesper can send it.`,
};

export class OutboxError extends Error {
  name = 'OutboxError';

  /** code: bad_message | unknown | not_approved | changed | no_address | not_sendable | not_unsure | busy | damaged */
  constructor(code, message, options) {
    super(message, options);
    this.code = code;
  }
}

/** The company part of a case id such as "ashby:exa:123". An id in another form stands for itself. */
function companyOf(caseId) {
  const parts = caseId.split(':');
  return parts.length >= 3 ? parts[1] : caseId;
}

/** The outbox belongs to one applicant, so the person in the id is the one the message goes to. */
const messageId = ({ caseId, to, subject, body }) => digest({ person: to, company: companyOf(caseId), subject, body });

function checkMessage(caseId, { subject, body } = {}) {
  const isText = (value) => typeof value === 'string' && value.trim() !== '';
  if (!isText(caseId)) throw new OutboxError('bad_message', 'An approval needs the case it belongs to.');
  if (!isText(subject) || !isText(body)) throw new OutboxError('bad_message', 'A message needs a subject and a body before it can be approved.');
}

function readSaved(file) {
  try {
    return readJson(file);
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause;
    throw new OutboxError('damaged', `A saved message is damaged: ${file}. Check your Sent folder, then move the file away.`, { cause });
  }
}

/**
 * Messages the person approved, one private file each. The intent to send is on disk before
 * anything leaves, so a crash can cost a question to the person but never a second message.
 */
export class Outbox {
  constructor({ dir, now = () => new Date() }) {
    if (!dir) throw new TypeError('Outbox needs a folder');
    this.dir = dir;
    this.now = now;
    this.entries = path.join(dir, 'entries');
    this.approvals = path.join(dir, 'approvals');
    for (const folder of [dir, this.entries, this.approvals]) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      chmodSync(folder, 0o700);
    }
  }

  #file(id) {
    if (!ID.test(id)) throw new OutboxError('unknown', 'There is no message with this id in the outbox.');
    return path.join(this.entries, `${id}.json`);
  }

  #write(file, value) {
    writeJsonAtomic(file, value);
    chmodSync(file, 0o600);
    return value;
  }

  #save(entry, patch) {
    return this.#write(this.#file(entry.id), { ...entry, ...patch, at: this.now().toISOString() });
  }

  /** Decide and save while no other process can. The lock is never held during a delivery. */
  #locked(change) {
    let lock;
    try {
      lock = acquireLock(this.dir);
    } catch (cause) {
      if (!(cause instanceof LockHeldError)) throw cause;
      throw new OutboxError('busy', 'Another Vesper window is using the outbox. Try again in a moment.', { cause });
    }
    try {
      return change();
    } finally {
      lock.release();
    }
  }

  #require(id) {
    const entry = this.get(id);
    if (!entry) throw new OutboxError('unknown', 'There is no message with this id in the outbox.');
    return entry;
  }

  get(id) {
    return readSaved(this.#file(id));
  }

  list() {
    return readdirSync(this.entries).filter((name) => name.endsWith('.json')).map((name) => readSaved(path.join(this.entries, name)));
  }

  /** Save the exact text the person approved. A newer approval of the same case replaces the older one. */
  approve(caseId, message) {
    checkMessage(caseId, message);
    const { to, subject, body } = message;
    const text = { caseId, to: to ?? null, subject, body };
    const id = messageId(text);
    return this.#locked(() => {
      const entry = this.get(id) ?? this.#save({ id, ...text, status: 'approved', reason: null, receipt: null }, {});
      this.#write(path.join(this.approvals, `${digest(caseId)}.json`), { caseId, id, at: this.now().toISOString() });
      return entry;
    });
  }

  #isApproved(id) {
    return readdirSync(this.approvals).filter((name) => name.endsWith('.json'))
      .some((name) => readSaved(path.join(this.approvals, name))?.id === id);
  }

  #checkSendable(entry) {
    if (!SENDABLE.has(entry.status)) throw new OutboxError('not_sendable', REFUSALS[entry.status] ?? 'This message cannot be sent.');
    if (messageId(entry) !== entry.id) throw new OutboxError('changed', 'The text is not the text you approved. Read it and approve it again.');
    if (!this.#isApproved(entry.id)) throw new OutboxError('not_approved', 'This version has no approval. Read it and approve it first.');
    if (!isEmail(entry.to ?? '') || /[,;<>]/.test(entry.to)) {
      throw new OutboxError('no_address', 'There is no single email address to send this to. Add one and approve it again.');
    }
    const isRival = (other) => other.id !== entry.id && other.caseId === entry.caseId && MAY_HAVE_LEFT.has(other.status);
    if (this.list().some(isRival)) throw new OutboxError('not_sendable', 'Another version for this job was sent or may have been sent. Check your Sent folder.');
  }

  /**
   * Send one approved message. deliver(entry) resolves to a receipt. An error with refused: true means
   * the message was surely not accepted. Any other error leaves it unsure. Returns the saved entry.
   */
  async send(id, deliver) {
    if (typeof deliver !== 'function') throw new TypeError('send needs a deliver function');
    const sending = this.#locked(() => {
      const entry = this.#require(id);
      this.#checkSendable(entry);
      return this.#save(entry, { status: 'sending', reason: null, receipt: null });
    });
    let receipt;
    try {
      receipt = await deliver({ ...sending });
    } catch (error) {
      if (error?.refused === true) return this.#save(sending, { status: 'failed', reason: error.message });
      return this.#save(sending, { status: 'unsure', reason: UNSURE });
    }
    return this.#save(sending, { status: 'sent', receipt: receipt ?? null });
  }

  /** Call once on start, before anything is sent. Returns the messages that became unsure. */
  recover() {
    return this.#locked(() => this.list().filter((entry) => entry.status === 'sending')
      .map((entry) => this.#save(entry, { status: 'unsure', reason: UNSURE })));
  }

  /** The person looked and the message is not in their Sent folder. Only this reopens an unsure message. */
  confirmNotSent(id) {
    return this.#locked(() => {
      const entry = this.#require(id);
      if (entry.status !== 'unsure') throw new OutboxError('not_unsure', 'Only a message Vesper is unsure about can be reopened.');
      return this.#save(entry, { status: 'approved', reason: null });
    });
  }
}
