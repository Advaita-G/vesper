import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  SandboxError, buildProfile, checkSandbox, probeProblem, runProcess, runSandboxed, sandboxAvailable, toolchain,
} from '../../src/builder/sandbox.mjs';

const temp = () => realpathSync(mkdtempSync(path.join(tmpdir(), 'vesper-sandbox-test-')));
const reply = (patch = {}) => ({ code: 0, stdout: '', stderr: '', timedOut: false, ...patch });
const available = await sandboxAvailable();
const live = { skip: available ? false : 'sandbox-exec cannot run here' };

describe('runProcess', () => {
  it('returns output and passes stdin', async () => {
    const result = await runProcess(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], { input: 'hello' });
    assert.deepEqual(result, reply({ stdout: 'hello' }));
  });

  it('keeps only the end of a long output', async () => {
    const result = await runProcess(process.execPath, ['-e', 'console.log("a".repeat(50000) + "end")'], { maxOutputBytes: 100 });
    assert.equal(result.stdout.length, 100);
    assert.match(result.stdout, /end\n$/);
  });

  it('kills the whole group on timeout, including grandchildren', async () => {
    const file = path.join(temp(), 'late.txt');
    const inner = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(file)}, 'x'), 1500)`;
    const script = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(inner)}], { stdio: 'inherit' }); setInterval(() => {}, 1000)`;
    const result = await runProcess(process.execPath, ['-e', script], { timeoutMs: 500 });
    assert.equal(result.timedOut, true);
    await sleep(1600);
    assert.equal(existsSync(file), false);
  });

  it('rejects when the program does not exist', async () => {
    await assert.rejects(runProcess('/nonexistent/program', []), { code: 'ENOENT' });
  });
});

describe('buildProfile', () => {
  const base = { cwd: '/work/repo', temp: '/work/tmp', home: '/Users/someone' };

  it('opens only the folder and the temp folder for writes, and never git settings', () => {
    const profile = buildProfile(base);
    assert.match(profile, /\(deny file-write\*\)\n\(allow file-write\* \(subpath "\/work\/repo"\) \(subpath "\/work\/tmp"\)/);
    assert.match(profile, /\(deny file-write\* \(subpath "\/work\/repo\/.git"\)\)/);
    assert.match(profile, /\(deny file-read\* .*\(subpath "\/Users\/someone"\)/);
  });

  it('allows only localhost unless network is true', () => {
    assert.match(buildProfile(base), /network-outbound \(remote ip "localhost:\*"\)/);
    assert.doesNotMatch(buildProfile(base), /remote ip "\*:\*"/);
    assert.match(buildProfile({ ...base, network: true }), /remote ip "\*:\*"/);
  });

  it('escapes quotes and refuses control characters', () => {
    assert.match(buildProfile({ ...base, cwd: '/work/a"b' }), /"\/work\/a\\"b"/);
    assert.throws(() => buildProfile({ ...base, cwd: '/work/a\nb' }), SandboxError);
  });
});

describe('runSandboxed', () => {
  it('starts sandbox-exec with a clean environment and removes the private home', async () => {
    let seen;
    process.env.VESPER_TEST_SECRET = 'secret';
    await runSandboxed('npm', ['test'], { cwd: temp(), execute: async (...call) => { seen = call; return reply(); } });
    delete process.env.VESPER_TEST_SECRET;
    const [command, args, { env }] = seen;
    assert.equal(command, '/usr/bin/sandbox-exec');
    assert.deepEqual(args.slice(2), ['npm', 'test']);
    assert.deepEqual(Object.keys(env).sort(), ['CI', 'HOME', 'LANG', 'PATH', 'TMPDIR']);
    assert.notEqual(env.HOME, homedir());
    assert.equal(existsSync(env.HOME), false);
  });

  it('throws when the sandbox does not start, and never runs unprotected', async () => {
    const execute = async () => reply({ code: 71, stderr: 'sandbox-exec: sandbox_apply: Operation not permitted' });
    await assert.rejects(runSandboxed('npm', ['test'], { cwd: temp(), execute }), SandboxError);
  });

  it('refuses the home folder and folders above it', async () => {
    await assert.rejects(runSandboxed('ls', [], { cwd: homedir(), execute: assert.fail }), /home folder/);
    await assert.rejects(runSandboxed('ls', [], { cwd: '/', execute: assert.fail }), /home folder/);
  });

  it('stops when git settings changed during the run', async () => {
    const cwd = temp();
    mkdirSync(path.join(cwd, '.git'));
    const config = path.join(cwd, '.git', 'config');
    writeFileSync(config, 'old');
    const execute = async () => { writeFileSync(config, 'new'); return reply(); };
    await assert.rejects(runSandboxed('npm', ['test'], { cwd, execute }), /git settings/);
  });
});

describe('sandbox check', () => {
  const good = { read: 'EPERM', write: 'EPERM', git: 'EPERM', internet: 'EPERM', inside: 'allowed', local: 'allowed' };

  it('passes only when every refusal and every need is met', () => {
    assert.equal(probeProblem(good), null);
    for (const name of ['read', 'write', 'git', 'internet']) assert.match(probeProblem({ ...good, [name]: 'allowed' }), new RegExp(name));
    assert.match(probeProblem({ ...good, internet: 'timeout' }), /internet/); // not proven refused
    assert.match(probeProblem({ ...good, local: 'EPERM' }), /local/);
  });

  it('is not available when the program ran without protection, failed or is not on macOS', async () => {
    const home = temp();
    const unprotected = async (command, args, options) => runProcess(command, args, options);
    assert.equal((await checkSandbox({ home, platform: 'linux' })).ok, false);
    assert.equal(await sandboxAvailable({ home, platform: 'darwin', run: unprotected }), false);
    assert.equal(await sandboxAvailable({ home, platform: 'darwin', run: async () => { throw new SandboxError('no'); } }), false);
  });
});

describe('the real sandbox', live, () => {
  it('runs npm with a private home', async () => {
    const result = await runSandboxed('npm', ['--version'], { cwd: temp() });
    assert.equal(result.code, 0, result.stderr);
  });

  it('refuses to read outside and to move .git away', async () => {
    const cwd = temp();
    const other = path.join(temp(), 'canary');
    writeFileSync(other, 'canary');
    mkdirSync(path.join(cwd, '.git'));
    assert.notEqual((await runSandboxed('/bin/cat', [other], { cwd })).code, 0);
    assert.notEqual((await runSandboxed('/bin/mv', ['.git', 'moved'], { cwd })).code, 0);
  });
});

it('toolchain opens single programs, not whole folders of the home', () => {
  const { reads } = toolchain();
  assert.equal(reads.includes(homedir()), false);
  assert.equal(reads.some((item) => item === path.join(homedir(), '.local') || item === path.join(homedir(), '.local/bin')), false);
});
