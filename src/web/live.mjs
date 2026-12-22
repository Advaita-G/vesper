/**
 * The live view of a run: journal records in plain words, sent as server-sent events.
 * Only the fixed sentences below and the company name leave this file. Reasons, prompts and
 * other text from the journal are never passed on, because they can hold private facts.
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const MAX_READ_BYTES = 1024 * 1024;
const MAX_COMPANY = 80;
const POLL_MS = 1000;
const PING_MS = 15_000;
const NEWLINE = 0x0a;

/** What each step says when it starts, when it is done and when it fails. {company} is filled in. */
const SENTENCES = new Map(Object.entries({
  shift: { start: 'The night shift is running', done: 'The night shift is finished', failed: 'Something went wrong. It is in the report' },
  scout: { start: 'Looking for open internships', done: 'Finished reading the job boards', failed: 'Could not read the job boards' },
  picker: { start: "Reading {company}'s job post", done: "Decided on {company}'s job post", failed: "Could not decide on {company}'s job post" },
  builder: { start: "Looking at {company}'s open source code", done: "Finished with {company}'s code", failed: 'No fix for {company} this time' },
  writer: { start: 'Writing the email to {company}', done: 'The email to {company} is drafted', failed: 'Could not write the email to {company}' },
  form: { start: "Reading {company}'s form", done: "The answers for {company}'s form are ready", failed: "Could not read {company}'s form" },
  checker: { start: 'Checking the application to {company} for false claims', done: 'Checked the application to {company}', failed: 'Could not check the application to {company}' },
  report: { start: 'Writing the morning report', done: 'The morning report is ready', failed: 'Could not write the morning report' },
  heartbeat: { start: 'Still working', done: 'Still working', failed: 'Still working' },
  baseline: { start: "Running {company}'s own tests", done: "{company}'s own tests pass", failed: "{company}'s own tests do not pass" },
  find_bug: { start: "Looking for a bug in {company}'s code", done: 'Found a possible bug. Testing it', failed: 'Found no bug that is good enough' },
  test_fails_first: { start: 'Running the new test', done: 'The test failed as it should', failed: 'The test does not show the bug' },
  not_reported: { start: 'Checking if the bug is already known', done: 'Nobody has reported this bug yet', failed: 'The bug may already be known' },
  lock_test: { start: 'Locking the test', done: 'Writing the fix', failed: 'Could not lock the test' },
  fix_bug: { start: 'Writing the fix', done: 'The fix is written', failed: 'Could not write the fix' },
  fix_scope: { start: 'Checking the size of the fix', done: 'The fix is small enough', failed: 'The fix changes too much' },
  fix_passes: { start: 'Running the test with the fix', done: 'The test passes with the fix', failed: 'The test still fails with the fix' },
  full_suite: { start: 'Running all tests', done: 'All tests pass', failed: 'The fix breaks another test' },
  type_check: { start: 'Checking the types', done: 'The type check is done', failed: 'The type check fails' },
  fails_without_fix: { start: 'Taking the fix away to prove it matters', done: 'Without the fix the test fails again', failed: 'The test and the fix do not belong together' },
  review: { start: 'A second AI is reading the fix', done: 'The second AI accepts the fix', failed: 'The second AI refused the fix' },
  sonar: { start: 'SonarQube is checking the fix', done: 'SonarQube passed the fix', failed: 'SonarQube did not pass the fix' },
  commit: { start: 'Saving the fix on a branch', done: 'The fix is saved on a branch', failed: 'Could not save the fix' },
  next_try: { start: 'The fix was refused. Trying again', done: 'The fix was refused. Trying again', failed: 'The fix was refused' },
}));
const ALIASES = new Map(Object.entries({ pick: 'picker', build: 'builder', write: 'writer', draft: 'writer', check: 'checker', fill: 'form' }));

const asText = (value) => (typeof value === 'string' ? value : '');

/** "build:ashby:exa:1" and "fix_bug#2" name the steps "builder" and "fix_bug". Null for anything unknown. */
function stepNamed(value) {
  const [name] = asText(value).split(/[:#]/);
  const step = ALIASES.get(name) ?? name;
  return SENTENCES.has(step) ? step : null;
}

function outcomeOf(decision) {
  if (/^(?:start|resum|running)/.test(decision)) return 'start';
  return /^(?:fail|error|skipped|recording failed|case failed)/.test(decision) ? 'failed' : 'done';
}

const isHold = (record) => record.stage === 'model' && record.decision === 'hold';

function findStep({ stage, agent, decision, receipt }) {
  for (const value of [receipt?.step, decision, stage, receipt?.unit, agent]) {
    const step = stepNamed(value);
    if (step) return step;
  }
  return null;
}

/** One journal record as a plain sentence, or null when the person has no use for it. */
export function describe(record, company = null) {
  if (isHold(record)) return 'The AI limit is reached. No new AI calls for now';
  if (record?.stage === 'model') return null;
  const step = findStep(record ?? {});
  if (!step) return null;
  const sentence = SENTENCES.get(step)[outcomeOf(asText(record.decision))];
  const name = asText(company).split(/\s+/).filter(Boolean).join(' ').slice(0, MAX_COMPANY);
  return sentence.replaceAll('{company}', () => name || 'the company');
}

// ---------- Reading the journal ----------

function readChunk(fd, from) {
  const size = Math.min(fstatSync(fd).size - from, MAX_READ_BYTES);
  if (size <= 0) return Buffer.alloc(0);
  const chunk = Buffer.alloc(size);
  return chunk.subarray(0, readSync(fd, chunk, 0, size, from));
}

function parseLine(bytes) {
  try {
    const record = JSON.parse(bytes.toString('utf8'));
    return record !== null && typeof record === 'object' ? record : null;
  } catch {
    return null; // a line cut short by a kill
  }
}

function splitLines(chunk, from) {
  const lines = [];
  let start = 0;
  for (let end = chunk.indexOf(NEWLINE); end >= 0; end = chunk.indexOf(NEWLINE, start)) {
    const record = parseLine(chunk.subarray(start, end));
    start = end + 1;
    if (record) lines.push({ record, offset: from + start });
  }
  // One line that fills the whole chunk is no real record, so it is passed over.
  const isStuck = start === 0 && chunk.length === MAX_READ_BYTES;
  return { lines, next: from + (isStuck ? chunk.length : start) };
}

/** Finished lines from a byte position on. Each offset is the position after its line. */
export function readFrom(file, from) {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') return { lines: [], next: from }; // the run has not written anything yet
    throw error;
  }
  try {
    return splitLines(readChunk(fd, from), from);
  } finally {
    closeSync(fd);
  }
}

function isLineStart(file, offset) {
  if (offset === 0) return true;
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch {
    return false; // no journal, so the position cannot be right
  }
  try {
    const byte = Buffer.alloc(1);
    return readSync(fd, byte, 0, 1, offset - 1) === 1 && byte[0] === NEWLINE;
  } finally {
    closeSync(fd);
  }
}

/** Read a Last-Event-ID. An id that does not fit this journal starts from the beginning. */
export function readPosition(file, lastEventId) {
  const match = /^(\d{1,15})(:end)?$/.exec(asText(lastEventId));
  const offset = match ? Number(match[1]) : 0;
  return isLineStart(file, offset) ? { offset, sawEnd: Boolean(match?.[2]) } : { offset: 0, sawEnd: false };
}

// ---------- Sending ----------

const frame = (id, event, data) => `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** One open live view. It ends when the run has ended and everything was sent, or when the tab closes. */
class LiveStream {
  constructor({ res, file, offset, statusOf, companyOf, onError, pollMs = POLL_MS, pingMs = PING_MS }) {
    Object.assign(this, { res, file, offset, statusOf, companyOf, onError });
    this.poll = setInterval(() => this.tick(), pollMs);
    this.ping = setInterval(() => res.write(': still here\n\n'), pingMs);
    res.on('close', () => this.stop());
  }

  stop() {
    clearInterval(this.poll);
    clearInterval(this.ping);
  }

  tick() {
    if (this.res.writableNeedDrain || this.res.writableEnded) return;
    try {
      this.send();
    } catch (error) {
      this.onError(error);
      this.stop();
      this.res.end();
    }
  }

  send() {
    const status = this.statusOf(); // asked first, so lines written just before the end are still read
    const { lines, next } = readFrom(this.file, this.offset);
    for (const line of lines) this.sendLine(line);
    const isMoving = next !== this.offset;
    this.offset = next;
    if (isMoving || ['running', 'stopping'].includes(status)) return;
    this.res.end(frame(`${next}:end`, 'end', { status }));
    this.stop();
  }

  sendLine({ record, offset }) {
    const company = this.companyOf(record.caseId);
    const text = describe(record, company);
    if (text) this.res.write(frame(offset, 'step', { at: asText(record.ts), text, caseId: company ? record.caseId : null }));
  }
}

/** Remember each company, because one case has many records. */
function rememberCompany(companyOf) {
  const known = new Map();
  return (caseId) => {
    if (!caseId) return null;
    if (!known.get(caseId)) known.set(caseId, companyOf(caseId));
    return known.get(caseId);
  };
}

/**
 * Answer a request with the live view. After "end" was seen and nothing is new, the answer is 204,
 * which tells the browser to stop reconnecting.
 */
export function openLive({ res, file, lastEventId, statusOf, companyOf, onError, pollMs, pingMs }) {
  const { offset, sawEnd } = readPosition(file, lastEventId);
  const isOver = !['running', 'stopping'].includes(statusOf());
  if (sawEnd && isOver && readFrom(file, offset).next === offset) {
    res.writeHead(204).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'x-accel-buffering': 'no' });
  res.write('retry: 2000\n\n');
  const stream = new LiveStream({ res, file, offset, statusOf, companyOf: rememberCompany(companyOf), onError, pollMs, pingMs });
  stream.tick();
}
