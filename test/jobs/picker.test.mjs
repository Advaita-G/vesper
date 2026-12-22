import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pickJobs, verifyQuote } from '../../src/jobs/picker.mjs';

const POST = 'You will build tools in Python.\nWe expect fluent   French.';
const job = (slug, number = 1, extra = {}) => ({
  id: `ashby:${slug}:${number}`, company: slug, slug, board: 'ashby', title: 'Software Intern', location: 'Paris', remote: false, description: POST, seenAt: '2026-12-22T00:00:00.000Z', ...extra,
});
const fact = (id, kind, text, status = 'confirmed') => ({ id, kind, text, status, source: { type: 'resume', quote: text } });
const profile = {
  facts: [fact('f_py', 'skill', 'Python'), fact('f_mail', 'contact', 'a@example.com'), fact('f_no', 'skill', 'Rust', 'proposed'), fact('f_age', 'eligibility', 'Age range: 16 to 17')],
  answers: [],
};
const companies = [{ slug: 'withgit', github: 'org' }, { slug: 'plain', github: null }];

const good = { text: 'You know Python.', quote: 'You will build tools in Python.', factIds: ['f_py'] };
const finalist = (jobId, score = 70, reasons = [good]) => ({ jobId, fit: 'finalist', score, reasons, unknowns: [] });
const rejected = (jobId, reason) => ({ jobId, fit: 'turned_down', score: 0, reasons: [reason], unknowns: [] });

/** A model that answers every job with decide(job input). */
const model = (decide) => async (_prompt, { jobs }) => ({ decisions: jobs.map(decide) });
const pick = (jobs, ask, extra = {}) => pickJobs({ jobs, profile, ask, maxFinalists: 10, companies, prompt: 'PROMPT', ...extra });
const ids = (entries) => entries.map((entry) => entry.job.id);

describe('verifyQuote', () => {
  it('ignores whitespace differences only', () => {
    assert.equal(verifyQuote('expect fluent\nFrench', POST), true);
    assert.equal(verifyQuote('expect fluent Spanish', POST), false);
    assert.equal(verifyQuote('EXPECT fluent French', POST), false);
  });

  it('refuses empty, tiny and cut quotes', () => {
    for (const quote of ['', '  ', 'a', null, undefined, 4]) assert.equal(verifyQuote(quote, POST), false);
    assert.equal(verifyQuote('paid role', 'An unpaid role'), false);
    assert.equal(verifyQuote('paid role', 'An unpaid role, not a paid role.'), true);
  });
});

describe('pickJobs', () => {
  it('runs the rules first and asks about the rest in small batches, with posts only in the input', async () => {
    const calls = [];
    const ask = async (prompt, input) => {
      calls.push({ prompt, input });
      return { decisions: input.jobs.map(({ id }) => finalist(id)) };
    };
    const minor = job('strict', 1, { description: 'You must be 18 or older.' });
    const result = await pick([minor, ...[1, 2, 3, 4, 5].map((n) => job(`c${n}`))], ask);
    assert.deepEqual(calls.map(({ input }) => input.jobs.length), [4, 1]);
    assert.equal(calls[0].prompt, 'PROMPT');
    assert.equal(calls[0].input.jobs[0].description, POST);
    assert.deepEqual(calls[0].input.facts.map(({ id }) => id), ['f_py', 'f_age']);
    assert.deepEqual(ids(result.turnedDown), [minor.id]);
    assert.equal(result.turnedDown[0].decision.reasons[0].quote, 'You must be 18 or older.');
    assert.equal(result.finalists.length, 5);
    assert.deepEqual(result.finalists[0].decision, { fit: 'finalist', reasons: [good], unknowns: [], score: 70 });
  });

  it('accepts a rejection with a real quote', async () => {
    const reason = { text: 'French is needed.', quote: 'We expect fluent French.', factIds: [] };
    const result = await pick([job('a')], model(({ id }) => rejected(id, reason)));
    assert.deepEqual(result.turnedDown[0].decision, { fit: 'turned_down', reasons: [reason], unknowns: [], score: 0 });
  });

  const badReasons = [
    ['an invented quote', { ...good, quote: 'Ten years of French' }],
    ['no quote', { text: 'No.', factIds: [] }],
    ['an unknown fact', { ...good, factIds: ['f_made_up'] }],
    ['an unconfirmed fact', { ...good, factIds: ['f_no'] }],
    ['no text', { ...good, text: ' ' }],
  ];
  for (const [name, reason] of badReasons) {
    it(`turns an answer with ${name} into unknown`, async () => {
      for (const decide of [({ id }) => rejected(id, reason), ({ id }) => finalist(id, 90, [reason])]) {
        const result = await pick([job('a')], model(decide));
        assert.deepEqual([result.turnedDown, result.finalists], [[], []]);
        assert.equal(result.unknown[0].decision.fit, 'unknown');
        assert.equal(result.problems.length, 1);
      }
    });
  }

  it('turns bad scores, bad verdicts, missing and repeated answers into unknown', async () => {
    const replies = {
      s: [{ ...finalist('ashby:s:1'), score: '90' }], v: [{ ...finalist('ashby:v:1'), fit: 'maybe' }], m: [], r: [finalist('ashby:r:1'), finalist('ashby:r:1')],
    };
    const ask = async (_prompt, { jobs }) => ({ decisions: [null, ...jobs.flatMap(({ company }) => replies[company])] });
    const result = await pick(Object.keys(replies).map((slug) => job(slug)), ask);
    assert.equal(result.unknown.length, 4);
    assert.equal(result.finalists.length, 0);
  });

  it('keeps going after a failed batch and stops asking when the plan limit is hit', async () => {
    const jobs = Array.from({ length: 9 }, (_, n) => job(`c${n}`));
    let calls = 0;
    const flaky = async (prompt, input) => {
      calls += 1;
      if (calls === 1) throw new Error('timed out');
      return model(({ id }) => finalist(id))(prompt, input);
    };
    const afterFailure = await pick(jobs, flaky);
    assert.deepEqual([calls, afterFailure.unknown.length, afterFailure.finalists.length], [3, 4, 5]);

    for (const stop of [async () => ({ hold: 'budget_spent' }), async () => { throw Object.assign(new Error('limit'), { kind: 'plan_limit' }); }]) {
      let asked = 0;
      const result = await pick(jobs, async () => { asked += 1; return stop(); });
      assert.equal(asked, 1);
      assert.equal(result.unknown.length, 9);
    }
  });

  it('holds a good job that needs an answer first, with its score', async () => {
    const post = job('a', 1, { description: `${POST}\nThis position is unpaid.` });
    const result = await pick([post], model(({ id }) => finalist(id, 88)));
    assert.equal(result.finalists.length, 0);
    const [{ decision }] = result.unknown;
    assert.deepEqual([decision.fit, decision.score, decision.unknowns[0].id], ['unknown', 88, 'q_paid']);
  });

  it('keeps the model\'s own questions in the Question shape', async () => {
    const unknowns = [{ text: 'Do you speak French?', why: 'Asked.', kind: 'yesno' }, { why: 'no text' }];
    const result = await pick([job('a')], model(({ id }) => ({ ...finalist(id), unknowns })));
    const [question, ...others] = result.finalists[0].decision.unknowns;
    assert.equal(others.length, 0);
    assert.match(question.id, /^q_[a-f\d]+$/);
    assert.deepEqual([question.kind, question.from, question.jobId, question.required], ['yesno', 'job', 'ashby:a:1', false]);
  });

  it('ranks by score, then a github org, with at most 2 roles per company', async () => {
    const scores = { 'ashby:plain:1': 80, 'ashby:withgit:1': 80, 'ashby:big:1': 95, 'ashby:big:2': 94, 'ashby:big:3': 93 };
    const jobs = [job('plain'), job('big', 1), job('big', 2), job('big', 3), job('withgit'), job('withgit')];
    const result = await pick(jobs, model(({ id }) => finalist(id, scores[id])), { maxFinalists: 3 });
    assert.deepEqual(ids(result.finalists), ['ashby:big:1', 'ashby:big:2', 'ashby:withgit:1']);
    assert.deepEqual(ids(result.notChosen), ['ashby:big:3', 'ashby:plain:1']);
    assert.match(result.notChosen[0].why, /better roles/);
  });

  it('uses the real prompt and company list by default and refuses a bad limit', async () => {
    const result = await pickJobs({ jobs: [job('modal')], profile, maxFinalists: 1, ask: async (prompt, { jobs }) => {
      assert.match(prompt, /turned_down/);
      return { decisions: [finalist(jobs[0].id)] };
    } });
    assert.equal(result.finalists.length, 1);
    await assert.rejects(pick([], model(() => null), { maxFinalists: -1 }), RangeError);
  });
});
