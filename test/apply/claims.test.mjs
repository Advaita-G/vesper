import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkClaims, sortAnswers } from '../../src/apply/claims.mjs';
import {
  add, fixDraft, fixedProof, makeFacts, makeJob, noProof, plainDraft, swap, text,
} from './fixtures.mjs';

const check = (draft, patch = {}) => checkClaims({ draft, facts: makeFacts(), proof: noProof(), job: makeJob(), ...patch });
const problemsOf = (draft, patch) => check(draft, patch).problems;
const reasons = (draft, patch) => problemsOf(draft, patch).map(({ why }) => why).join('\n');
const withAnswers = (...answers) => ({ ...plainDraft(), answers });
const sponsor = (patch = {}) => ({ field: 'visa', label: 'Do you need visa sponsorship?', value: 'No', factIds: ['f_sponsor'], ...patch });

describe('checkClaims on claims', () => {
  it('passes honest drafts with and without a fix', () => {
    assert.deepEqual(check(plainDraft()), { problems: [], questions: [] });
    assert.deepEqual(check(fixDraft(), { proof: fixedProof() }), { problems: [], questions: [] });
  });

  it('refuses a claim whose words are not in the draft', () => {
    const draft = plainDraft();
    draft.claims.push({ text: 'I wrote a compiler.', factIds: ['f_parser'], proof: false });
    assert.match(reasons(draft), /not in the email/);
  });

  it('refuses unconfirmed facts, unknown facts and claims with no fact', () => {
    for (const factIds of [['f_guess'], ['f_nothing']]) {
      assert.match(reasons(swap(plainDraft(), text.PARSER, text.PARSER, { factIds })), /not confirmed/);
    }
    assert.match(reasons(swap(plainDraft(), text.PARSER, text.PARSER, { factIds: [] })), /names no fact/);
  });

  it('refuses a claim that leans on a fix that does not exist or did not pass', () => {
    const failed = { ...fixedProof(), checks: [{ name: 'review', ok: false, detail: '' }] };
    for (const proof of [noProof(), failed, null]) assert.match(reasons(fixDraft(), { proof }), /no finished fix/);
  });

  it('refuses a claim about the person that names only the fix as proof', () => {
    const draft = add(fixDraft(), 'I won a national award.');
    draft.claims.push({ text: 'I won a national award.', factIds: [], proof: true });
    assert.match(reasons(draft, { proof: fixedProof() }), /cannot prove/);
  });

  it('refuses shared work told as the work of one person', () => {
    const lie = 'I built a chat app used by 40 students.';
    assert.match(reasons(swap(plainDraft(), text.PARSER, lie, { factIds: ['f_team'] })), /shared work/);
    const honest = 'We built a chat app used by 40 students.';
    assert.deepEqual(problemsOf(swap(plainDraft(), text.PARSER, honest, { factIds: ['f_team'] })), []);
  });
});

describe('checkClaims on details', () => {
  const flagged = (sentence, patch) => problemsOf(add(plainDraft(), sentence), patch).map((problem) => problem.text);

  it('refuses numbers, years, months, links and addresses with no source', () => {
    assert.deepEqual(flagged('It has 500 users.'), ['500']);
    assert.deepEqual(flagged('It has forty users.'), ['forty']);
    assert.deepEqual(flagged('It began in March 2019.'), ['2019', 'March']);
    assert.deepEqual(flagged('See https://github.com/ada/fake for more.'), ['https://github.com/ada/fake']);
    assert.deepEqual(flagged('Write to boss@lumen.dev today.'), ['boss@lumen.dev']);
  });

  it('accepts the same detail in another form', () => {
    assert.deepEqual(flagged('It reads 1200 files, or 1.2k.'), []);
    assert.deepEqual(flagged('See jobs.example.com/lumen/1.'), []);
    assert.deepEqual(flagged('That may help the team.'), []);
  });

  it('does not take a source from uncited facts or from the time the job was seen', () => {
    assert.deepEqual(flagged('It has 40 users.'), ['40']);
    assert.deepEqual(flagged('It was December 2026.'), ['2026', 'December']);
  });

  it('reads the proof, but not positions in its diff', () => {
    const texts = (sentence) => problemsOf(add(fixDraft(), sentence), { proof: fixedProof() }).map((problem) => problem.text);
    assert.deepEqual(texts('All 312 tests pass. See https://github.com/lumen/pipe.'), []);
    assert.deepEqual(texts('All 90 tests pass.'), ['90']);
  });

  it('refuses a recipient the post does not name', () => {
    const draft = plainDraft();
    draft.email.to = 'ada@moss.dev';
    assert.match(reasons(draft), /does not publish/);
  });
});

describe('checkClaims on sentences about the person', () => {
  const isCaught = (sentence) => problemsOf(add(plainDraft(), sentence)).some((problem) => problem.text === sentence);

  it('refuses a sentence no claim covers', () => {
    for (const sentence of ['I worked at a large bank.', 'My compiler won a prize.', 'We ran a company.', "I've led teams."]) {
      assert.ok(isCaught(sentence), sentence);
    }
  });

  it('refuses a claim that covers only half of its sentence', () => {
    const draft = swap(plainDraft(), text.PARSER, `${text.PARSER.slice(0, -1)} and won a prize.`);
    draft.claims[0].text = text.PARSER.slice(0, -1);
    assert.match(reasons(draft), /covers in full/);
  });

  it('allows requests, but not a statement hidden in one', () => {
    for (const sentence of ['Could we talk next week?', 'I would like to join the team.', 'Please read my resume.', "I'd be glad to show the code."]) {
      assert.ok(!isCaught(sentence), sentence);
    }
    for (const sentence of ['Could we talk about how I ran a bank?', 'Thanks to my years at a bank, this is easy.']) assert.ok(isCaught(sentence), sentence);
  });

  it('refuses a signature line with no claim', () => {
    const draft = plainDraft();
    draft.email.body += '\nLead engineer';
    assert.deepEqual(problemsOf(draft).map((problem) => problem.text), ['Lead engineer']);
  });
});

describe('checkClaims on the fix', () => {
  it('refuses a fix told as merged, reported or accepted', () => {
    for (const lie of ['The fix was merged.', 'It has been accepted.', 'The bug is reported.']) {
      assert.match(reasons(add(fixDraft(), lie), { proof: fixedProof() }), /only ready on a branch/, lie);
    }
    assert.deepEqual(problemsOf(add(fixDraft(), 'The fix is not merged.'), { proof: fixedProof() }), []);
  });

  it('refuses any bug when there is no fix', () => {
    assert.match(reasons(add(plainDraft(), 'The importer has a bug.')), /must not mention a bug/);
  });
});

describe('sensitive form fields', () => {
  it('keeps an explicit answer from the person', () => {
    assert.deepEqual(check(withAnswers(sponsor())), { problems: [], questions: [] });
  });

  it('turns every other sensitive answer into a question and removes it', () => {
    const wrong = [
      sponsor({ value: 'Yes' }),
      sponsor({ factIds: [] }),
      sponsor({ factIds: ['f_age'] }),
      sponsor({ label: 'Can you work without sponsorship?' }),
      sponsor({ field: 'workAuth', label: 'Are you authorized to work in the US?' }),
      { field: 'date_of_birth', label: '', value: '18 or older', factIds: ['f_age'] },
      ...['Gender', 'Race or ethnicity', 'Disability status', 'Veteran status', 'Have you been convicted of a crime?', 'Salary history']
        .map((label) => ({ field: 'x', label, value: 'No', factIds: ['f_sponsor'] })),
    ];
    for (const answer of wrong) {
      const draft = withAnswers(answer);
      const { problems, questions } = check(draft);
      assert.equal(questions.length, 1, answer.label);
      assert.deepEqual([questions[0].from, questions[0].jobId], ['job', 'ashby:exa:1']);
      assert.deepEqual(problems, []);
      assert.deepEqual(sortAnswers({ draft, facts: makeFacts(), job: makeJob() }).answers, []);
    }
  });

  it('does not accept a sensitive answer read from a resume', () => {
    const facts = makeFacts().map((fact) => (fact.id === 'f_sponsor' ? { ...fact, source: { type: 'resume', quote: 'No' } } : fact));
    assert.equal(check(withAnswers(sponsor()), { facts }).questions.length, 1);
  });

  it('asks about an empty required field and leaves an optional one alone', () => {
    const draft = withAnswers({ field: 'why', label: 'Why us?', value: '', factIds: [] });
    assert.equal(check(draft).questions.length, 1);
    assert.equal(check(draft, { fields: [{ name: 'why', label: 'Why us?', required: false }] }).questions.length, 0);
  });

  it('refuses an ordinary answer with no fact or a false detail', () => {
    const answer = { field: 'work', label: 'Your best project', value: 'A parser for 9 formats', factIds: ['f_parser'] };
    assert.deepEqual(problemsOf(withAnswers(answer)).map((problem) => problem.text), ['9']);
    assert.match(reasons(withAnswers({ ...answer, factIds: [] })), /names no fact/);
  });
});
