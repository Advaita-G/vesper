import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { reviewFix } from '../../src/builder/review.mjs';
import { waitForGate } from '../../src/builder/sonar.mjs';
import { TirionError, lastJsonObject, runTirion } from '../../src/builder/tirion.mjs';
import { makeScan } from '../../src/night/shift.mjs';

const reply = (patch = {}) => ({ code: 0, stdout: '', stderr: '', timedOut: false, ...patch });

describe('lastJsonObject', () => {
  it('finds the last object among prose, code and braces in strings', () => {
    assert.deepEqual(lastJsonObject('if (a) { b } {"x":1} then ```json\n{"y":"}{\\"","z":{"n":2}}\n```'), { y: '}{"', z: { n: 2 } });
  });

  it('returns null when there is none', () => {
    for (const text of ['', undefined, 'none', '{"cut": ', '{ not json }']) assert.equal(lastJsonObject(text), null);
  });
});

describe('runTirion', () => {
  const job = { workspace: '/work/repo', prompt: 'fix it', timeoutMs: 90_000 };

  it('passes the flags, the prompt on stdin and the model settings', async () => {
    let seen;
    const stdout = JSON.stringify({ session_id: 's1', outcome: { status: 'completed' }, final_text: 'done' });
    const result = await runTirion({ ...job, env: { TIRION_BUILD_BASE_MODEL: 'other' }, execute: async (...call) => { seen = call; return reply({ stdout }); } });
    assert.deepEqual(result, { exitCode: 0, outcome: 'completed', sessionId: 's1', text: 'done', timedOut: false });
    const [command, args, options] = seen;
    assert.equal(command, 'tirion');
    assert.deepEqual(args, ['-C', '/work/repo', '--mode', 'build', '--timeout', '90', '--prompt', '-', '--format', 'result-json',
      '--prompt-permission-mode', 'allow-and-record']);
    assert.equal(options.input, 'fix it');
    assert.equal(options.env.TIRION_BUILD_PROVIDER_PROFILE, 'claude_code');
    assert.equal(options.env.TIRION_BUILD_BASE_MODEL, 'other');
  });

  it('does not treat exit 1 with "incomplete" as an error, even if the text mentions a login', async () => {
    const stdout = JSON.stringify({ session_id: 's', outcome: { status: 'incomplete' }, final_text: 'fixed the login' });
    const result = await runTirion({ ...job, execute: async () => reply({ code: 1, stdout, stderr: 'login' }) });
    assert.equal(result.exitCode, 1);
    assert.equal(result.outcome, 'incomplete');
  });

  it('survives missing JSON and reports a timeout', async () => {
    const result = await runTirion({ ...job, execute: async () => reply({ code: null, timedOut: true, stdout: 'cut {' }) });
    assert.deepEqual(result, { exitCode: null, outcome: null, sessionId: null, text: '', timedOut: true });
  });

  it('has its own errors for a missing program and a login problem', async () => {
    const missing = async () => { throw Object.assign(new Error('spawn'), { code: 'ENOENT' }); };
    const login = async () => reply({ code: 1, stderr: 'claude_code is not signed in' });
    await assert.rejects(runTirion({ ...job, execute: missing }), (error) => error instanceof TirionError && error.kind === 'missing');
    await assert.rejects(runTirion({ ...job, execute: login }), (error) => error instanceof TirionError && error.kind === 'login');
  });

  it('does not hand over secrets', async () => {
    process.env.VESPER_TEST_TOKEN = 'secret';
    let env;
    await runTirion({ ...job, execute: async (command, args, options) => { env = options.env; return reply(); } });
    delete process.env.VESPER_TEST_TOKEN;
    assert.equal('VESPER_TEST_TOKEN' in env, false);
  });
});

describe('reviewFix', () => {
  const pass = '{"merge": true, "real_bug": true, "blocking": [], "notes": ["ok"]}';
  const codex = (answer, patch) => async (command, args) => {
    assert.equal(command, 'codex');
    if (args[0] === 'exec' && answer !== null) writeFileSync(args[args.indexOf('-o') + 1], answer);
    return reply(args[0] === 'exec' ? patch : {});
  };

  it('reviews on the crew plan without probing a second provider', async () => {
    const commands = [];
    const run = async (command, args) => {
      commands.push(command);
      assert.equal(args[args.indexOf('--tools') + 1], 'Read,Grep,Glob');
      assert.equal(args[args.indexOf('--model') + 1], 'crew-model');
      assert.ok(args.includes('--no-session-persistence'));
      return reply({ stdout: JSON.stringify({ type: 'result', result: pass }) });
    };
    const verdict = await reviewFix({ dir: tmpdir(), run, model: 'crew-model' });
    assert.deepEqual(commands, ['claude']);
    assert.equal(verdict.ok, true);
    assert.equal(verdict.reviewer, 'claude');
  });

  it('uses codex read-only when explicitly requested and signed in', async () => {
    let args;
    const run = async (command, list, options) => {
      if (list[0] === 'exec') args = list;
      return codex(pass)(command, list, options);
    };
    const result = await reviewFix({ dir: tmpdir(), reviewer: 'codex', run });
    assert.equal(result.ok, true);
    assert.equal(result.reviewer, 'codex');
    assert.deepEqual(args.slice(0, 10), ['exec', '-s', 'read-only', '-C', tmpdir(), '-m', 'gpt-6.3-astra', '-c', 'model_reasoning_effort=high', '--skip-git-repo-check']);
    assert.equal(args.at(-1), '-');
  });

  it('falls back to claude with read-only tools when codex is missing or signed out', async () => {
    for (const absent of [() => reply({ code: 1 }), () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); }]) {
      let args;
      const run = async (command, list) => {
        if (command === 'codex') return absent();
        args = list;
        return reply({ stdout: JSON.stringify({ type: 'result', result: pass }) });
      };
      const result = await reviewFix({ dir: tmpdir(), reviewer: 'codex', run });
      assert.equal(result.ok, true);
      assert.equal(result.reviewer, 'claude');
      assert.equal(args[args.indexOf('--tools') + 1], 'Read,Grep,Glob');
    }
  });

  it('does not pass without a clear yes', async () => {
    const answers = [null, 'looks good', '{"merge": true}', '{"merge": true, "real_bug": false, "blocking": []}', '{"merge": true, "real_bug": true, "blocking": [{"input": "a"}]}'];
    for (const answer of answers) assert.equal((await reviewFix({ dir: tmpdir(), reviewer: 'codex', run: codex(answer) })).ok, false, answer);
    assert.equal((await reviewFix({ dir: tmpdir(), reviewer: 'codex', run: codex(pass, { timedOut: true }) })).ok, false);
    assert.equal((await reviewFix({ dir: tmpdir(), reviewer: 'codex', run: codex(pass, { code: 1 }) })).ok, false);
  });
});

describe('waitForGate', () => {
  const gate = (status, conditions = []) => ({ projectStatus: { status, conditions } });
  const setup = (gates, issues = []) => {
    let clock = 0;
    const urls = [];
    const fetchJson = async (url) => {
      urls.push(url);
      if (url.includes('issues/search')) return { issues };
      const next = gates.length > 1 ? gates.shift() : gates[0];
      if (next instanceof Error) throw next;
      return next;
    };
    return { urls, options: { projectKey: 'p', branch: 'b', fetchJson, now: () => clock, wait: async (ms) => { clock += ms; }, timeoutMs: 20_000 } };
  };

  it('waits for the analysis and passes only on OK', async () => {
    const { options, urls } = setup([Object.assign(new Error('404'), { status: 404 }), gate('NONE'), gate('OK')]);
    assert.deepEqual(await waitForGate(options), { ok: true, status: 'OK', findings: [] });
    assert.match(urls[0], /api\/qualitygates\/project_status\?projectKey=p&branch=b$/);
  });

  it('waits past a stale green result and reads the exact patch verdict by analysis ID', async () => {
    const analyses = (prefix, before = prefix) => ({ analyses: [
      { key: 'exact', projectVersion: prefix + '-after' }, { projectVersion: before + '-before' },
    ] });
    const { options, urls } = setup([analyses('old'), analyses('ours'), gate('ERROR')]);
    const result = await waitForGate({ ...options, scanId: 'ours' });
    assert.equal(result.ok, false);
    assert.equal(result.analysisId, 'exact');
    assert.equal(result.status, 'ERROR');
    assert.equal(urls.filter((s) => s.includes('project_analyses')).length, 2);
    assert.match(urls[2], /project_status\?analysisId=exact$/);
    const mismatch = setup([analyses('ours', 'interrupted'), gate('OK')]);
    assert.equal((await waitForGate({ ...mismatch.options, scanId: 'ours' })).status, 'wrong_baseline');
    assert.equal(mismatch.urls.length, 1);
    const stale = setup([analyses('another')]);
    assert.equal((await waitForGate({ ...stale.options, scanId: 'ours' })).status, 'timeout');
  });

  it('returns the exact findings of a failed gate', async () => {
    const failed = gate('ERROR', [{ status: 'ERROR', metricKey: 'new_bugs', actualValue: '1', errorThreshold: '0' }, { status: 'OK', metricKey: 'x' }]);
    const { options } = setup([failed], [{ rule: 'js:S1', message: 'bad', component: 'p:src/a.js', line: 3 }]);
    const result = await waitForGate(options);
    assert.equal(result.ok, false);
    assert.deepEqual(result.findings.map((item) => [item.rule, item.file, item.line]), [['new_bugs', null, null], ['js:S1', 'src/a.js', 3]]);
  });

  it('does not pass on a warning, a timeout, a refused token or no project', async () => {
    assert.equal((await waitForGate(setup([gate('WARN')]).options)).ok, false);
    assert.equal((await waitForGate(setup([gate('NONE')]).options)).status, 'timeout');
    assert.equal((await waitForGate(setup([Object.assign(new Error('no'), { status: 401 })]).options)).status, 'unauthorized');
    assert.deepEqual(await waitForGate({ fetchJson: assert.fail }), { ok: false, status: 'not_configured', findings: [] });
  });
});

describe('makeScan', () => {
  const sonar = { projectKey: 'fixes', organization: 'org', baseUrl: 'https://sonarcloud.io', scanner: 'sonar-scanner' };
  const makeRepo = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vesper-scan-'));
    const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(path.join(dir, 'src/a.js'), 'old\n');
    writeFileSync(path.join(dir, 'secret.txt'), 'not part of the change');
    writeFileSync(path.join(dir, 'sonar-project.properties'), 'sonar.exclusions=**');
    git('add', '-A');
    git('commit', '-qm', 'base');
    writeFileSync(path.join(dir, 'src/a.js'), 'new\n');
    writeFileSync(path.join(dir, 'src/b.js'), 'added\n');
    return { dir, commit: git('rev-parse', 'HEAD') };
  };
  const files = ['src/a.js', 'src/b.js'];

  it('uploads the old files first and the fixed files second, on the main branch', async () => {
    const uploads = [];
    const run = async (command, args, options) => {
      if (command === 'git') return { code: 0, stdout: execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }), stderr: '' };
      const seen = readdirSync(options.cwd, { recursive: true }).filter((name) => /\.\w+$/.test(name)).sort();
      const report = args.find((arg) => arg.startsWith('-Dsonar.javascript.lcov.reportPaths='));
      const coverage = report && readFileSync(report.split('=')[1], 'utf8');
      uploads.push({ args, coverage, seen, a: readFileSync(path.join(options.cwd, 'src/a.js'), 'utf8'), token: options.env.SONAR_TOKEN });
      return { code: 1, stdout: 'QUALITY GATE STATUS: FAILED', stderr: '' };
    };
    const safeRun = (...call) => run(...call).catch(() => ({ code: 128, stdout: '', stderr: '' })); // a new file has no old version
    const lcov = 'SF:src/a.js\nDA:1,2\nend_of_record\n';
    const { scanId } = await makeScan({ sonar, token: 't', run: safeRun })({ ...makeRepo(), files, lcov, timeoutMs: 1000 });
    assert.match(scanId, /^[a-f0-9]{24}$/);
    assert.deepEqual(uploads.map((u) => u.coverage), [undefined, lcov]);
    assert.deepEqual(uploads.map(({ a, seen, token }) => [a, seen, token]), [['old\n', ['src/a.js'], 't'], ['new\n', files, 't']]);
    assert.ok(uploads.every(({ args }) => !args.some((arg) => arg.includes('sonar.branch.name'))), 'no side branch: the free plan refuses it');
    const versions = uploads.map(({ args }) => args.find((arg) => arg.startsWith('-Dsonar.projectVersion=')));
    assert.deepEqual(versions, ['before', 'after'].map((suffix) => `-Dsonar.projectVersion=${scanId}-${suffix}`));
  });

  it('stops when the scanner gives no verdict', async () => {
    const run = async (command) => (command === 'git' ? { code: 0, stdout: 'x', stderr: '' } : { code: 2, stdout: '', stderr: 'Not authorized' });
    await assert.rejects(makeScan({ sonar, token: 't', run })({ ...makeRepo(), files, timeoutMs: 1000 }), /Not authorized/);
  });
});
