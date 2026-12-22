import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ProfileStore } from '../../src/profile/profile.mjs';

const newStore = () => new ProfileStore({
  home: path.join(mkdtempSync(path.join(tmpdir(), 'vesper-profile-')), 'home'),
  now: () => new Date('2026-12-22T01:02:03.000Z'),
});
const fact = (id, text = 'Built a simulation', kind = 'project') => ({
  id, kind, text, source: { type: 'resume', quote: text }, status: 'proposed',
});
const mode = (file) => statSync(file).mode & 0o777;

const REQUIRED = {
  q_grade: 'Grade 12',
  q_age: '16 to 17',
  q_country: 'India',
  q_sponsorship: false,
  q_location: 'Pune',
  q_remote: 'Either is fine',
  q_dates: 'June to August 2027',
  q_hours: 20,
  q_paid: 'Paid only',
  q_fields: 'Web apps',
  q_proud: 'A tide simulation. I wrote the solver.',
};

function answerRequired(store) {
  for (const [id, value] of Object.entries(REQUIRED)) store.answer(id, value);
}

describe('ProfileStore facts', () => {
  it('starts empty and keeps facts across restarts in private files', () => {
    const store = newStore();
    assert.deepEqual(store.load(), { version: 1, facts: [], answers: [], updatedAt: null });
    store.addFacts([fact('f_1')]);
    assert.deepEqual(new ProfileStore({ home: store.home }).load().facts, [fact('f_1')]);
    assert.equal(store.load().updatedAt, '2026-12-22T01:02:03.000Z');
    assert.equal(mode(store.home), 0o700);
    assert.equal(mode(store.file), 0o600);
  });

  it('closes a folder that was open to others', () => {
    const store = newStore();
    mkdirSync(store.home, { mode: 0o755 });
    store.addFacts([fact('f_1')]);
    assert.equal(mode(store.home), 0o700);
    assert.equal(mode(store.file), 0o600);
  });

  it('adds facts as proposed and keeps earlier decisions when a resume is read again', () => {
    const store = newStore();
    assert.equal(store.addFacts([{ ...fact('f_1'), status: 'confirmed' }])[0].status, 'proposed');
    store.setFact('f_1', { status: 'rejected' });
    assert.deepEqual(store.addFacts([fact('f_1')]), []);
    assert.equal(store.load().facts[0].status, 'rejected');
  });

  it('makes the person the source when they edit the text', () => {
    const store = newStore();
    store.addFacts([fact('f_1')]);
    store.setFact('f_1', { status: 'confirmed' });
    assert.equal(store.confirmedFacts()[0].source.type, 'resume');
    store.setFact('f_1', { text: 'Built a simulation' });
    assert.equal(store.confirmedFacts()[0].source.type, 'resume');
    const edited = store.setFact('f_1', { text: 'Built half of a simulation' });
    assert.deepEqual(edited, {
      id: 'f_1', kind: 'project', text: 'Built half of a simulation', source: { type: 'answer', quote: 'Built half of a simulation' }, status: 'confirmed',
    });
  });

  it('refuses bad changes and saves nothing', () => {
    const store = newStore();
    store.addFacts([fact('f_1')]);
    const before = readFileSync(store.file, 'utf8');
    assert.throws(() => store.setFact('f_9', { status: 'confirmed' }), { code: 'unknown_fact' });
    assert.throws(() => store.setFact('f_1', { status: 'sure' }), { code: 'bad_fact' });
    assert.throws(() => store.setFact('f_1', {}), { code: 'bad_fact' });
    assert.throws(() => store.setFact('f_1', { text: '  ' }), { code: 'empty' });
    assert.throws(() => store.addFacts([fact('f_2'), { id: 'f_3' }]), { code: 'bad_fact' });
    assert.equal(readFileSync(store.file, 'utf8'), before);
  });

  it('reports a damaged file and leaves it alone', () => {
    const store = newStore();
    store.addFacts([fact('f_1')]);
    for (const text of ['{"facts": [', '{"version": 9, "facts": [], "answers": []}', 'null']) {
      writeFileSync(store.file, text);
      assert.throws(() => store.addFacts([fact('f_2')]), { code: 'damaged' });
      assert.equal(readFileSync(store.file, 'utf8'), text);
    }
  });
});

describe('ProfileStore answers', () => {
  it('turns an answer into a confirmed fact of the right kind', () => {
    const store = newStore();
    const saved = store.answer('q_age', '18 OR older');
    assert.equal(saved.kind, 'eligibility');
    assert.equal(saved.text, 'Age range: 18 or older');
    assert.deepEqual(saved.source, { type: 'answer', quote: '18 or older' });
    assert.deepEqual(store.confirmedFacts(), [saved]);
    assert.equal(store.answer('q_links', 'https://example.com').kind, 'link');
    assert.equal(store.answer('q_proud', 'A game').kind, 'story');
    assert.equal(store.answer('q_paid', 'Paid only').kind, 'preference');
  });

  it('replaces the earlier answer and fact', () => {
    const store = newStore();
    store.answer('q_grade', 'Grade 11');
    store.answer('q_grade', 'Grade 12');
    const { facts, answers } = store.load();
    assert.equal(facts.length, 1);
    assert.equal(answers.length, 1);
    assert.equal(answers[0].value, 'Grade 12');
    assert.equal(answers[0].factId, facts[0].id);
  });

  it('refuses empty answers, unknown options, bad email addresses and unknown questions', () => {
    const store = newStore();
    for (const value of ['', ' \n', null, undefined, [], [' '], {}]) {
      assert.throws(() => store.answer('q_grade', value), { code: 'empty' });
    }
    assert.throws(() => store.answer('q_age', 'old enough'), { code: 'bad_answer' });
    assert.throws(() => store.answer('q_contact', 'ask me'), { code: 'bad_answer' });
    assert.throws(() => store.answer('q_other', 'yes'), { code: 'unknown_question' });
    assert.deepEqual(store.load().facts, []);
  });

  it('keeps the question with a follow-up or form answer', () => {
    const store = newStore();
    const followUp = store.answer('q_resume_1', 'The solver', 'Which part did you write?');
    assert.equal(followUp.kind, 'story');
    assert.equal(followUp.text, 'Asked: Which part did you write? Answered: The solver');
    assert.equal(store.answer('q_job_1', true, 'Are you legally authorized to work in India?').kind, 'eligibility');
    assert.equal(store.answer('q_job_2', ['Web', 'Search'], 'Which teams?').source.quote, 'Web, Search');
  });

  it('changes the saved answer when its fact is edited', () => {
    const store = newStore();
    const { id } = store.answer('q_age', '18 or older');
    assert.equal(store.setFact(id, { text: 'Age range: 16 to 17' }).text, 'Age range: 16 to 17');
    assert.equal(store.load().answers[0].value, '16 to 17');
    assert.throws(() => store.setFact(id, { text: 'Age range: 40' }), { code: 'bad_answer' });
    assert.equal(store.confirmedFacts().length, 1);
  });
});

describe('ProfileStore readiness', () => {
  it('is ready only with required answers and a confirmed email address', () => {
    const store = newStore();
    store.addFacts([fact('f_mail', 'ada@example.com', 'contact')]);
    assert.equal(store.unansweredRequired().length, Object.keys(REQUIRED).length);
    answerRequired(store);
    assert.deepEqual(store.unansweredRequired(), []);
    assert.equal(store.isReady(), false);
    store.setFact('f_mail', { status: 'confirmed' });
    assert.equal(store.isReady(), true);
  });

  it('stops being ready when a required answer is taken back', () => {
    const store = newStore();
    store.answer('q_contact', 'ada@example.com');
    answerRequired(store);
    assert.equal(store.isReady(), true);
    const age = store.confirmedFacts().find((item) => item.text.startsWith('Age range'));
    store.setFact(age.id, { status: 'rejected' });
    assert.equal(store.isReady(), false);
    assert.deepEqual(store.unansweredRequired().map((question) => question.id), ['q_age']);
  });
});
