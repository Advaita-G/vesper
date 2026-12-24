import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSonar, main as doctor, runDoctor, toLine } from '../../src/doctor.mjs';
import { ConfigError, loadConfig, readConfig, readStopAt, runFolder } from '../../src/night/config.mjs';
import { LeakError, exportLog } from '../../src/night/export-log.mjs';
import { Journal, LockHeldError, acquireLock, readJournal, readJson, writeJsonAtomic } from '../../src/night/journal.mjs';
import { ModelBudget, planLimit } from '../../src/night/model.mjs';
import { play, readArgs, runShift } from '../../src/night/shift.mjs';
import { RunStore } from '../../src/night/store.mjs';
import {
  HARD_FIELD, HOUR, START, company, jobAt, limitReply, makeConfig, makeWorld, readCalls,
} from '../../test-support/night.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const temp = () => realpathSync(mkdtempSync(path.join(tmpdir(), 'vesper-night-')));
const plain = (name, patch) => ({ company: company(name), jobs: [jobAt(name, patch)] });
const withCode = (name) => ({ company: company(name, name.toLowerCase()), jobs: [jobAt(name)] });

async function night({ config = {}, before = () => {}, ...world }) {
  const dir = temp();
  const made = makeWorld({ dir, ...world });
  const options = { config: makeConfig(dir, config), runDir: path.join(dir, 'run'), deps: made.deps, now: made.now };
  before({ ...made, ...options });
  const outcome = await runShift(options);
  const store = new RunStore(options.runDir);
  const statuses = Object.fromEntries(store.cases().map((c) => [c.job.company, c.status]));
  const caseOf = (name) => store.cases().find((c) => c.job.company === name);
  return { ...made, ...options, dir, outcome, store, statuses, caseOf, ...readJournal(store.path('journal.jsonl')) };
}

describe('a full night', () => {
  it('checks the patch project before Builder calls and still drafts when it is unavailable', async () => {
    const run = await night({
      world: [withCode('Lumen')],
      checkSonar,
      chooseRepo: assert.fail,
    });
    assert.equal(run.caseOf('Lumen').proof.status, 'none');
    assert.match(run.caseOf('Lumen').proof.reason, /SonarQube unavailable/);
    assert.ok(run.caseOf('Lumen').draft);
    assert.ok(!readCalls(run.dir).some((c) => ['prepare', 'tirion-find', 'tirion-fix', 'review'].includes(c.name)));
  });

  it('keeps broken forms out of the approval queue and preserves a separate email route', async () => {
    const noEmail = { description: 'You will work on our JavaScript ingestion pipeline. You must be a student.' };
    const run = await night({
      world: [plain('Lumen', noEmail), plain('Coast', noEmail), plain('Mail')],
      fields: (job) => {
        if (job.company === 'Lumen') throw new Error('no application fields');
        return [{ field: 'email', label: 'Email', type: 'email', required: true, options: [] }];
      },
      fillForm: async () => { throw new Error('form changed'); },
    });
    assert.deepEqual(run.statuses, { Lumen: 'failed', Coast: 'failed', Mail: 'ready' });
    assert.match(run.caseOf('Lumen').reason, /no application fields/);
    assert.match(run.caseOf('Coast').reason, /form changed/);
    assert.deepEqual(run.caseOf('Coast').form.filled, []);
    assert.deepEqual(run.caseOf('Mail').form.filled, []);
  });

  it('takes every company to an end and says why it stopped', async () => {
    const senior = 'You will work on our JavaScript ingestion pipeline. You must be a PhD student.';
    const run = await night({
      world: [withCode('Lumen'), plain('Pool', { title: 'Talent pool intern' }), plain('Senior', { description: senior }), plain('Asks')],
      answers: { scout: ({ jobs }) => ({ drop: jobs.filter((job) => job.company === 'Pool').map((job) => ({ jobId: job.id, quote: 'Talent pool intern', why: 'This is a talent pool.' })) }) },
      fields: (job) => (job.company === 'Asks' ? [HARD_FIELD] : []),
    });
    assert.equal(run.outcome.endReason, 'every board was read again and the stop time is near');
    assert.deepEqual(run.statuses, { Lumen: 'ready', Pool: 'turned_down', Senior: 'turned_down', Asks: 'needs_answer' });
    assert.equal(run.caseOf('Lumen').proof.status, 'fixed');
    assert.equal(run.caseOf('Asks').form.questions[0].text, HARD_FIELD.label);
    assert.match(run.caseOf('Asks').proof.reason, /no public code/);
    assert.equal(run.store.state().status, 'finished');
    const roles = new Set(run.records.filter((r) => r.stage === 'model').map((r) => r.agent));
    assert.deepEqual([...roles].sort(), ['builder', 'checker', 'picker', 'scout', 'writer']);
    assert.deepEqual(run.store.groups().slice(0, 2).map((group) => group.companies.length), [2, 2], 'the second group was scanned after the first finalists');
    assert.equal((await runShift({ config: run.config, runDir: run.runDir, resume: true, deps: run.deps, now: run.now })).alreadyFinished, true);
  });

  it('sends a draft back once, then holds it for the person', async () => {
    const problem = { pass: false, problems: [{ text: 'x', why: 'This is not in the facts.' }] };
    const once = await night({ world: [plain('Lumen')], answers: { checker: (input, count) => (count === 1 ? problem : { pass: true, problems: [] }) } });
    assert.equal(once.statuses.Lumen, 'ready');
    assert.deepEqual([once.counts.writer, once.counts.checker], [2, 2]);
    const twice = await night({ world: [plain('Lumen')], answers: { checker: () => problem } });
    assert.equal(twice.statuses.Lumen, 'needs_answer');
    assert.equal(twice.counts.writer, 2);
  });

  it('a company that fails does not stop the others, and a reserve takes its place', async () => {
    const run = await night({
      config: { maxFinalists: 1 },
      world: [plain('Alpha'), plain('Beta')],
      answers: { writer: (input) => (input.job.company === 'Alpha' ? { nonsense: true } : JSON.parse(JSON.stringify({ email: { to: null, subject: 'Intern', body: 'Hi' }, answers: [], claims: [] }))) },
    });
    assert.equal(run.statuses.Alpha, 'failed');
    assert.match(run.caseOf('Alpha').reason, /claims/);
    assert.equal(run.statuses.Beta, 'needs_answer', 'the reserve moved up and its weak draft is held');
  });

  it('uses the time that is left: another repo, then a new version of the application', async () => {
    const seen = [];
    const proveBug = async ({ repo }) => {
      seen.push(repo.name);
      return repo.name.endsWith('/b') ? { status: 'fixed', reason: '', repo: 'lumen/pipe', title: 'Empty lines end the import', promise: {}, impact: 'An import stops at the first empty line.', diff: '', checks: [] }
        : { status: 'none', reason: 'no bug', repo: repo.name, checks: [] };
    };
    const run = await night({ world: [withCode('Lumen')], repos: () => ['a', 'b', 'c'], proveBug, answers: { builder: () => ({ order: ['lumen/a', 'made/up'], why: '' }) } });
    assert.deepEqual(seen, ['lumen/a', 'lumen/b']);
    assert.equal(run.caseOf('Lumen').status, 'ready');
    assert.equal(run.caseOf('Lumen').proof.status, 'fixed');
    assert.equal(run.counts.writer, 2);
  });

  it('keeps the finished version when the new one is worse', async () => {
    const proveBug = async ({ repo }) => ({ status: repo.name.endsWith('/b') ? 'fixed' : 'none', reason: '', repo: repo.name, title: 't', checks: [] });
    const run = await night({
      world: [withCode('Lumen')], repos: () => ['a', 'b'], proveBug,
      answers: { checker: (input) => (input.proof.status === 'fixed' ? { pass: false, problems: [{ text: '', why: 'wrong' }] } : { pass: true, problems: [] }) },
    });
    assert.equal(run.statuses.Lumen, 'ready');
    assert.equal(run.caseOf('Lumen').proof.status, 'none');
  });

  it('checks an old finalist again and drops it when the post is gone', async () => {
    const world = [plain('Lumen', { seenAt: new Date(START - 3 * HOUR).toISOString() })];
    const run = await night({
      world,
      answers: { checker: () => { world[0].jobs = []; return { pass: true, problems: [] }; } },
    });
    assert.equal(run.statuses.Lumen, 'failed');
    assert.match(run.caseOf('Lumen').reason, /took the post down/);
  });

  it('keeps looking until the stop time and takes a post that came in later', async () => {
    const world = [plain('Lumen')];
    const late = jobAt('Lumen', { id: 'ashby:lumen:late' });
    const run = await night({ world, answers: { checker: () => { if (world[0].jobs.length === 1) world[0].jobs.push(late); return { pass: true, problems: [] }; } } });
    assert.equal(run.store.getCase(late.id).status, 'ready');
    assert.equal(run.counts.writer, 2, 'the first application was not written again');
    const [first, last] = [run.records[0], run.records.at(-1)];
    assert.ok(Date.parse(last.ts) - Date.parse(first.ts) >= 6 * HOUR, 'a night of 8 hours works for more than 6');
    assert.ok(run.records.some((r) => r.stage === 'wait' && /next look for new posts/.test(r.decision)));
  });

  it('practice uses one company and one finalist', async () => {
    const two = { company: company('Beta'), jobs: [jobAt('Beta'), jobAt('Beta', { id: 'ashby:beta:2' })] };
    const run = await night({ world: [plain('Alpha'), two], config: { practice: true, practiceCompany: 'beta' } });
    assert.deepEqual(run.store.cases().map((c) => c.status).sort(), ['found', 'ready']);
    assert.ok(readCalls(run.dir).filter((c) => c.name === 'scout_jobs').every((c) => c.id === 'beta'));
  });

  it('skips the Builder when the sandbox does not work', async () => {
    const run = await night({ world: [withCode('Lumen')], sandboxAvailable: async () => false, proveBug: assert.fail });
    assert.equal(run.statuses.Lumen, 'ready');
    assert.match(run.caseOf('Lumen').proof.reason, /sandbox/);
  });
});

describe('limits', () => {
  it('stops when the AI calls are used up and keeps what is ready', async () => {
    const run = await night({ world: [plain('Alpha'), plain('Beta')], config: { maxModelCalls: 5 } });
    assert.match(run.outcome.endReason, /limit of 5 AI calls/);
    assert.equal(new ModelBudget(run.store.path('model-budget.json'), 5).used, 5);
    assert.deepEqual(Object.values(run.statuses).sort(), ['drafted', 'ready']);
    assert.match(run.store.cases().find((c) => c.status === 'drafted').reason, /Not finished/);
  });

  it('starts nothing new after the stop time', async () => {
    const run = await night({
      world: [plain('Alpha'), plain('Beta')],
      before: ({ clock, deps }) => {
        const { fillForm } = deps;
        deps.fillForm = async (options) => { clock.now = START + 9 * HOUR; return fillForm(options); };
      },
    });
    assert.equal(run.outcome.endReason, 'the stop time was reached');
    assert.deepEqual(Object.values(run.statuses).sort(), ['finalist', 'ready']);
    await assert.rejects(night({ world: [], config: { stopAt: '2020-01-01T00:00:00.000Z' } }), /in the past/);
  });

  it('leaves the Builder in time to write the emails', async () => {
    const run = await night({
      world: [withCode('Lumen')],
      before: ({ clock, deps }) => {
        const { runTirion } = deps.builder;
        deps.builder.runTirion = async (options) => { clock.now += 8 * HOUR - 5 * 60_000; return runTirion(options); };
      },
      config: { builder: { tries: 2, minutesPerTry: 600 } },
    });
    assert.match(run.caseOf('Lumen').proof.reason, /stop time/);
    assert.equal(run.statuses.Lumen, 'ready');
  });

  it('waits for the AI plan when it resets before the stop time', async () => {
    const limited = (input, count) => (count === 1 ? limitReply("You've hit your limit · resets 10pm (UTC)") : { pass: true, problems: [] });
    const run = await night({ world: [plain('Lumen')], answers: { checker: limited } });
    assert.equal(run.statuses.Lumen, 'ready');
    assert.ok(run.clock.now >= Date.parse('2026-12-22T22:00:00Z'));
    assert.ok(run.records.some((r) => r.stage === 'wait' && r.receipt?.until === '2026-12-22T22:01:00.000Z'));
  });

  it('ends when the AI plan resets after the stop time', async () => {
    const run = await night({ world: [plain('Lumen')], answers: { checker: () => limitReply("You've hit your limit · resets 11am (UTC)") } });
    assert.match(run.outcome.endReason, /resets at 2026-12-23T11:01/);
    assert.equal(run.counts.checker, 1);
    assert.equal(run.statuses.Lumen, 'drafted');
  });

  it('reads the reset time from the ways Claude writes it', () => {
    const at = (text) => planLimit(text, START)?.resetAt;
    assert.equal(at('usage limit reached|1798000000'), new Date(1_798_000_060_000).toISOString());
    assert.equal(at('5-hour limit reached, resets 3:30pm (America/Los_Angeles)'), '2026-12-22T23:31:00.000Z');
    assert.equal(at('weekly limit reached, resets Dec 25 at 1am (UTC)'), '2026-12-25T01:01:00.000Z');
    assert.equal(at('rate limit'), null);
    assert.equal(at('all good'), undefined);
  });
});

describe('SIGKILL and --resume', () => {
  const start = (dir, ...args) => {
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const child = spawn(process.execPath, [path.join(ROOT, 'test-support/night-child.mjs'), dir, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
    return { child, done: new Promise((resolve) => { child.on('exit', (code, signal) => resolve({ code, signal, output })); }) };
  };
  const waitFor = async (file) => {
    const end = Date.now() + 60_000;
    while (!existsSync(file)) {
      if (Date.now() > end) throw new Error('the child never reached the step');
      await new Promise((resolve) => { setTimeout(resolve, 25); });
    }
  };

  // The night makes 7 AI calls. The killed one was counted before it started, so it counts twice.
  for (const hangAt of ['tirion-fix', 'writer', 'checker']) {
    it(`goes on after a kill during ${hangAt}`, async () => {
      const dir = temp();
      const first = start(dir, hangAt);
      await waitFor(path.join(dir, 'hang.marker'));
      const usedBefore = readJson(path.join(dir, 'run/model-budget.json')).used;
      first.child.kill('SIGKILL');
      assert.equal((await first.done).signal, 'SIGKILL');
      appendFileSync(path.join(dir, 'run/journal.jsonl'), '{"ts":"2026-12-22T2'); // the kill also cut a line short

      const second = await start(dir, hangAt, '--resume').done;
      assert.equal(second.code, 0, second.output);
      const finished = readCalls(dir).filter((call) => call.phase === 'finish').map((call) => `${call.name}:${call.id}`);
      assert.equal(new Set(finished).size, finished.length, `a finished step ran twice: ${finished}`);
      const started = readCalls(dir).filter((call) => call.phase === 'start').map((call) => call.name);
      assert.equal(started.filter((name) => name === hangAt).length, 2, 'only the killed step started again');
      assert.equal(started.length, finished.length + 1);
      assert.equal(readJson(path.join(dir, 'run/model-budget.json')).used, 8);
      assert.ok(usedBefore > 0 && usedBefore < 8);

      const store = new RunStore(path.join(dir, 'run'));
      assert.equal(store.cases()[0].status, 'ready');
      assert.equal(store.cases()[0].proof.status, 'fixed');
      const { records, torn } = readJournal(store.path('journal.jsonl'));
      assert.equal(torn, 1);
      assert.equal(records.filter((r) => r.stage === 'shift' && r.decision === 'resumed').length, 1);
      assert.ok(records.some((r) => r.decision === 'resumed from checkpoint'));
    });
  }

  it('refuses a second shift, a second start and a resume of nothing', async () => {
    const dir = temp();
    const { deps, now } = makeWorld({ dir, world: [] });
    const options = { config: makeConfig(dir), runDir: path.join(dir, 'run'), deps, now };
    await assert.rejects(runShift({ ...options, resume: true }), /nothing to resume/);
    const lock = acquireLock(options.runDir);
    await assert.rejects(runShift(options), LockHeldError);
    lock.release();
    await runShift(options);
    await assert.rejects(runShift(options), /--resume/);
  });
});

it('writes a heartbeat with the case and the step', async () => {
  const run = await night({
    world: [plain('Lumen')], heartbeatMs: 5,
    readForm: () => new Promise((resolve) => { setTimeout(() => resolve([]), 60); }),
  });
  const beat = run.records.find((r) => r.stage === 'heartbeat' && r.receipt.current === 'form_read');
  assert.equal(beat.caseId, 'ashby:lumen:1');
});

it('replays a module from its saved answers', async () => {
  const run = async (ask) => [await ask('p', 1), await ask('p', 2)];
  assert.deepEqual(await play(run, []), { request: { prompt: 'p', input: 1 } });
  assert.deepEqual(await play(run, [{ value: 'a' }]), { request: { prompt: 'p', input: 2 } });
  assert.deepEqual(await play(run, [{ value: 'a' }, { value: 'b' }]), { value: ['a', 'b'] });
  assert.match((await play(run, [{ error: 'bad' }])).error.message, /bad/);
});

// ---------- Nothing is sent ----------

function importsOf(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const text = readFileSync(file, 'utf8');
  for (const [, target] of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
    if (target.endsWith('.mjs')) importsOf(path.resolve(path.dirname(file), target), seen);
  }
  return seen;
}

it('no code the night can reach imports the outbox or a mailer', () => {
  const files = ['shift', 'export-log', 'config', 'journal', 'store', 'model'].flatMap((name) => [...importsOf(path.join(ROOT, `src/night/${name}.mjs`))]);
  assert.ok(files.some((file) => file.endsWith('src/forms/fill.mjs')), 'the walk follows imports');
  for (const file of files) {
    assert.ok(!file.includes(`${path.sep}outbox${path.sep}`), `${file} is reachable from src/night`);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /['"]nodemailer|['"][^'"]*\/outbox\//, file);
  }
  assert.doesNotMatch(readFileSync(path.join(ROOT, 'src/night/shift.mjs'), 'utf8'), /openForReview/);
});

// ---------- Settings ----------

describe('settings', () => {
  const read = (patch, env = {}) => readConfig({ stopAt: '07:00', maxModelCalls: 10, home: '~/.vesper', ...patch }, { env, now: START });

  it('reads the example file', () => {
    const config = loadConfig(path.join(ROOT, 'vesper.config.example.json'), { env: {}, now: START });
    assert.equal(config.home, path.join(homedir(), '.vesper'));
    assert.equal(read({}).builder.reviewer, 'claude');
    assert.equal(read({ builder: { reviewer: 'codex' } }).builder.reviewer, 'codex');
    assert.throws(() => read({ builder: { reviewer: 'wrong' } }), /builder.reviewer/);
    assert.equal(config.models.crew, 'claude-opus-5-6');
    assert.equal(read({}, { VESPER_HOME: '/data/vesper' }).home, '/data/vesper');
  });

  it('names every mistake in plain words', () => {
    const cases = [
      [{ stopAt: 'late' }, /"stopAt" must be a clock time/], [{ maxModelCalls: 0 }, /"maxModelCalls" must be a whole number/],
      [{ maxFinalists: 99 }, /"maxFinalists"/], [{ models: { crew: 'rm -rf' } }, /"models.crew"/], [{ tirion: { path: '/no/tirion' } }, /no such file/],
      [{ tirion: { path: './tirion' } }, /full path/], [{ sonar: { projectKey: 'a', token: 'x' } }, /environment variable/],
      [{ sonar: { projectKey: 'a', baseUrl: 'http://x.example' } }, /https/], [{ home: 'here' }, /full folder path/],
      [{ home: path.join(ROOT, 'private') }, /inside the Vesper code/], [{ maxModelCall: 3 }, /does not know these settings: maxModelCall/],
    ];
    for (const [patch, message] of cases) assert.throws(() => read(patch), (error) => error instanceof ConfigError && message.test(error.message), JSON.stringify(patch));
    assert.throws(() => read({ maxFinalists: 0, stopAt: 5 }), /stopAt[\s\S]*maxFinalists/);
    assert.throws(() => loadConfig('/no/such/file.json'), /cp vesper.config.example.json/);
  });

  it('takes a clock time as the next one, and keeps runs out of the repo', () => {
    const next = new Date(readStopAt('07:05', START));
    assert.deepEqual([next.getHours(), next.getMinutes()], [7, 5]);
    assert.ok(next.getTime() > START && next.getTime() <= START + 24 * HOUR);
    assert.equal(runFolder('runs/a', '/data/vesper'), '/data/vesper/runs/a');
    assert.throws(() => runFolder(path.join(ROOT, 'runs/a'), '/data/vesper'), /private data/);
  });

  it('reads the command line', () => {
    assert.deepEqual(readArgs(['--config', 'c', '--run', 'r', '--practice']), { config: 'c', run: 'r', resume: false, practice: true });
    assert.equal(readArgs(['--run', 'r']), null);
    assert.equal(readArgs(['--config', 'c', '--run', 'r', '--send']), null);
  });
});

// ---------- The public log ----------

describe('export', () => {
  const contact = (id, text) => ({ id, kind: 'contact', text, source: { type: 'answer', quote: text }, status: 'confirmed' });
  const facts = [
    contact('f_name', 'Ada Moss'), contact('f_mail', 'Email: ada@moss.dev'), contact('f_phone', '+1 (415) 555-0134'),
    { id: 'f_p', kind: 'project', text: 'Built a log parser that reads files quickly', source: { type: 'resume', quote: 'log parser' }, status: 'confirmed' },
  ];
  const makeRun = (records) => {
    const dir = path.join(temp(), 'run-1');
    const store = new RunStore(dir);
    let at = START;
    const journal = new Journal({ file: store.path('journal.jsonl'), runId: 'run-1', now: () => new Date(at) });
    for (const { minutes = 5, ...record } of records) {
      at += minutes * 60_000;
      journal.record(record);
    }
    journal.close();
    store.saveState({ runId: 'run-1', status: 'finished', endReason: 'nothing useful was left to do', endedAt: new Date(at).toISOString() });
    store.saveCase('ashby:lumen:1', { job: { company: 'Lumen' }, status: 'ready' });
    writeJsonAtomic(store.path('profile.json'), { version: 1, facts, answers: [] });
    return dir;
  };

  it('removes private details and counts only the time it was running', () => {
    const secret = `failed: Ada wrote ada@moss.dev and other@x.org, call 415.555.0134, ${homedir()}/a, built a log parser that broke`;
    const dir = makeRun([
      { stage: 'shift', decision: 'started' },
      { stage: 'heartbeat', decision: 'working', receipt: { current: 'form_read' } },
      { stage: 'form', caseId: 'ashby:lumen:1', decision: secret, receipt: { unit: 'form:ashby:lumen:1', draft: 'Dear team' }, elapsedMs: 4000 },
      { stage: 'shift', decision: 'resumed', minutes: 120 },
      { stage: 'shift', decision: 'finished: done' },
    ]);
    const { files, summary } = exportLog({ runDir: dir });
    assert.deepEqual([summary.unattendedHours, summary.restarts], [0.25, 1]);
    assert.deepEqual(files.map((file) => path.relative(dir, file)), ['public/timeline.md', 'public/log.jsonl']);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      assert.doesNotMatch(text, /Ada|Moss|moss\.dev|x\.org|555|log parser|Dear team/);
      assert.ok(!text.includes(homedir()));
      assert.match(text, /Lumen/);
    }
    const steps = readFileSync(files[1], 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(steps.length, 6);
    assert.equal(steps[3].elapsedMs, 4000);
  });

  it('writes nothing when a contact detail is left', () => {
    const dir = makeRun([{ stage: 'shift', decision: 'started' }, { stage: 'form', decision: 'done', receipt: { unit: 'form:ada@moss.dev' } }]);
    assert.throws(() => exportLog({ runDir: dir }), (error) => error instanceof LeakError && /f_mail/.test(error.message) && !error.message.includes('moss'));
    assert.ok(!existsSync(path.join(dir, 'public')));
  });

  it('exports a real night', async () => {
    const run = await night({ world: [plain('Lumen')] });
    const { files, summary } = exportLog({ runDir: run.runDir });
    assert.equal(summary.aiCalls, 4);
    assert.match(readFileSync(files[0], 'utf8'), /\*\*writer\*\* \(Lumen, writer\)/);
  });
});

// ---------- The doctor ----------

describe('doctor', () => {
  const outputs = {
    'claude auth status': '{"loggedIn":true}', 'git --version': 'git version 2', 'git config --global user.email': 'a@b.c', 'git config --global user.name': 'A',
    'pmset -g batt': "Now drawing from 'AC Power'", 'pmset -g': ' SleepDisabled\t0\n sleep                0\n',
  };
  const healthy = (changes = {}) => ({
    run: async (command, args) => {
      const key = [command, ...args].join(' ');
      return { code: 0, stdout: '', stderr: '', ...(key in outputs ? { stdout: outputs[key] } : {}), ...changes[key] };
    },
    runTirion: async () => ({ text: 'ready', exitCode: 1 }),
    checkSandbox: async () => ({ ok: true, reason: null }),
    openChromium: async () => {},
    isTokenValid: async () => true,
    getProject: async ({ projectKey }) => ({ key: projectKey, qualifier: 'TRK' }),
    freeDisk: () => 50 * 1024 ** 3,
    isProfileReady: () => true,
    nodeVersion: '22.18.0',
    env: { SONAR_TOKEN: 't' },
  });
  const config = () => makeConfig(temp(), { sonar: { projectKey: 'k', baseUrl: 'https://sonarcloud.io', tokenEnv: 'SONAR_TOKEN', scanner: 'sonar-scanner' } });
  const wrong = async (deps) => (await runDoctor({ config: config(), deps })).results.filter((result) => !result.ok);

  it('says OK on every line when all is well', async () => {
    const { results, ok } = await runDoctor({ config: config(), deps: healthy() });
    assert.equal(ok, true, results.map(toLine).join('\n'));
    assert.equal(results.length, 13);
    assert.ok(!results.some((r) => r.name === 'Codex'));
    assert.ok(results.every((result) => toLine(result).startsWith('OK')));
  });

  it('checks the project identity even with a valid token', async () => {
    const settings = config();
    settings.sonar.organization = 'expected';
    for (const project of [{ key: 'k', organization: 'other' }, { key: 'wrong', organization: 'expected' }]) {
      const result = await checkSonar({ config: settings, ...healthy(), getProject: async () => ({ ...project, qualifier: 'TRK' }) });
      assert.equal(result.ok, false);
      assert.match(result.detail, /does not match/);
    }
  });

  it('names the command that fixes each problem', async () => {
    const cases = [
      [{ ...healthy(), nodeVersion: '22.17.9' }, 'Node.js', 'brew install node'],
      [{ ...healthy(), runTirion: async () => { throw Object.assign(new Error('x'), { kind: 'login' }); } }, 'Tirion', 'tirion auth login'],
      [healthy({ 'claude auth status': { code: 1, stdout: '{"loggedIn":false}' } }), 'Claude', 'claude auth login'],
      [healthy({ 'gh auth status': { code: 1 } }), 'GitHub CLI', 'gh auth login'],
      [healthy({ 'git config --global user.email': { stdout: '' } }), 'Git', 'git config --global user.email "you@example.com"'],
      [{ ...healthy(), openChromium: async () => { throw new Error('no browser'); } }, 'Browser', 'npx playwright install chromium'],
      [healthy({ 'pnpm --version': { code: 127 } }), 'Package tools', 'npm install -g pnpm@10'],
      [{ ...healthy(), freeDisk: () => 1024 ** 3 }, 'Disk space', 'du -sh ~/* | sort -h'],
      [healthy({ 'pmset -g batt': { stdout: "Now drawing from 'Battery Power'" } }), 'Power', 'npm run doctor'],
      [healthy({ 'pmset -g': { stdout: ' sleep   1 (sleep prevented by caffeinate)' } }), 'Sleep', 'sudo pmset -c sleep 0'],
      [{ ...healthy(), isProfileReady: () => false }, 'Profile', 'npm start'],
      [{ ...healthy(), env: {} }, 'SonarQube', 'export SONAR_TOKEN="your token"'],
      [healthy({ 'sonar-scanner --version': { code: 127 } }), 'SonarQube', 'brew install sonar-scanner'],
      [{ ...healthy(), checkSandbox: async () => ({ ok: false, reason: 'blocked' }) }, 'Sandbox', 'npm run doctor'],
    ];
    for (const [deps, name, fix] of cases) assert.deepEqual((await wrong(deps)).map((result) => [result.name, result.fix]), [[name, fix]], name);
  });

  it('exits 1 for a required problem and 0 without Codex', async () => {
    const file = path.join(temp(), 'config.json');
    writeFileSync(file, JSON.stringify({ stopAt: '07:00', maxModelCalls: 5, sonar: { projectKey: 'k' } }));
    let text = '';
    const run = (deps, target = file) => doctor(['--config', target], { deps, write: (part) => { text += part; } });
    assert.equal(await run(healthy({ 'codex login status': { code: 1 } })), 0);
    assert.doesNotMatch(text, /Codex/);
    writeFileSync(file, JSON.stringify({ stopAt: '07:00', maxModelCalls: 5, builder: { reviewer: 'codex' }, sonar: { projectKey: 'k' } }));
    assert.equal(await run(healthy({ 'codex login status': { code: 1 } })), 0);
    assert.match(text, /NOTE {2}Codex \(optional\)/);
    assert.equal(await run(healthy({ 'gh auth status': { code: 1 } })), 1);
    assert.equal(await run(healthy(), '/no/config.json'), 1);
    assert.match(text, /WRONG Settings/);
  });
});
