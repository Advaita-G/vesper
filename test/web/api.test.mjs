import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquireLock } from '../../src/night/journal.mjs';
import { ProfileStore } from '../../src/profile/profile.mjs';
import { ResumeError } from '../../src/profile/resume.mjs';
import { createContext } from '../../src/web/api.mjs';
import { ANSWERS, finalist, job, readyProfile, saveRun, start, temp, turnedDown } from './helpers.mjs';

const PDF = { 'content-type': 'application/pdf' };
const NIGHT = { stopAt: '2026-12-23T04:00:00.000Z', maxModelCalls: 50 };
const STEEL = '/api/cases/ashby%3Asteel%3A1';
const STEEL_VIEW = '/api/runs/run-1/cases/ashby%3Asteel%3A1';

async function withRun(cases, options) {
  const site = await start(options);
  readyProfile(site.home);
  const store = saveRun(site.home, 'run-1', cases);
  const view = async () => (await site.call('GET', STEEL_VIEW)).json.case;
  return { site, store, view };
}

describe('from resume to approve', () => {
  it('walks the whole path', async () => {
    const site = await start();
    const next = async () => (await site.call('GET', '/api/state')).json.next;
    assert.equal(await next(), 'resume');

    const resume = await site.call('POST', '/api/resume', '%PDF-1.4', PDF);
    assert.equal(resume.status, 200);
    assert.deepEqual(resume.json.added.map((fact) => fact.status), ['proposed', 'proposed']);
    assert.equal(resume.json.dropped[0].why, 'the quote is not in the resume');
    assert.equal(statSync(path.join(site.home, 'resume.pdf')).mode & 0o777, 0o600);
    assert.equal(await next(), 'questions');

    const { questions } = (await site.call('GET', '/api/questions')).json;
    const followUp = questions.find((question) => question.from === 'resume');
    assert.equal((await site.call('POST', '/api/runs', NIGHT)).json.error.code, 'not_ready');
    for (const [questionId, value] of Object.entries({ ...ANSWERS, [followUp.id]: 'All of it' })) {
      assert.equal((await site.call('POST', '/api/answers', { questionId, value })).status, 200, questionId);
    }
    assert.equal(await next(), 'facts');

    for (const fact of resume.json.added) await site.call('PATCH', `/api/facts/${fact.id}`, { action: 'confirm' });
    assert.equal((await site.call('GET', '/api/facts')).json.ready, true);
    assert.equal(await next(), 'ready');

    const started = await site.call('POST', '/api/runs', NIGHT);
    assert.equal(started.status, 201);
    const { id } = started.json.run;
    assert.equal(await next(), 'running');
    assert.equal((await site.call('POST', '/api/runs', NIGHT)).json.error.code, 'already_running');

    const project = resume.json.added.find((fact) => fact.kind === 'project').id;
    const item = JSON.parse(JSON.stringify(finalist('Steel')).replaceAll('f_tide', project));
    const store = saveRun(site.home, id, [item, turnedDown('Acme')], { endedAt: '2026-12-22T19:59:00.000Z' });
    site.alive.clear();
    assert.equal(await next(), 'report');

    const { version, email } = (await site.call('GET', `/api/runs/${id}/cases/ashby%3Asteel%3A1`)).json.case;
    const approved = await site.call('POST', `${STEEL}/approve`, { version });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.sending, 'compose');
    assert.equal(approved.json.case.delivery, null, 'approving alone sends nothing');
    assert.equal(approved.json.case.status, 'approved');
    assert.deepEqual(store.getCase('ashby:steel:1').approval.email, email);
    assert.deepEqual(site.errors, []);
    await site.close();
  });
});

describe('resume, questions and facts', () => {
  it('says what is wrong with a resume and keeps nothing', async () => {
    const site = await start({ readResumePdf: async () => { throw new ResumeError('no_text', 'It looks like a scan.'); } });
    const reply = await site.call('POST', '/api/resume', '%PDF-', PDF);
    assert.deepEqual([reply.status, reply.json.error], [422, { code: 'no_text', message: 'It looks like a scan.' }]);
    assert.equal((await site.call('GET', '/api/state')).json.next, 'resume');
    await site.close();
  });

  it('keeps the facts when the follow-up questions fail', async () => {
    const makeAsk = () => async (_prompt, input) => {
      if (!input.resume) throw new Error('model down');
      return { facts: [{ kind: 'project', text: 'Built a tide simulation in Rust', quote: 'Built a tide simulation in Rust' }] };
    };
    const site = await start({ makeAsk });
    const reply = await site.call('POST', '/api/resume', '%PDF-', PDF);
    assert.equal(reply.status, 200);
    assert.match(reply.json.notice, /facts are saved/);
    await site.close();
  });

  it('edits and rejects facts, and refuses bad changes', async () => {
    const site = await start();
    const id = readyProfile(site.home);
    const patch = (body, fact = id) => site.call('PATCH', `/api/facts/${fact}`, body);
    assert.deepEqual((await patch({ action: 'edit', text: 'Built half of it' })).json.fact.source, { type: 'answer', quote: 'Built half of it' });
    assert.equal((await patch({ action: 'reject' })).json.fact.status, 'rejected');
    assert.equal((await patch({ action: 'delete' })).status, 400);
    assert.equal((await patch({ action: 'confirm' }, 'f_none')).status, 404);
    await site.close();
  });

  it('asks only what blocks an application, and uses its own words for the question', async () => {
    const question = { id: 'q_job_1', text: 'Can you work in Pune?', why: 'The form asks.', kind: 'yesno', options: [], required: true, from: 'job', jobId: 'ashby:steel:1' };
    const { site } = await withRun([finalist('Steel', { status: 'needs_answer', check: { ok: true, problems: [], questions: [question] } })]);
    const jobQuestions = async () => (await site.call('GET', '/api/questions')).json.questions.filter((item) => item.from === 'job');
    assert.deepEqual(await jobQuestions(), [question]);
    const answer = (questionId, value) => site.call('POST', '/api/answers', { questionId, value, text: 'planted' });
    assert.equal((await answer('q_job_1', 'maybe')).status, 400);
    assert.equal((await answer('q_unknown', 'x')).json.error.code, 'unknown_question');
    assert.equal((await answer('q_job_1', true)).json.fact.text, 'Asked: Can you work in Pune? Answered: Yes');
    assert.deepEqual(await jobQuestions(), []);
    await site.close();
  });
});

describe('runs', () => {
  it('saves the settings, then stops a run on request', async () => {
    const site = await start();
    readyProfile(site.home);
    const { id } = (await site.call('POST', '/api/runs', { practice: true })).json.run;
    const config = JSON.parse(readFileSync(path.join(site.home, 'runs', id, 'config.json'), 'utf8'));
    assert.deepEqual(config, { stopAt: '2026-12-22T21:00:00.000Z', maxModelCalls: 30, maxFinalists: 3 });
    assert.equal((await site.call('POST', `/api/runs/${id}/stop`, {})).json.run.status, 'stopped');
    assert.equal((await site.call('POST', `/api/runs/${id}/stop`, {})).json.error.code, 'not_running');
    assert.equal((await site.call('GET', '/api/runs')).json.runs[0].practice, true);
    await site.close();
  });

  it('refuses bad settings and leaves no run behind when the start fails', async () => {
    const site = await start({ launch: undefined, shiftFile: '/nowhere/shift.mjs' });
    readyProfile(site.home);
    await site.close();
    const { launch } = createContext({ home: site.home });
    const real = await start({ home: site.home, launch, shiftFile: '/nowhere/shift.mjs' });
    for (const body of [{}, { ...NIGHT, stopAt: '2026-12-21T00:00:00Z' }, { ...NIGHT, stopAt: 'soon' }, { ...NIGHT, maxModelCalls: 0 }, { ...NIGHT, practice: 'yes' }]) {
      assert.equal((await real.call('POST', '/api/runs', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await real.call('POST', '/api/runs', NIGHT)).json.error.code, 'night_missing');
    assert.deepEqual(readdirSync(path.join(site.home, 'runs')), []);
    await real.close();
  });

  it('runs the shift as a process of its own that outlives the server', async () => {
    const home = path.join(temp(), 'home');
    const { launch, isShift, stopProcess } = createContext({ home });
    const shiftFile = path.join(temp(), 'shift.mjs');
    writeFileSync(shiftFile, `import { writeFileSync } from 'node:fs';
      writeFileSync(process.argv[5] + '/args.json', JSON.stringify([process.argv.slice(2), process.env.VESPER_HOME]));
      setTimeout(() => {}, 30_000);`);
    const site = await start({ home, launch, isShift, stopProcess, shiftFile });
    readyProfile(home);
    const { id } = (await site.call('POST', '/api/runs', { practice: true })).json.run;
    const runDir = path.join(home, 'runs', id);
    const pid = JSON.parse(readFileSync(path.join(runDir, 'launch.json'), 'utf8')).pid;
    try {
      for (let i = 0; i < 100 && !existsSync(path.join(runDir, 'args.json')); i += 1) await sleep(50);
      const [args, childHome] = JSON.parse(readFileSync(path.join(runDir, 'args.json'), 'utf8'));
      assert.deepEqual(args, ['--config', path.join(runDir, 'config.json'), '--run', runDir, '--practice']);
      assert.equal(childHome, home);
      await site.close();

      const again = await start({ home, launch, isShift, stopProcess, shiftFile });
      assert.equal((await again.call('GET', '/api/state')).json.next, 'running');
      await again.call('POST', `/api/runs/${id}/stop`, {});
      for (let i = 0; i < 100 && isShift(pid, id); i += 1) await sleep(50);
      assert.equal((await again.call('GET', '/api/runs')).json.runs[0].status, 'stopped');
      await again.close();
    } finally {
      stopProcess(pid, true);
    }
  });
});

describe('cases', () => {
  it('shows only real quotes and safe links', async () => {
    const item = finalist('Steel', { job: job('Steel', { url: 'javascript:alert(1)' }) });
    item.decision.reasons.push({ text: 'Invented', quote: 'We love Ada', factIds: [] });
    const { site, view } = await withRun([item]);
    const shown = await view();
    assert.equal(shown.job.url, null);
    assert.deepEqual(shown.decision.reasons.map((reason) => reason.quote), ['Steel builds browsers.', null]);
    assert.equal((await site.call('GET', '/api/runs/run-1/cases')).json.cases.length, 1);
    assert.equal((await site.call('GET', '/api/runs/run-1/cases/ashby_steel_1')).status, 404);
    await site.close();
  });

  it('refuses to approve a draft that changed since it was read', async () => {
    const { site, store, view } = await withRun([finalist('Steel')]);
    const { version } = await view();
    const { draft } = store.getCase('ashby:steel:1');
    store.saveCase('ashby:steel:1', { draft: { ...draft, email: { ...draft.email, subject: 'Other words' } } });
    for (const action of [['POST', 'approve'], ['PATCH', 'draft']]) {
      const reply = await site.call(action[0], `${STEEL}/${action[1]}`, { version });
      assert.deepEqual([reply.status, reply.json.error.code], [409, 'draft_changed']);
    }
    assert.equal((await site.call('POST', `${STEEL}/approve`, {})).status, 400);
    assert.equal(store.getCase('ashby:steel:1').status, 'ready');
    await site.close();
  });

  it('checks an edit against the facts, and asks before it approves open problems', async () => {
    const { site, store, view } = await withRun([finalist('Steel')]);
    const body = 'Hi,\nI built a tide simulation in Rust. I have 9 years of experience.\nCould we talk?';
    const edited = await site.call('PATCH', `${STEEL}/draft`, { version: (await view()).version, email: { body }, answers: [{ field: 'built', value: 'A tide simulation' }] });
    assert.equal(edited.status, 200, edited.text);
    const { version, problems, form } = edited.json.case;
    assert.ok(problems.some((problem) => problem.text === '9'));
    assert.equal(form.filled[0].value, 'A tide simulation');
    assert.equal((await site.call('POST', `${STEEL}/approve`, { version })).json.error.code, 'has_problems');
    assert.equal((await site.call('POST', `${STEEL}/approve`, { version, acceptProblems: true })).status, 200);
    assert.equal(store.getCase('ashby:steel:1').approval.email.body, body);
    assert.equal((await site.call('PATCH', `${STEEL}/draft`, { version, email: {} })).json.error.code, 'wrong_status');
    await site.close();
  });

  it('refuses edits that cannot be sent', async () => {
    const { site, view } = await withRun([finalist('Steel')]);
    const { version } = await view();
    const bad = [{ email: { subject: 'a\nBcc: x@y.z' } }, { email: { body: ' ' } }, { email: { to: 'nobody' } }, { email: null }, { answers: [{ field: 'x', value: 'y' }] }, { answers: 'x' }];
    for (const change of bad) assert.equal((await site.call('PATCH', `${STEEL}/draft`, { version, ...change })).status, 400, JSON.stringify(change));
    assert.equal((await view()).version, version);
    await site.close();
  });

  it('refuses approval when a fact behind the text was taken back', async () => {
    const { site, view } = await withRun([finalist('Steel')]);
    const { version } = await view();
    new ProfileStore({ home: site.home }).setFact('f_tide', { status: 'rejected' });
    assert.equal((await site.call('POST', `${STEEL}/approve`, { version })).json.error.code, 'facts_changed');
    await site.close();
  });

  it('rejects, undoes and approves twice without harm, but never touches a sent case', async () => {
    const { site, store, view } = await withRun([finalist('Steel')]);
    const post = async (action, body = {}) => (await site.call('POST', `${STEEL}/${action}`, body)).json;
    assert.equal((await post('reject')).case.status, 'rejected_by_person');
    assert.equal((await post('undo')).case.status, 'ready');
    const { version } = await view();
    assert.equal((await post('approve', { version })).case.status, 'approved');
    assert.equal((await post('approve', { version })).case.status, 'approved');
    assert.equal((await post('undo')).case.approval, null);
    assert.equal((await post('undo')).error.code, 'nothing_to_undo');
    store.saveCase('ashby:steel:1', { status: 'sent' });
    for (const action of ['reject', 'undo', 'approve']) assert.ok((await post(action, { version })).error, action);
    await site.close();
  });

  it('leaves cases alone while the night shift holds the run', async () => {
    const { site, store, view } = await withRun([finalist('Steel')]);
    const { version } = await view();
    const lock = acquireLock(store.dir);
    assert.equal((await site.call('POST', `${STEEL}/approve`, { version })).json.error.code, 'run_is_working');
    lock.release();
    await site.close();
  });
});

describe('the report', () => {
  it('counts everything from saved records', async () => {
    const failed = { job: job('Zed'), status: 'failed', reason: 'could not read /Users/ada/x' };
    const { site, store } = await withRun([finalist('Steel'), turnedDown('Acme'), turnedDown('Beta', 'made up line'), failed]);
    mkdirSync(store.dir, { recursive: true });
    writeFileSync(store.path('model-budget.json'), '{"used":7,"hold":null}');
    writeFileSync(store.path('journal.jsonl'), '{"stage":"shift","decision":"started"}\n{"stage":"shift","decision":"resumed"}\n{"torn');
    const { totals, finalists, turnedDown: letters, failures, withoutFix } = (await site.call('GET', '/api/runs/run-1/report')).json;
    assert.deepEqual(totals, {
      jobs: 4, companies: 4, companiesTurnedDown: 2, turnedDown: 2, finalists: 1, fixes: 0, failed: 1,
      byStatus: { ready: 1, turned_down: 2, failed: 1 }, modelCalls: 7, restarts: 1, damagedLogLines: 1,
    });
    assert.equal(finalists[0].job.company, 'Steel');
    assert.deepEqual(letters.map((letter) => letter.quote), ['You need three years of experience.', null]);
    assert.equal(failures[0].reason, 'could not read ~/x');
    assert.equal(withoutFix[0].reason, 'no public code');
    assert.equal((await site.call('GET', '/api/runs/nope/report')).status, 404);
    await site.close();
  });
});
