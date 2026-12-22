import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { coreQuestions, jobQuestion, resumeQuestions } from '../../src/profile/questions.mjs';

const fact = (id, patch = {}) => ({
  id, kind: 'project', text: 'Built a simulation', source: { type: 'resume', quote: 'Built a simulation' }, status: 'confirmed', ...patch,
});
const ids = (questions) => questions.map((question) => question.id);

describe('coreQuestions', () => {
  it('asks everything in SPEC 3.1 of a new person, with a reason for each', () => {
    const questions = coreQuestions({ facts: [], answers: [] });
    assert.deepEqual(ids(questions), [
      'q_contact', 'q_grade', 'q_age', 'q_country', 'q_sponsorship', 'q_location', 'q_remote', 'q_dates', 'q_hours',
      'q_paid', 'q_fields', 'q_fields_refused', 'q_links', 'q_proud', 'q_never_mention',
    ]);
    for (const question of questions) {
      assert.deepEqual(Object.keys(question), ['id', 'text', 'why', 'kind', 'options', 'required', 'from', 'jobId']);
      assert.ok(question.text && question.why);
      assert.equal(question.from, 'core');
    }
    assert.deepEqual(questions[2].options, ['Under 16', '16 to 17', '18 or older']);
  });

  it('leaves out answered questions, and asks again when the fact is rejected', () => {
    const answers = [{ questionId: 'q_age', value: '18 or older', factId: 'f_1' }];
    const asks = (status) => ids(coreQuestions({ facts: [fact('f_1', { kind: 'eligibility', status })], answers })).includes('q_age');
    assert.equal(asks('confirmed'), false);
    assert.equal(asks('rejected'), true);
  });

  it('asks for an email address only when the resume has none', () => {
    const asks = (text, status) => ids(coreQuestions({ facts: [fact('f_1', { kind: 'contact', text, status })], answers: [] })).includes('q_contact');
    assert.equal(asks('ada@example.com', 'proposed'), false);
    assert.equal(asks('ada@example.com', 'rejected'), true);
    assert.equal(asks('Ada Example', 'confirmed'), true);
  });

  it('does not let a caller change the shared options', () => {
    coreQuestions({}).find((question) => question.id === 'q_age').options.push('Other');
    assert.equal(coreQuestions({}).find((question) => question.id === 'q_age').options.length, 3);
  });
});

describe('resumeQuestions', () => {
  const reply = (...questions) => async () => ({ questions });
  const about = (text, factId = 'f_1') => ({ factId, text, why: 'It shows your own work.' });

  it('keeps at most 4 questions, each tied to its fact', async () => {
    const ask = reply(...[1, 2, 3, 4, 5].map((n) => about(`Which part ${n} did you write?`)));
    const questions = await resumeQuestions({ facts: [fact('f_1')], ask });
    assert.equal(questions.length, 4);
    assert.equal(new Set(ids(questions)).size, 4);
    assert.ok(questions.every((question) => question.factId === 'f_1' && question.from === 'resume' && !question.required));
  });

  it('drops unknown facts, repeats of core questions, repeats of each other and empty text', async () => {
    const ask = reply(
      about('Who used it?', 'f_missing'),
      about('Do you need visa sponsorship?'),
      about('What are you most proud of?'),
      about('How many hours a week can you work?'),
      about(' '),
      null,
      about('Who used the simulation?'),
      about('who used the simulation'),
    );
    const questions = await resumeQuestions({ facts: [fact('f_1')], ask });
    assert.deepEqual(questions.map((question) => question.text), ['Who used the simulation?']);
  });

  it('keeps real follow-ups that share words with a core question', async () => {
    const ask = reply(about('What kind of work did you do on the simulation?'), about('How many hours per week did the tool save?'));
    const questions = await resumeQuestions({ facts: [fact('f_1')], ask });
    assert.equal(questions.length, 2);
  });

  it('sends no contact details or rejected facts, and skips the call when nothing is left', async () => {
    const hidden = [fact('f_2', { kind: 'contact', text: 'ada@example.com' }), fact('f_3', { status: 'rejected' })];
    let sent = null;
    const ask = async (prompt, input) => {
      sent = input;
      return { questions: [] };
    };
    assert.deepEqual(await resumeQuestions({ facts: hidden, ask }), []);
    assert.equal(sent, null);
    await resumeQuestions({ facts: [fact('f_1'), ...hidden], ask });
    assert.deepEqual(ids(sent.facts), ['f_1']);
  });

  it('reports a reply without a list', async () => {
    await assert.rejects(resumeQuestions({ facts: [fact('f_1')], ask: async () => ({}) }), /did not return a list/);
  });
});

describe('jobQuestion', () => {
  const job = { id: 'ashby:exa:1', company: 'Exa', title: 'Intern' };

  it('turns a form field into a question for that job', () => {
    const question = jobQuestion({ name: 'team', label: 'Which team?', type: 'select', options: ['Web', { label: 'Search', value: 's' }], required: true }, job);
    assert.equal(question.kind, 'choice');
    assert.deepEqual(question.options, ['Web', 'Search']);
    assert.equal(question.jobId, job.id);
    assert.equal(question.from, 'job');
    assert.match(question.why, /Exa/);
  });

  it('has a stable id per job and field', () => {
    const field = { name: 'why', label: 'Why us?' };
    assert.equal(jobQuestion(field, job).id, jobQuestion({ ...field }, job).id);
    assert.notEqual(jobQuestion(field, job).id, jobQuestion(field, { ...job, id: 'other' }).id);
  });

  it('picks the kind from the field type and falls back to text', () => {
    const kind = (type, options) => jobQuestion({ label: 'X', type, options }, job).kind;
    assert.equal(kind('checkbox', ['a', 'b']), 'multi');
    assert.equal(kind('checkbox'), 'yesno');
    assert.equal(kind('select', []), 'text');
    assert.equal(kind('textarea'), 'text');
  });

  it('refuses a field with no label or name', () => {
    assert.throws(() => jobQuestion({ type: 'text' }, job), /no label or name/);
  });
});
