import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planFill } from '../../src/forms/fill.mjs';
import { digest } from '../../src/night/journal.mjs';
import { jobQuestion } from '../../src/profile/questions.mjs';

const JOB = { id: 'ashby:lumen:1', company: 'Lumen', title: 'Intern' };
const fact = (id, kind, text, type = 'resume', quote = text) => ({ id, kind, text, source: { type, quote }, status: 'confirmed' });
const FACTS = [
  fact('f_mail', 'contact', 'Email: ada@moss.dev', 'answer', 'ada@moss.dev'),
  fact('f_git', 'link', 'Code at https://github.com/adamoss'),
  fact('f_parser', 'project', 'Built a log parser'),
  fact('f_sponsor', 'eligibility', 'Needs sponsorship to work: No', 'answer', 'No'),
];
const field = (name, label, patch = {}) => ({ field: name, label, type: 'text', required: true, options: [], ...patch });
const yesNo = { type: 'radio', options: ['Yes', 'No'] };
const plan = (fields, { facts = FACTS, answers = [], job = JOB } = {}) => planFill({ fields, facts, draft: { answers }, job });
const answered = (label, value) => fact('f_saved', 'story', `Asked: ${label} Answered: ${value}`, 'answer', value);

describe('planFill', () => {
  it('uses confirmed contact facts and links', () => {
    const { filled, questions } = plan([field('e', 'Your details: Email'), field('g', 'GitHub profile')]);
    assert.deepEqual(filled, [
      { field: 'e', label: 'Your details: Email', type: 'text', value: 'ada@moss.dev', factIds: ['f_mail'] },
      { field: 'g', label: 'GitHub profile', type: 'text', value: 'https://github.com/adamoss', factIds: ['f_git'] },
    ]);
    assert.deepEqual(questions, []);
  });

  it('asks instead of guessing', () => {
    const second = fact('f_mail2', 'contact', 'ada@school.example');
    const cases = [
      [[field('x', 'Emergency contact: Email')], FACTS],
      [[field('x', 'Email')], [...FACTS, second]],
      [[field('x', 'Email')], [{ ...FACTS[0], status: 'proposed' }]],
      [[field('x', 'Notice period')], FACTS],
    ];
    for (const [fields, facts] of cases) {
      const { filled, questions } = plan(fields, { facts });
      assert.deepEqual(filled, []);
      assert.deepEqual(questions.map(({ text, jobId, from }) => [text, jobId, from]), [[fields[0].label, JOB.id, 'job']]);
    }
    assert.deepEqual(plan([field('x', 'Notice period', { required: false })]).questions, []);
  });

  it('uses a draft answer only when it rests on confirmed facts and fits the options', () => {
    const project = field('p', 'Describe one project', { type: 'textarea' });
    const answer = { field: 'p', label: project.label, value: 'I built a log parser.', factIds: ['f_parser'] };
    assert.equal(plan([project], { answers: [answer] }).filled[0].value, 'I built a log parser.');
    for (const factIds of [[], ['f_unknown'], undefined]) {
      const { filled, questions } = plan([project], { answers: [{ ...answer, factIds }] });
      assert.deepEqual([filled.length, questions.length], [0, 1]);
    }
    const choice = field('p', 'Best project', { type: 'select-one', options: ['Log parser', 'Chat app'] });
    assert.equal(plan([choice], { answers: [{ ...answer, value: 'log parser' }] }).filled[0].value, 'Log parser');
    assert.equal(plan([choice], { answers: [answer] }).questions.length, 1);
    const many = { ...choice, type: 'checkbox' };
    assert.deepEqual(plan([many], { answers: [{ ...answer, value: 'Log parser, Chat app' }] }).filled[0].value, ['Log parser', 'Chat app']);
    assert.equal(plan([many], { answers: [{ ...answer, value: 'Log parser, Bank' }] }).questions.length, 1);
  });

  it('answers sensitive fields only from the person', () => {
    const sponsor = field('s', 'Will you need visa sponsorship?', yesNo);
    const answer = { field: 's', label: sponsor.label, value: 'No', factIds: ['f_sponsor'] };
    assert.equal(plan([sponsor], { answers: [answer] }).filled[0].value, 'No');
    assert.equal(plan([sponsor], { answers: [{ ...answer, value: 'Yes' }] }).questions.length, 1);
    assert.equal(plan([sponsor], { answers: [{ ...answer, factIds: ['f_parser'] }] }).questions.length, 1);
    assert.equal(plan([sponsor]).questions.length, 1);
    const hidden = field('d', 'Please select', { type: 'select-one', options: ['Veteran', 'Not a veteran'] });
    const guess = { field: 'd', label: hidden.label, value: 'Not a veteran', factIds: ['f_parser'] };
    assert.equal(plan([hidden], { answers: [guess] }).questions.length, 1);
    const optional = plan([{ ...hidden, required: false }], { answers: [guess] });
    assert.deepEqual([optional.filled, optional.questions], [[], []]);
  });

  it('reuses a saved answer to the same question, but not one tied to another company', () => {
    const start = field('n', 'Notice period');
    assert.equal(plan([start], { facts: [answered('Notice period', 'Two weeks')] }).filled[0].value, 'Two weeks');
    const before = field('b', 'Have you worked for us before?', yesNo);
    const saved = answered(before.label, 'No');
    assert.equal(plan([before], { facts: [saved] }).questions.length, 1);
    const { id } = jobQuestion({ ...before, name: 'b' }, JOB);
    const here = { ...saved, id: `f_${digest({ questionId: id })}` };
    assert.equal(plan([before], { facts: [here] }).filled[0].value, 'No');
  });

  it('leaves consent, signatures, human checks and other files to the person', () => {
    const fields = [
      field('c', 'I certify that this is true', { type: 'checkbox' }),
      field('t', 'Do you accept the terms?', yesNo),
      field('o', 'Declaration', { type: 'radio', options: ['I agree', 'I do not'] }),
      field('s', 'Signature'),
      field('h', 'Enter the captcha'),
      field('l', 'Cover letter', { type: 'file' }),
      field('d', 'Team', { type: 'custom' }),
    ];
    const answers = fields.map(({ field: name, label }) => ({ field: name, label, value: 'Yes', factIds: ['f_parser'] }));
    const result = plan(fields, { answers });
    assert.deepEqual([result.filled, result.questions], [[], []]);
    assert.deepEqual(result.left.map((item) => item.field), ['c', 't', 'o', 's', 'h', 'l', 'd']);
  });

  it('works without a draft or a job', () => {
    const { filled, questions } = planFill({ fields: [field('r', 'Resume/CV', { type: 'file' }), field('q', '')], facts: [], draft: null });
    assert.deepEqual(filled.map((item) => item.value), ['resume']);
    assert.equal(questions[0].text, 'q');
  });
});
