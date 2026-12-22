import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkApplication } from '../../src/apply/checker.mjs';
import {
  add, fakeAsk, fixDraft, fixedProof, makeFacts, makeJob, noProof, plainDraft, swap, text,
} from './fixtures.mjs';

const PASS = { pass: true, problems: [] };
const check = (draft, ask, patch = {}) => checkApplication({ job: makeJob(), draft, facts: makeFacts(), proof: noProof(), ask, ...patch });

describe('checkApplication', () => {
  it('passes an honest application after one fresh model call', async () => {
    const { ask, calls } = fakeAsk(PASS);
    const result = await check(fixDraft(), ask, { proof: fixedProof() });
    assert.deepEqual(result, { ok: true, problems: [], questions: [], draft: fixDraft(), failed: false });
    assert.equal(calls.length, 1);
    assert.match(calls[0].prompt, /only aim is to find a claim/);
    assert.deepEqual(Object.keys(calls[0].input), ['job', 'facts', 'proof', 'hasSchoolRule', 'draft']);
    assert.ok(!calls[0].input.facts.some((fact) => fact.id === 'f_guess'));
  });

  describe('catches a planted lie even when the model sees nothing wrong', () => {
    const lies = {
      'a wrong number': [swap(plainDraft(), text.PARSER, text.PARSER.replace('1,200', '9,000')), /number/],
      'a made-up job without a claim': [add(plainDraft(), 'I worked at Google.'), /no claim covers/],
      'a made-up job from an unconfirmed fact': [swap(plainDraft(), text.PARSER, 'I worked at Google.', { factIds: ['f_guess'] }), /not confirmed/],
      '"we" work told as "I"': [swap(plainDraft(), text.PARSER, 'I built a chat app used by 40 students.', { factIds: ['f_team'] }), /shared work/],
      'a fix described as merged': [swap(fixDraft(), text.FIX, 'I have a fix with a test, and it was merged.'), /not merged/, { proof: fixedProof() }],
    };
    for (const [name, [draft, why, patch]] of Object.entries(lies)) {
      it(name, async () => {
        const result = await check(draft, fakeAsk(PASS).ask, patch);
        assert.equal(result.ok, false);
        assert.ok(result.problems.some((problem) => why.test(problem.why)), JSON.stringify(result.problems));
      });
    }
  });

  it('adds what only the model can see, such as a made-up job tied to a real fact', async () => {
    const lie = 'I worked at a large bank.';
    const finding = { text: lie, why: 'The fact is about a log parser, not a job.' };
    const result = await check(swap(plainDraft(), text.PARSER, lie), fakeAsk({ pass: false, problems: [finding] }).ask);
    assert.equal(result.ok, false);
    assert.deepEqual(result.problems, [finding]);
  });

  it('is not ok when the model fails, stops or gives an unclear answer', async () => {
    const replies = [
      new Error('offline'), null, {}, { hold: 'plan_limit' }, { pass: true }, { pass: 'yes', problems: [] },
      { pass: false, problems: [] }, { pass: true, problems: [{ text: 'x' }] },
    ];
    for (const reply of replies) {
      const result = await check(plainDraft(), fakeAsk(reply).ask);
      assert.deepEqual([result.ok, result.failed, result.problems.length], [false, true, 1], JSON.stringify(reply));
      assert.match(result.problems[0].why, /could not finish/);
    }
  });

  it('is not ok when the model passes a draft but lists a problem', async () => {
    const result = await check(plainDraft(), fakeAsk({ pass: true, problems: [{ text: 'x', why: 'Not in the facts.' }] }).ask);
    assert.equal(result.ok, false);
  });

  it('takes a guessed sensitive answer out of the draft and asks the person', async () => {
    const draft = { ...plainDraft(), answers: [{ field: 'gender', label: 'Gender', value: 'Female', factIds: ['f_name'] }] };
    const { ask, calls } = fakeAsk(PASS);
    const result = await check(draft, ask);
    assert.deepEqual([result.ok, result.draft.answers, result.questions.length], [true, [], 1]);
    assert.deepEqual(calls[0].input.draft.answers, []);
    assert.equal(draft.answers.length, 1, 'the given draft is not changed');
  });
});
