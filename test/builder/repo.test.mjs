import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  alreadyReported, chooseRepo, findCommands, findPackageManager, findRunner, isTestPath, licenseName, prepareRepo,
} from '../../src/builder/repo.mjs';

const temp = () => mkdtempSync(path.join(tmpdir(), 'vesper-repo-'));
const reply = (patch = {}) => ({ code: 0, stdout: '', stderr: '', timedOut: false, ...patch });
const MIT = 'MIT License\n\nPermission is hereby granted, free\nof charge, to any person';
const COMMIT = 'a'.repeat(40);

function writeFiles(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

const project = (patch = {}) => ({
  LICENSE: MIT, 'package.json': JSON.stringify({ scripts: { test: 'vitest', 'test:unit': 'vitest run --config unit.config.ts', typecheck: 'tsc' } }), 'package-lock.json': '{}', ...patch,
});

/** A fake run: git clone writes the files, everything else answers from outcomes. */
function fakeRun(files, outcomes = {}) {
  const calls = [];
  const run = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'git' && args.includes('clone')) writeFiles(args.at(-1), files);
    if (command === 'git') return reply({ stdout: args.includes('rev-parse') ? `${COMMIT}\n` : '' });
    if (args[0] === 'ci') writeFiles(options.cwd, { 'node_modules/.bin/vitest': '' });
    return reply(outcomes[args.join(' ')]);
  };
  return { run, calls };
}

describe('prepareRepo', () => {
  const url = 'https://github.com/a/b.git';

  it('clones, installs without scripts, and runs the baseline without network', async () => {
    const { run, calls } = fakeRun(project());
    const dir = path.join(temp(), 'repo');
    const result = await prepareRepo({ url, dir, run });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.commit, COMMIT);
    assert.deepEqual(result.testCommand, { command: 'npm', args: ['run', 'test:unit'], runner: { name: 'vitest', flags: ['--config', 'unit.config.ts'] } });
    assert.deepEqual(result.typecheckCommand, { command: 'npm', args: ['run', 'typecheck'] });
    const project_ = calls.filter((call) => !call.options.trusted);
    assert.deepEqual(project_.map((call) => [call.args.join(' '), call.options.network]), [
      ['ci --ignore-scripts --no-audit --no-fund', true], ['run test:unit', false], ['run typecheck', false]]);
    assert.ok(calls.filter((call) => call.options.trusted).every((call) => call.command === 'git'));
    assert.equal(existsSync(`${dir}.vesper-unfinished`), false);
  });

  it('gives the reason when the repo cannot be used', async () => {
    const cases = [
      [project({ LICENSE: 'All rights reserved.' }), {}, /license/],
      [project({ 'package-lock.json': undefined }), {}, /lockfile/],
      [project({ 'package.json': '{"scripts":{"test":"echo no test specified"}}' }), {}, /no test script/],
      [project({ 'package.json': '{"scripts":{"test":"./run.sh"}}' }), {}, /does not know/],
      [project(), { 'ci --ignore-scripts --no-audit --no-fund': { code: 1, stderr: 'bad' } }, /install with npm failed/],
      [project(), { 'run test:unit': { code: 1 } }, /fail before any change/],
      [project(), { 'run test:unit': { timedOut: true } }, /too long/],
    ];
    for (const [files, outcomes, reason] of cases) {
      const kept = Object.fromEntries(Object.entries(files).filter(([, text]) => text !== undefined));
      const result = await prepareRepo({ url, dir: path.join(temp(), 'repo'), run: fakeRun(kept, outcomes).run });
      assert.equal(result.ok, false);
      assert.match(result.reason, reason);
    }
  });

  it('drops a type check that already fails', async () => {
    const result = await prepareRepo({ url, dir: path.join(temp(), 'repo'), run: fakeRun(project(), { 'run typecheck': { code: 2 } }).run });
    assert.equal(result.ok, true);
    assert.equal(result.typecheckCommand, null);
  });

  it('refuses other addresses and a folder it does not own, but restarts its own half-made copy', async () => {
    for (const bad of ['file:///etc', 'ext::sh -c id', '--upload-pack=x', 'https://u:p@github.com/a/b']) {
      assert.equal((await prepareRepo({ url: bad, dir: path.join(temp(), 'repo'), run: assert.fail })).ok, false);
    }
    const dir = writeFiles(path.join(temp(), 'repo'), { 'mine.txt': 'x' });
    assert.match((await prepareRepo({ url, dir, run: assert.fail })).reason, /not empty/);
    assert.equal(existsSync(path.join(dir, 'mine.txt')), true);
    writeFileSync(`${dir}.vesper-unfinished`, '');
    assert.equal((await prepareRepo({ url, dir, run: fakeRun(project()).run })).ok, true);
    assert.equal(existsSync(path.join(dir, 'mine.txt')), false);
  });

  it('ignores a license that is a link', async () => {
    const { run } = fakeRun(project({ LICENSE: MIT }));
    const linked = async (command, args, options) => {
      if (!args.includes('clone')) return run(command, args, options);
      const dir = args.at(-1);
      const target = writeFiles(temp(), { secret: MIT });
      mkdirSync(dir, { recursive: true });
      symlinkSync(path.join(target, 'secret'), path.join(dir, 'LICENSE'));
      return reply();
    };
    assert.match((await prepareRepo({ url, dir: path.join(temp(), 'repo'), run: linked })).reason, /license/);
  });
});

describe('project detection', () => {
  it('knows open licenses and refuses source-available ones', () => {
    assert.equal(licenseName(MIT), 'MIT');
    assert.equal(licenseName('Apache License\n   Version 2.0, January 2004'), 'Apache-2.0');
    assert.equal(licenseName(`Commons Clause\n${MIT}`), null);
    assert.equal(licenseName('Business Source License 1.1'), null);
  });

  it('picks the package manager from the lockfile and turns scripts off', () => {
    const find = (files) => findPackageManager(writeFiles(temp(), files));
    assert.match(find({ 'package.json': '{}', 'pnpm-lock.yaml': '' }).install[0].args.join(' '), /ignore-scripts/);
    assert.match(find({ 'package.json': '{}', 'yarn.lock': '' }).install[0].args.join(' '), /ignore-scripts/);
    assert.match(find({ 'package.json': '{}', 'yarn.lock': '__metadata:' }).install[0].args.join(' '), /skip-build/);
    assert.match(find({ 'uv.lock': '' }).install[0].args.join(' '), /--no-build --no-install-project/);
    assert.match(find({ 'requirements-dev.txt': '' }).install[1].args.join(' '), /--only-binary :all: pytest -r requirements-dev.txt/);
    assert.equal(find({ 'package.json': '{}' }), null);
  });

  it('finds the runner behind a script', () => {
    assert.deepEqual(findRunner('npm run build && node --import tsx --test test/*.ts'), { name: 'node', flags: ['--import', 'tsx'] });
    assert.deepEqual(findRunner('jest -c unit.json && eslint --config x'), { name: 'jest', flags: ['-c', 'unit.json'] });
    assert.equal(findRunner('node scripts/test.js'), null);
  });

  it('runs Python tests from the project environment', () => {
    const dir = writeFiles(temp(), { '.venv/bin/pytest': '' });
    assert.equal(findCommands(dir, { language: 'python' }).testCommand.runner.name, 'pytest');
    assert.match(findCommands(temp(), { language: 'python' }).reason, /pytest/);
  });

  it('recognizes test files', () => {
    for (const file of ['test/a.js', 'src/a.test.ts', 'src/__tests__/a.ts', 'pkg/test_a.py', 'pkg/a_test.py']) assert.equal(isTestPath(file), true, file);
    for (const file of ['src/a.ts', 'src/latest.ts', 'src/contest.py']) assert.equal(isTestPath(file), false, file);
  });
});

describe('GitHub lookups', () => {
  const now = () => Date.parse('2026-12-22T00:00:00Z');
  const repo = (name, patch = {}) => ({
    name, full_name: `org/${name}`, language: 'TypeScript', size: 500, pushed_at: '2026-12-20T00:00:00Z', license: { spdx_id: 'MIT' }, default_branch: 'main', stargazers_count: 5, ...patch,
  });

  it('ranks SDKs first and leaves out repos that do not qualify', async () => {
    const repos = [repo('website', { stargazers_count: 9000 }), repo('org-js', { description: 'Official SDK' }), repo('app'), repo('forked', { fork: true }),
      repo('old', { pushed_at: '2026-01-01T00:00:00Z' }), repo('archived', { archived: true }), repo('rust', { language: 'Rust' }), repo('huge', { size: 9e6 }), repo('untested'), repo('empty')];
    const ghJson = async ([, route]) => {
      if (route.startsWith('users/')) return repos;
      if (route.includes('org/empty')) throw new Error('409');
      return { tree: [{ type: 'blob', path: route.includes('untested') ? 'src/a.ts' : 'test/a.test.ts' }] };
    };
    assert.deepEqual((await chooseRepo('org', { ghJson, now })).map((item) => item.name), ['org/org-js', 'org/app', 'org/website']);
    await assert.rejects(chooseRepo('../x', { ghJson }), /not a GitHub/);
  });

  it('searches issues and pull requests in every state', async () => {
    const queries = [];
    const ghJson = async ([, route]) => {
      queries.push(decodeURIComponent(route));
      return { items: route.includes('is%3Apr') ? [{ number: 4, title: 'Fix', html_url: 'u', state: 'closed' }] : [] };
    };
    const result = await alreadyReported({ repo: 'a/b', words: ['stream', 'crlf'], ghJson });
    assert.equal(result.reported, true);
    assert.deepEqual(result.matches.map((item) => [item.number, item.kind]), [[4, 'pr']]);
    assert.ok(queries.every((query) => !query.includes('is:open') && query.includes('"stream" "crlf"')));
    await assert.rejects(alreadyReported({ repo: 'a/b', words: ['x'], ghJson: async () => ({}) }), /no usable/);
  });
});
