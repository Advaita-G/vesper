import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formProblems, writeApplication } from '../../src/apply/writer.mjs';
import {
  fakeAsk, fixDraft, fixedProof, makeFacts, makeJob, noProof, plainDraft, text,
} from './fixtures.mjs';

const write = (ask, patch = {}) => writeApplication({ job: makeJob(), facts: makeFacts(), proof: noProof(), fields: [], ask, ...patch });
const reasons = (draft, patch = {}) => formProblems({ draft, job: makeJob(), facts: makeFacts(), proof: noProof(), ...patch })
  .map(({ why }) => why).join('\n');
const withEmail = (patch) => ({ ...plainDraft(), email: { ...plainDraft().email, ...patch } });

describe('writeApplication', () => {
  it('returns the Draft shape after one call and sends only confirmed facts', async () => {
    const { ask, calls } = fakeAsk(plainDraft());
    assert.deepEqual(await write(ask), plainDraft());
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].prompt.includes('Lumen'), 'text from the post stays out of the instructions');
    assert.ok(!calls[0].input.facts.some((fact) => fact.id === 'f_guess'));
    assert.deepEqual(calls[0].input.proof, { status: 'none' });
    assert.equal(calls[0].input.hasSchoolRule, true);
  });

  it('writes from a finished fix and hides one that failed a check', async () => {
    const good = fakeAsk(fixDraft());
    assert.deepEqual(await write(good.ask, { proof: fixedProof() }), fixDraft());
    assert.equal(good.calls[0].input.proof.title, 'Empty lines end the import');
    const failed = fakeAsk(plainDraft());
    await write(failed.ask, { proof: { ...fixedProof(), checks: [{ name: 'sonar', ok: false }] } });
    assert.deepEqual(failed.calls[0].input.proof, { status: 'none' });
  });

  it('gives the findings of the Checker to the model', async () => {
    const problems = [{ text: '500', why: 'This number is not in a cited fact.' }];
    const { ask, calls } = fakeAsk(plainDraft());
    await write(ask, { problems });
    assert.deepEqual(calls[0].input.problems, problems);
  });

  it('repairs a wrong form once and then hands over what it has', async () => {
    const long = withEmail({ subject: `Software Engineering Intern ${'x'.repeat(40)}` });
    const repaired = fakeAsk(long, plainDraft());
    assert.deepEqual(await write(repaired.ask), plainDraft());
    assert.match(repaired.calls[1].input.problems[0].why, /stay under 60/);
    assert.equal(repaired.calls[1].input.previousDraft.email.subject, long.email.subject);
    const stuck = fakeAsk(long);
    assert.equal((await write(stuck.ask)).email.subject, long.email.subject);
    assert.equal(stuck.calls.length, 2);
  });

  it('drops a recipient the post does not name', async () => {
    const { ask } = fakeAsk(withEmail({ to: 'ceo@lumen.dev' }));
    assert.equal((await write(ask)).email.to, null);
  });

  it('gives every field one answer, with exact options and empty text for the unknown', async () => {
    const fields = [
      { name: 'visa', label: 'Need sponsorship?', type: 'select', options: ['Yes', 'No'] },
      { id: 'start', label: 'Start', type: 'select', options: [{ label: 'Summer', value: 's' }] },
      { name: 'why', label: 'Why us?' },
      { name: 'resume', label: 'Resume', type: 'file' },
    ];
    const answers = [
      { field: 'visa', label: '', value: 'no', factIds: ['f_sponsor'] },
      { field: 'start', label: '', value: 'Winter', factIds: ['f_school'] },
      { field: 'invented', label: '', value: 'x', factIds: [] },
    ];
    const { ask, calls } = fakeAsk({ ...plainDraft(), answers });
    assert.deepEqual((await write(ask, { fields })).answers, [
      { field: 'visa', label: 'Need sponsorship?', value: 'No', factIds: ['f_sponsor'] },
      { field: 'start', label: 'Start', value: '', factIds: [] },
      { field: 'why', label: 'Why us?', value: '', factIds: [] },
    ]);
    assert.deepEqual(calls[0].input.fields.map((field) => field.field), ['visa', 'start', 'why']);
  });

  it('fails clearly on a hold, a broken reply and a failed call', async () => {
    await assert.rejects(write(fakeAsk({ hold: 'plan_limit' }).ask), { name: 'WriterError', code: 'held' });
    const broken = [null, {}, { ...plainDraft(), email: { subject: 'Hi' } }, { ...plainDraft(), claims: [{ text: 'x' }] }, { ...plainDraft(), claims: [null] }];
    for (const reply of broken) await assert.rejects(write(fakeAsk(reply).ask), { name: 'WriterError', code: 'bad_reply' });
    await assert.rejects(write(fakeAsk(new Error('offline')).ask), /offline/);
  });
});

describe('formProblems', () => {
  it('finds nothing in good drafts', () => {
    assert.equal(reasons(plainDraft()), '');
    assert.equal(reasons(fixDraft(), { proof: fixedProof() }), '');
  });

  it('checks the subject, the length, em dashes, Markdown and filler', () => {
    const { body } = plainDraft().email;
    assert.match(reasons(withEmail({ subject: 'Hello there' })), /name the role/);
    assert.match(reasons(withEmail({ body: 'Too short.' })), /The body has 2 words/);
    assert.match(reasons(withEmail({ body: `${body} ${'word '.repeat(80)}` })), /It must have 90 to 150/);
    assert.match(reasons(withEmail({ body: `${body} \u2014` })), /em dash/);
    assert.match(reasons(withEmail({ body: `${body} **bold**` })), /plain text/);
    for (const filler of ['I am passionate.', 'I hope this finds you well.', 'A perfect fit.']) {
      assert.match(reasons(withEmail({ body: `${body} ${filler}` })), /filler/);
    }
  });

  it('does not let a letter claim a file that is not sent', () => {
    const { body } = plainDraft().email;
    assert.match(reasons(withEmail({ body: `${body} The fix and a test are attached.` })), /Nothing else is attached/);
    assert.doesNotMatch(reasons(withEmail({ body: `${body} My résumé is attached.` })), /Nothing else is attached/);
  });

  it('wants the bug first when there is a fix', () => {
    const late = fixDraft();
    late.email.body = late.email.body.replace(`${text.BUG} ${text.FIX}`, text.PARSER);
    const found = reasons(late, { proof: fixedProof() });
    assert.match(found, /must open with the bug/);
    assert.match(found, /a fix with a test/);
  });

  it('wants the school level only when the post has a rule and a fact exists', () => {
    const silent = plainDraft();
    silent.claims = silent.claims.filter((claim) => !claim.factIds.includes('f_school'));
    assert.match(reasons(silent), /school level/);
    assert.equal(reasons(silent, { job: makeJob({ description: 'Work on our pipeline.' }) }), '');
    assert.equal(reasons(silent, { facts: makeFacts().filter((fact) => fact.kind !== 'education') }), '');
  });
});
