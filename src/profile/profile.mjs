import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { digest, readJson, writeJsonAtomic } from '../night/journal.mjs';
import { coreQuestion, coreQuestions, factFrame, isEmail, isEmailContact } from './questions.mjs';
import { cleanText } from './resume.mjs';

const VERSION = 1;
const MIN_CONFIRMED_FACTS = 3;
const KINDS = new Set(['project', 'skill', 'education', 'contact', 'link', 'preference', 'eligibility', 'story']);
const STATUSES = new Set(['proposed', 'confirmed', 'rejected']);

export class ProfileError extends Error {
  name = 'ProfileError';

  /** code: damaged | bad_fact | unknown_fact | unknown_question | empty | bad_answer */
  constructor(code, message, options) {
    super(message, options);
    this.code = code;
  }
}

const emptyProfile = () => ({ version: VERSION, facts: [], answers: [], updatedAt: null });

function checkFact(fact) {
  const isUsable = cleanText(fact?.id) && KINDS.has(fact.kind) && cleanText(fact.text) && cleanText(fact.source?.quote);
  if (!isUsable) throw new ProfileError('bad_fact', 'A fact needs an id, a known kind, text and the quote it came from.');
}

/** Turn what the person typed or picked into text. Lists become one line. */
function answerText(value) {
  if (Array.isArray(value)) return value.map(answerText).filter(Boolean).join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Number.isFinite(value)) return String(value);
  return cleanText(value);
}

/** Check an answer against its core question and return the exact option when there are options. */
function checkAnswer(question, text) {
  if (!text) throw new ProfileError('empty', 'This answer is empty. Write an answer, or leave the question for later.');
  if (question?.id === 'q_contact' && !isEmail(text)) {
    throw new ProfileError('bad_answer', 'This is not an email address. Write one address, such as name@example.com.');
  }
  if (!question || question.options.length === 0) return text;
  const option = question.options.find((item) => item.toLowerCase() === text.toLowerCase());
  if (!option) throw new ProfileError('bad_answer', `Pick one of these answers: ${question.options.join(', ')}.`);
  return option;
}

function upsert(list, item, isSame) {
  const index = list.findIndex(isSame);
  if (index === -1) list.push(item);
  else list[index] = item;
}

/** Save an answer and the confirmed fact made from it. A new answer replaces the old one. */
function saveAnswer(profile, { questionId, question, value, at }) {
  const { kind, prefix } = factFrame(questionId, question);
  const text = checkAnswer(coreQuestion(questionId), answerText(value));
  const fact = {
    id: `f_${digest({ questionId })}`,
    kind,
    text: `${prefix}${text}`,
    source: { type: 'answer', quote: text },
    status: 'confirmed',
  };
  upsert(profile.facts, fact, (item) => item.id === fact.id);
  upsert(profile.answers, { questionId, question, value: text, factId: fact.id, at }, (item) => item.questionId === questionId);
  return fact;
}

/** Edit a fact that came from a question. The saved answer changes with it, so the two never disagree. */
function editAnswer(profile, answer, text, at) {
  const prefix = factFrame(answer.questionId, answer.question).prefix.trimEnd();
  const value = text.startsWith(prefix) ? text.slice(prefix.length) : text;
  return saveAnswer(profile, { ...answer, value, at });
}

function editText(profile, fact, text, at) {
  if (!text) throw new ProfileError('empty', 'A fact cannot be empty. Reject it if it is wrong.');
  if (text === fact.text) return fact;
  const answer = profile.answers.find((item) => item.factId === fact.id);
  if (answer) return { ...editAnswer(profile, answer, text, at), status: fact.status };
  // The resume no longer says this. The person does.
  return { ...fact, text, source: { type: 'answer', quote: text } };
}

/** The person's facts and answers, kept in one private file. */
export class ProfileStore {
  constructor({ home, now = () => new Date() }) {
    if (!home) throw new TypeError('ProfileStore needs the Vesper home folder');
    this.home = home;
    this.file = path.join(home, 'profile.json');
    this.now = now;
  }

  /** Read the saved profile. A missing file is an empty profile; a damaged one is an error and is left alone. */
  load() {
    let profile;
    try {
      profile = readJson(this.file, emptyProfile());
    } catch (cause) {
      if (!(cause instanceof SyntaxError)) throw cause;
      throw new ProfileError('damaged', `The saved profile is damaged: ${this.file}. Move it away and upload your resume again.`, { cause });
    }
    const isUsable = profile?.version === VERSION && Array.isArray(profile.facts) && Array.isArray(profile.answers);
    if (!isUsable) throw new ProfileError('damaged', `Vesper cannot use the saved profile: ${this.file}. Move it away and upload your resume again.`);
    return profile;
  }

  /** Load, change and save in one step. Nothing is written when change throws. */
  #update(change) {
    const profile = this.load();
    const at = this.now().toISOString();
    const result = change(profile, at);
    // The folder is closed first, so the file is never readable by others, not even while it is written.
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    chmodSync(this.home, 0o700);
    writeJsonAtomic(this.file, { ...profile, updatedAt: at });
    chmodSync(this.file, 0o600);
    return result;
  }

  /**
   * Add facts as proposed, whatever status they carry: only the person confirms.
   * A fact that is already saved keeps the person's decision and edits. Returns the new facts.
   */
  addFacts(facts) {
    facts.forEach(checkFact);
    return this.#update((profile) => {
      const known = new Set(profile.facts.map((fact) => fact.id));
      const added = [];
      for (const { id, kind, text, source } of facts) {
        if (known.has(id)) continue;
        known.add(id);
        added.push({ id, kind, text, source, status: 'proposed' });
      }
      profile.facts.push(...added);
      return added;
    });
  }

  /** Change the status, the text or both. The id stays the same. Returns the saved fact. */
  setFact(id, { status, text } = {}) {
    if (status === undefined && text === undefined) throw new ProfileError('bad_fact', 'Give a new status or new text for the fact.');
    if (status !== undefined && !STATUSES.has(status)) throw new ProfileError('bad_fact', `A fact cannot have the status "${status}".`);
    return this.#update((profile, at) => {
      const fact = profile.facts.find((item) => item.id === id);
      if (!fact) throw new ProfileError('unknown_fact', `There is no fact with the id ${id}. Reload the page and try again.`);
      const edited = text === undefined ? fact : editText(profile, fact, cleanText(text), at);
      const next = { ...edited, status: status ?? fact.status };
      upsert(profile.facts, next, (item) => item.id === id);
      return next;
    });
  }

  /** Save the person's answer as a confirmed fact. questionText is needed for follow-up and job questions. */
  answer(questionId, value, questionText) {
    const question = coreQuestion(questionId)?.text ?? cleanText(questionText);
    if (!cleanText(questionId) || !question) {
      throw new ProfileError('unknown_question', 'Vesper does not know this question. Send its text with the answer.');
    }
    return this.#update((profile, at) => saveAnswer(profile, { questionId, question, value, at }));
  }

  confirmedFacts() {
    return this.load().facts.filter((fact) => fact.status === 'confirmed');
  }

  /** Required core questions that still block the first night. */
  unansweredRequired() {
    return coreQuestions(this.load()).filter((question) => question.required);
  }

  isReady() {
    const confirmed = this.confirmedFacts();
    return confirmed.length >= MIN_CONFIRMED_FACTS
      && confirmed.some(isEmailContact)
      && this.unansweredRequired().length === 0;
  }
}
