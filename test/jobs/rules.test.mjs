import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hardRules, postText } from '../../src/jobs/rules.mjs';
import { verifyQuote } from '../../src/jobs/picker.mjs';

const job = (description, extra = {}) => ({
  id: 'ashby:x:1', company: 'X', slug: 'x', board: 'ashby', title: 'Software Intern', location: 'New York', remote: false, description, seenAt: '2026-12-22T00:00:00.000Z', ...extra,
});

/** A profile as ProfileStore saves it: every answer also has a confirmed fact. */
const LABELS = { q_age: ['eligibility', 'Age range'], q_grade: ['education', 'School year or graduation date'], q_sponsorship: ['eligibility', 'Needs sponsorship to work'], q_remote: ['preference', 'Remote or on site'], q_paid: ['preference', 'Pay'], q_location: ['preference', 'Location'], q_fields_refused: ['preference', 'Fields refused'] };
function profileOf(values) {
  const facts = Object.entries(values).map(([questionId, value]) => {
    const [kind, label] = LABELS[questionId] ?? ['story', 'Asked'];
    return { id: `f_${questionId}`, kind, text: `${label}: ${value}`, source: { type: 'answer', quote: value }, status: 'confirmed' };
  });
  const answers = Object.entries(values).map(([questionId, value]) => ({ questionId, value, factId: `f_${questionId}` }));
  return { facts, answers };
}

const student = profileOf({
  q_age: '16 to 17', q_grade: '11th grade, class of 2028', q_sponsorship: 'Yes', q_remote: 'Remote only', q_paid: 'Paid only', q_location: 'Fremont, not Los Angeles', q_fields_refused: 'defense, gambling', q_experience_years: '0',
});

const turnedDown = [
  ['age', 'You must be at least 18 years old.', 'f_q_age'],
  ['enrolment', "Currently pursuing a Bachelor's degree in Computer Science", 'f_q_grade'],
  ['a related field still requires enrolment', 'You must be enrolled in a PhD program in computer science (or related field).', 'f_q_grade'],
  ['a degree', 'You have a Bachelor\u2019s degree in math.', 'f_q_grade'],
  ['a graduation window', 'Expected graduation between December 2026 and June 2027', 'f_q_grade'],
  ['experience', 'You have three years of experience with Go.', 'f_q_experience_years'],
  ['sponsorship', 'We are not able to offer visa sponsorship for this role.', 'f_q_sponsorship'],
  ['on site work', 'This role is on-site five days a week.', 'f_q_remote'],
  ['unpaid work', 'This is an unpaid internship.', 'f_q_paid'],
  ['a refused field', 'We are a defense company.', 'f_q_fields_refused'],
];

describe('hardRules turns down', () => {
  for (const [name, line, factId] of turnedDown) {
    it(`${name}, with the exact quote and the fact`, () => {
      const post = job(`About us\n${line}\nHave fun.`);
      const { verdict, reasons, unknowns } = hardRules(post, student);
      assert.equal(verdict, 'turned_down');
      assert.deepEqual(unknowns, []);
      assert.equal(reasons.length, 1);
      assert.equal(reasons[0].quote, line);
      assert.ok(verifyQuote(reasons[0].quote, postText(post)));
      assert.deepEqual(reasons[0].factIds, [factId]);
    });
  }

  it('a place or a title the person refused', () => {
    assert.equal(hardRules(job('', { location: 'Los Angeles, CA' }), student).reasons[0].quote, 'Los Angeles, CA');
    assert.equal(hardRules(job('', { location: 'Los Angeles; New York' }), student).verdict, 'pass');
    assert.equal(hardRules(job('', { title: 'Gambling Data Intern' }), student).verdict, 'turned_down');
  });

  it('reads the same facts when there are no saved answers', () => {
    const factsOnly = { facts: student.facts };
    for (const [name, line] of turnedDown.filter(([label]) => label !== 'experience')) assert.equal(hardRules(job(line), factsOnly).verdict, 'turned_down', name);
  });
});

describe('hardRules asks', () => {
  it('still asks about on-site work when experience can replace a degree', () => {
    const post = job('Currently pursuing a degree in Computer Science, or have equivalent hands-on experience\nAble to work in person from our Toronto office');
    const result = hardRules(post, profileOf({ q_grade: 'High school, class of 2030' }));
    assert.equal(result.verdict, 'unknown');
    assert.deepEqual(result.unknowns.map((q) => q.id), ['q_remote']);
  });

  const missing = [
    ['q_age', 'Applicants must be 18 or older.'],
    ['q_school_level', 'Must be enrolled in a university degree program.'],
    ['q_graduation_year', 'You will graduate in 2027.'],
    ['q_experience_years', '- 2+ years of experience in Python'],
    ['q_sponsorship', 'Must be authorized to work in the U.S. without visa sponsorship.'],
    ['q_remote', 'You will work in person with the team.'],
    ['q_paid', 'This position is unpaid.'],
  ];
  for (const [id, line] of missing) {
    it(`${id} when the fact is missing or not confirmed`, () => {
      const unconfirmed = { facts: student.facts.map((fact) => ({ ...fact, status: 'proposed' })), answers: student.answers };
      for (const profile of [{ facts: [], answers: [] }, unconfirmed]) {
        const { verdict, reasons, unknowns } = hardRules(job(line), profile);
        assert.equal(verdict, 'unknown');
        assert.deepEqual(reasons, []);
        assert.deepEqual(unknowns.map((question) => question.id), [id]);
        assert.deepEqual(Object.keys(unknowns[0]).sort(), ['from', 'id', 'jobId', 'kind', 'options', 'required', 'text', 'why']);
      }
    });
  }

  it('about the exact age when the range does not settle it, and accepts the answer', () => {
    const post = job('You must be at least 17 years old.');
    assert.equal(hardRules(post, student).unknowns[0].id, 'q_min_age_17');
    assert.equal(hardRules(post, profileOf({ q_age: '16 to 17', q_min_age_17: 'Yes' })).verdict, 'pass');
    assert.equal(hardRules(post, profileOf({ q_age: '16 to 17', q_min_age_17: 'No' })).verdict, 'turned_down');
  });
});

describe('hardRules leaves alone', () => {
  const harmless = [
    'Preferred: currently pursuing a Bachelor\'s degree.',
    'Nice to have\n3+ years of experience with Go\nYou must be 18 or older',
    'Bonus: 2 years of experience.',
    'Bachelor\'s degree or equivalent experience required.',
    'Currently pursuing a degree in Computer Science, Software Engineering, or a related field, or have equivalent hands-on experience',
    'Pursuing a degree in physics or related discipline, or equivalent practical experience.',
    'Open to high school and college students.',
    'We were founded by university students who have 10 years of experience.',
    'You will learn from engineers with 10 years of experience.',
    'You must have worked with university partners.',
    'We offer unpaid leave and on-site lunch.',
    'We never offer unpaid internships.',
    'We sponsor visas.',
    'Expected graduation in 2028 or later.',
    'We are not a defense company.',
    'Users must be 18 or older.',
  ];
  for (const line of harmless) {
    it(JSON.stringify(line), () => assert.deepEqual(hardRules(job(line), student), { verdict: 'pass', reasons: [], unknowns: [] }));
  }

  it('on site wording on a remote job', () => {
    assert.equal(hardRules(job('Meet on-site twice a year.', { remote: true }), student).verdict, 'pass');
  });

  it('starts hard requirements again after a "nice to have" section', () => {
    assert.equal(hardRules(job('Nice to have:\n- Rust\nRequirements:\n- You must be 18 or older'), student).verdict, 'turned_down');
  });

  it('a graduate degree when the person is an undergraduate and the post accepts both', () => {
    const undergraduate = profileOf({ q_grade: 'Undergraduate college student, class of 2028' });
    assert.equal(hardRules(job("Pursuing a Bachelor's or Master's degree"), undergraduate).verdict, 'pass');
    assert.equal(hardRules(job('Currently pursuing a PhD in physics'), undergraduate).verdict, 'turned_down');
  });
});
