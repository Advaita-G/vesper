import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  STEPS, branchName, fileCommand, proveBug, readResults, searchWords,
} from '../../src/builder/fix.mjs';
import { runProcess } from '../../src/builder/sandbox.mjs';
import { TirionError } from '../../src/builder/tirion.mjs';

const BUGGY = '/** Adds two numbers. */\nexport const add = (a, b) => a - b;\n';
const FIXED = BUGGY.replace('a - b', 'a + b');
const TEST = `import assert from 'node:assert/strict';
import { it } from 'node:test';
import { add } from '../src/add.mjs';
it('adds', () => assert.equal(add(1, 2), 3));
it('keeps zero', () => assert.equal(add(1, 0), 1));
`;
const REPORT = { found: true, title: 'add subtracts the second number', user_impact: 'wrong sums', promise: { file: 'src/add.mjs', line: 1, quote: 'Adds two   numbers.' } };
const PASS = { ok: true, reviewer: 'codex', realBug: true, blocking: [], notes: [], reason: '' };

const put = (dir, file, text) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};

// This fixture is our own code, so these tests run it without the sandbox. NODE_TEST_CONTEXT would change the nested report.
const { NODE_TEST_CONTEXT, ...env } = process.env;
const run = (command, args, { cwd, timeoutMs }) => runProcess(command, args, { cwd, timeoutMs, env });

async function mustRun(dir, ...args) {
  const reply = await run('git', args, { cwd: dir, timeoutMs: 20_000 });
  assert.equal(reply.code, 0, reply.stderr);
  return reply.stdout.trim();
}

async function prepareRepo({ dir }) {
  put(dir, 'src/add.mjs', BUGGY);
  put(dir, 'package.json', '{"type":"module"}\n');
  put(dir, 'test/old.test.mjs', "import { it } from 'node:test';\nit('old', () => {});\n");
  await mustRun(dir, 'init', '--quiet', '-b', 'main');
  await mustRun(dir, 'config', 'user.name', 'Test');
  await mustRun(dir, 'config', 'user.email', 'test@example.com');
  await mustRun(dir, 'add', '-A');
  await mustRun(dir, '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'first');
  const testCommand = { command: 'node', args: ['--test'], runner: { name: 'node', flags: [] } };
  return { ok: true, reason: '', commit: await mustRun(dir, 'rev-parse', 'HEAD'), testCommand, typecheckCommand: null, baseline: { ok: true, detail: 'ok' } };
}

const writesTest = (dir) => {
  put(dir, 'test/add.test.mjs', TEST);
  put(dir, '.serena/cache.json', '{}');
  return JSON.stringify(REPORT);
};
const writesFix = (dir) => {
  put(dir, 'src/add.mjs', FIXED);
  put(dir, '.serena/cache.json', '{}');
};

/** jobs are what Tirion does, one per call. It always ends like the real one can: exit 1 and "incomplete". */
function setup({ jobs = [writesTest, writesFix], ...deps } = {}) {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'vesper-fix-')), 'repo');
  const prompts = [];
  const steps = [];
  const runTirion = async ({ workspace, prompt }) => {
    prompts.push(prompt);
    const text = await jobs[prompts.length - 1](workspace);
    return { exitCode: 1, outcome: 'incomplete', sessionId: 's', text: text ?? '', timedOut: false };
  };
  const options = {
    repo: { name: 'org/lib' },
    dir,
    onStep: (progress) => { steps.push(progress); },
    deps: {
      sandboxAvailable: async () => true, prepareRepo, runTirion, run, reviewFix: async () => PASS, ghJson: assert.fail,
      alreadyReported: async () => ({ reported: false, matches: [] }), sonar: async () => ({ ok: true, status: 'OK', findings: [] }), ...deps,
    },
  };
  return { dir, prompts, steps, options };
}

const failedCheck = (proof) => proof.checks.find((item) => !item.ok)?.name;

describe('proveBug', () => {
  it('proves a fix and commits only the source file and the test', async () => {
    const { dir, options, steps, prompts } = setup();
    const proof = await proveBug(options);
    assert.equal(proof.status, 'fixed', proof.reason);
    assert.deepEqual(proof.checks.map((item) => item.name), ['baseline', 'test_fails_first', 'fix_passes', 'full_suite', 'fails_without_fix', 'review', 'sonar']);
    assert.deepEqual(steps.map((item) => item.step), STEPS);
    assert.equal(proof.testFile, 'test/add.test.mjs');
    assert.equal(proof.promise.file, 'src/add.mjs');
    assert.match(proof.diff, /\+export const add = \(a, b\) => a \+ b;/);
    assert.match(prompts[1], /The locked test file is: test\/add\.test\.mjs/);
    assert.equal(await mustRun(dir, 'branch', '--show-current'), 'vesper/add-subtracts-the-second-number');
    assert.deepEqual((await mustRun(dir, 'diff', '--name-only', proof.commit, 'HEAD')).split('\n'), ['src/add.mjs', 'test/add.test.mjs']);
    assert.equal(await mustRun(dir, 'status', '--porcelain'), '');
    assert.equal(existsSync(`${dir}-without-fix`), false);
  });

  it('finishes a fresh repair only after the matching scan, without a replay or second try', async () => {
    const { dir, options, prompts, steps } = setup();
    delete options.deps.sonar; // run the real gate lookup with local service responses
    options.deps.scan = async ({ files }) => {
      assert.equal(steps.at(-1).step, 'review');
      assert.deepEqual(files, ['src/add.mjs']);
      return { scanId: 'fresh' };
    };
    options.deps.sonarConfig = {
      projectKey: 'patches',
      fetchJson: async (url) => {
        const { pathname, searchParams } = new URL(url);
        if (pathname === '/api/project_analyses/search') return { analyses: [
          { projectVersion: 'fresh-after', key: 'verified' }, { projectVersion: 'fresh-before', key: 'base' },
        ] };
        if (pathname === '/api/issues/search') return { issues: [] };
        assert.equal(searchParams.get('analysisId'), 'verified');
        assert.equal(searchParams.has('projectKey'), false);
        return { projectStatus: { status: 'OK' } };
      },
    };
    const proof = await proveBug(options);
    assert.equal(proof.status, 'fixed', proof.reason);
    assert.deepEqual(steps.map((item) => item.step), STEPS);
    assert.equal(steps.at(-1).state.done['sonar#1'].analysisId, 'verified');
    assert.equal(prompts.length, 2);
    assert.equal(proof.attempts, 1);
    assert.equal(await mustRun(dir, 'rev-parse', 'HEAD'), steps.at(-1).state.done.commit.headCommit);
  });

  it('measures a saved Vitest patch before Sonar and refuses stale or missing results', async () => {
    const original = setup();
    await proveBug(original.options);
    put(original.dir, '.git/info/exclude', 'node_modules/\n');
    const saved = original.steps.find(({ step }) => step === 'review').state;
    saved.done.baseline.testCommand.runner = { name: 'vitest', flags: ['--config', 'unit.config.ts'] };
    for (const fails of [true, false]) {
      const { deps } = original.options;
      deps.sonarConfig = { projectKey: 'test' };
      const report = 'SF:src/add.mjs\nDA:2,1\nend_of_record\n';
      let measured = false;
      let checked = false;
      deps.run = async (cmd, args, opts) => {
        if (cmd === '/usr/bin/env') {
          assert.equal(opts.network, false);
          assert.ok(args.includes('unit.config.ts') && args.includes('--coverage.reporter=lcovonly'));
          measured = true;
          const folder = args.find((arg) => arg.startsWith('--coverage.reportsDirectory=')).split('=')[1];
          put(opts.cwd, folder + '/lcov.info', fails ? '' : report + 'SF:other.js\nDA:2,0\nend_of_record\n');
          return { code: 0, stdout: '', stderr: '' };
        }
        return run(cmd, args, opts);
      };
      deps.sonar = async ({ lcov }) => {
        assert.equal(lcov, report);
        checked = true;
        return { ok: true, status: 'OK' };
      };
      put(original.dir, 'node_modules/@vitest/coverage-v8/package.json', '{}');
      put(original.dir, 'coverage/lcov.info', report);
      const result = await proveBug({ ...original.options, saved });
      assert.ok(measured);
      assert.equal(checked, !fails);
      assert.equal(result.status, fails ? 'none' : 'fixed', result.reason);
    }
  });

  it('finds the test from git when Tirion gives no JSON and already committed it', async () => {
    const silent = async (dir) => {
      writesTest(dir);
      await mustRun(dir, 'add', 'test');
      await mustRun(dir, '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'x');
    };
    const proof = await proveBug(setup({ jobs: [silent, writesFix] }).options);
    assert.equal(proof.status, 'fixed', proof.reason);
    assert.deepEqual(proof.promise, { file: '', line: 0, quote: '' });
  });

  it('rejects bad work in the search', async () => {
    const cases = [
      [() => '{"found": false}', /no bug/],
      [() => {}, /found 0/],
      [(dir) => { writesTest(dir); put(dir, 'test/two.test.mjs', TEST); }, /found 2/],
      [(dir) => { writesTest(dir); writesFix(dir); }, /changed existing files/],
      [(dir) => put(dir, 'test/add.test.mjs', TEST.replace('3', '-1').replace('0), 1', '0), 1')), /does not fail/],
      [(dir) => put(dir, 'test/add.test.mjs', TEST.replace('../src/add.mjs', '../src/nope.mjs')), /other than an assertion/],
      [(dir) => put(dir, 'test/add.test.mjs', TEST.replace('0), 1', '0), 7')), /no neighboring case/],
    ];
    for (const [job, reason] of cases) {
      const proof = await proveBug(setup({ jobs: [job] }).options);
      assert.equal(proof.status, 'none');
      assert.match(proof.reason, reason);
    }
  });

  it('rejects a fix that breaks the rules', async () => {
    const cases = [
      [(dir) => { writesFix(dir); put(dir, 'test/add.test.mjs', `${TEST}\n`); }, /locked test/],
      [(dir) => { writesFix(dir); rmSync(path.join(dir, 'test/add.test.mjs')); }, /locked test/],
      [(dir) => { writesFix(dir); put(dir, 'test/old.test.mjs', ''); }, /not source code: test\/old/],
      [(dir) => { writesFix(dir); put(dir, 'package.json', '{"type":"module","x":1}'); }, /not source code: package.json/],
      [(dir) => { writesFix(dir); for (let i = 0; i < 6; i += 1) put(dir, `src/n${i}.mjs`, '//\n'); }, /7 files/],
      [(dir) => put(dir, 'src/add.mjs', FIXED + '// x\n'.repeat(260)), /lines, the limit/],
      [() => {}, /no source file/],
    ];
    for (const [job, reason] of cases) {
      const proof = await proveBug(setup({ jobs: [writesTest, job] }).options);
      assert.equal(failedCheck(proof), 'fix_passes');
      assert.match(proof.reason, reason);
      assert.equal(proof.branch, '');
    }
  });

  it('rejects a fix that is not what makes the test pass', async () => {
    let runs = 0;
    // The test passes in the copy without the fix, as if something ignored by git made it pass.
    const tampered = async (command, args, options) => {
      const reply = await run(command, args, options);
      if (!options.cwd.endsWith('-without-fix') || command !== 'node') return reply;
      runs += 1;
      return { ...reply, code: 0, stdout: '<testcase name="adds"/><testcase name="keeps zero"/>' };
    };
    const proof = await proveBug(setup({ run: tampered }).options);
    assert.equal(runs, 1);
    assert.equal(failedCheck(proof), 'fails_without_fix');
  });

  it('sends blocking findings back once and runs every check again', async () => {
    const answers = [{ ...PASS, ok: false, blocking: [{ input: 'add(1n, 2n)' }], reason: 'no' }, PASS];
    const { options, prompts, steps } = setup({ jobs: [writesTest, writesFix, (dir) => put(dir, 'src/add.mjs', `${FIXED}// more\n`)], reviewFix: async () => answers.shift() });
    const proof = await proveBug(options);
    assert.equal(proof.status, 'fixed', proof.reason);
    assert.equal(proof.attempts, 2);
    assert.match(prompts[2], /add\(1n, 2n\)/);
    assert.equal(steps.filter((item) => item.step === 'fails_without_fix').length, 2);
    assert.match(proof.diff, /more/);
  });

  it('gives up after two tries, and at once when SonarQube is not configured', async () => {
    const gate = { ok: false, status: 'ERROR', findings: [{ rule: 'js:S1', message: 'bad' }] };
    const twice = setup({ jobs: [writesTest, writesFix, writesFix], sonar: async () => gate });
    const proof = await proveBug(twice.options);
    assert.equal(failedCheck(proof), 'sonar');
    assert.equal(proof.attempts, 2);
    assert.match(twice.prompts[2], /js:S1/);

    const missing = await proveBug(setup({ sonar: async () => ({ ok: false, status: 'not_configured' }) }).options);
    assert.equal(missing.attempts, 1);
    assert.match(missing.reason, /not_configured/);
  });

  it('stops on a known bug, a false bug, a spent budget, a missing program and a missing sandbox', async () => {
    const cases = [
      [{ alreadyReported: async () => ({ reported: true, matches: [{ url: 'u' }] }) }, /already be reported/],
      [{ reviewFix: async () => ({ ...PASS, ok: false, realBug: false, blocking: [{}] }) }, /not a real bug/],
      [{ budget: { reserve: () => ({ ok: false, reason: 'budget_spent' }) } }, /budget_spent/],
      [{ runTirion: async () => { throw new TirionError('missing', 'Tirion could not start'); } }, /could not start/],
      [{ sandboxAvailable: async () => false, prepareRepo: assert.fail }, /sandbox/],
    ];
    for (const [deps, reason] of cases) {
      const proof = await proveBug(setup(deps).options);
      assert.equal(proof.status, 'none');
      assert.match(proof.reason, reason);
    }
  });

  it('ends a try at its deadline', async () => {
    let clock = 0;
    const slow = (dir) => { clock += 21 * 60_000; return writesTest(dir); };
    const proof = await proveBug(setup({ jobs: [slow], now: () => clock }).options);
    assert.match(proof.reason, /longer than 20 minutes/);
  });

  it('goes on after a restart at any step without repeating finished work', async () => {
    for (const stop of ['find_bug', 'fix_bug', 'review', 'sonar']) {
      const { options, prompts, dir } = setup();
      let saved;
      const onStep = (progress) => {
        saved = JSON.parse(JSON.stringify(progress.state));
        if (progress.step === stop) throw new Error('killed');
      };
      await assert.rejects(proveBug({ ...options, onStep }), /killed/);
      const before = prompts.length;
      put(dir, 'src/add.mjs', 'half written');
      const proof = await proveBug({ ...options, saved, deps: { ...options.deps, prepareRepo: assert.fail } });
      assert.equal(proof.status, 'fixed', `${stop}: ${proof.reason}`);
      assert.equal(before + (stop === 'find_bug' ? 1 : 0), prompts.length);
      assert.equal(readFileSync(path.join(dir, 'src/add.mjs'), 'utf8'), FIXED);
    }
  });
});

describe('test reports', () => {
  it('reads vitest and jest, and a file that did not load', () => {
    const report = { testResults: [{ status: 'failed', assertionResults: [
      { fullName: 'a', status: 'failed', failureMessages: ['AssertionError: expected 1 to be 2'] }, { fullName: 'b', status: 'passed' }, { fullName: 'c', status: 'pending' }] },
    { status: 'failed', assertionResults: [] }] };
    assert.deepEqual(readResults('vitest', `noise {\n${JSON.stringify(report)}`), [
      { name: 'a', ok: false, assertion: true }, { name: 'b', ok: true, assertion: false }, { name: 'loading the test file', ok: false, assertion: false }]);
    assert.deepEqual(readResults('jest', 'crashed'), []);
  });

  it('reads mocha and pytest', () => {
    const mocha = { passes: [{ fullTitle: 'p' }], failures: [{ fullTitle: 'f', err: { code: 'ERR_ASSERTION', message: 'x' } }] };
    assert.deepEqual(readResults('mocha', JSON.stringify(mocha)).map((item) => item.assertion), [false, true]);
    const pytest = 'PASSED t.py::a\nFAILED t.py::b - assert 1 == 2\nFAILED t.py::c - KeyError: 1\nERROR t.py::d - x\n2 failed';
    assert.deepEqual(readResults('pytest', pytest).map((item) => [item.ok, item.assertion]), [[true, false], [false, true], [false, false], [false, false]]);
  });

  it('builds the command for one file', () => {
    const testCommand = { command: 'npm', args: ['run', 'test'], runner: { name: 'vitest', flags: ['--config', 'u.ts'] } };
    assert.deepEqual(fileCommand(testCommand, 'a.test.ts'), { command: 'node_modules/.bin/vitest', args: ['run', '--config', 'u.ts', '--reporter=json', 'a.test.ts'] });
  });
});

it('makes a short branch name and search words from a title', () => {
  assert.equal(branchName('Fix: `stream()` drops the last CRLF line, always'), 'vesper/fix-stream-drops-the-last-crlf');
  assert.equal(branchName('???'), 'vesper/fix');
  assert.deepEqual(searchWords('stream drops the last chunk when CRLF is split'), ['stream', 'drops', 'chunk']);
});
