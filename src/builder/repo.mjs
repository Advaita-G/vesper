import {
  appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { childEnv } from '../night/model.mjs';
import { runProcess, runSandboxed } from './sandbox.mjs';

const GIT_TIMEOUT_MS = 180_000;
const INSTALL_TIMEOUT_MS = 600_000;
const TEST_TIMEOUT_MS = 300_000;
const GH_TIMEOUT_MS = 60_000;
const DAY_MS = 86_400_000;
const MAX_AGE_DAYS = 60;
const MAX_REPO_KB = 100_000;
const MAX_TREE_CHECKS = 15;
const LANGUAGES = ['JavaScript', 'TypeScript', 'Python'];

// Settings from the project or the person must not start programs or hide files from git status.
const SAFE_GIT = [
  'core.hooksPath=/dev/null', 'core.fsmonitor=false', 'core.excludesFile=/dev/null', 'credential.helper=', 'commit.gpgsign=false', 'core.quotePath=false',
].flatMap((setting) => ['-c', setting]);

const NOT_OPEN = ['commons clause', 'business source license', 'elastic license', 'server side public license', 'functional source license', 'all rights reserved. unauthorized'];
const LICENSES = [
  ['Apache-2.0', 'apache license version 2.0'],
  ['MPL-2.0', 'mozilla public license version 2.0'],
  ['AGPL-3.0', 'gnu affero general public license'],
  ['LGPL', 'gnu lesser general public license'],
  ['GPL', 'gnu general public license'],
  ['ISC', 'permission to use, copy, modify, and/or distribute this software for any purpose'],
  ['ISC', 'permission to use, copy, modify, and distribute this software for any purpose'],
  ['BSD', 'redistribution and use in source and binary forms'],
  ['MIT', 'permission is hereby granted, free of charge'],
  ['Unlicense', 'this is free and unencumbered software'],
];

const TEST_SCRIPTS = ['test:unit', 'unit', 'unit:test', 'test'];
const TYPE_SCRIPTS = ['typecheck', 'type-check', 'check-types', 'types:check', 'check:types', 'tsc'];
const JS_RUNNERS = ['vitest', 'jest', 'mocha', 'tsx', 'node'];
const FLAGS_WITH_VALUE = ['--config', '-c', '--import', '--require', '-r', '--loader', '--project'];

export class RepoError extends Error {
  name = 'RepoError';
}

/**
 * The one way the Builder starts programs. Everything is sandboxed unless the caller
 * marks it trusted, and only git with SAFE_GIT is.
 */
export function runStep(command, args, { trusted = false, ...options } = {}) {
  if (!trusted) return runSandboxed(command, args, options);
  const env = { ...childEnv(), GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1', GIT_OPTIONAL_LOCKS: '0' };
  return runProcess(command, args, { env, cwd: options.cwd, timeoutMs: options.timeoutMs });
}

/** Run git outside the sandbox with safe settings. Returns stdout. */
export async function git(run, cwd, args) {
  const reply = await run('git', [...SAFE_GIT, ...args], { cwd, trusted: true, timeoutMs: GIT_TIMEOUT_MS });
  if (reply.code !== 0 || reply.timedOut) {
    const detail = reply.timedOut ? 'it took too long' : reply.stderr.trim().slice(0, 300);
    throw new RepoError(`git ${args[0]} failed: ${detail}`);
  }
  return reply.stdout;
}

/** Call the GitHub CLI and parse its JSON. */
export async function ghJson(args) {
  try {
    const reply = await runProcess('gh', args, { timeoutMs: GH_TIMEOUT_MS });
    if (reply.code !== 0) throw new Error(reply.stderr.trim().slice(0, 300) || 'it took too long');
    return JSON.parse(reply.stdout);
  } catch (error) {
    throw new RepoError(`gh ${args[0]} failed: ${error.message}`);
  }
}

const isFile = (file) => lstatSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

/** Read a file of the project. A symbolic link is ignored, because it could point at a private file. */
function readProjectFile(dir, name) {
  const file = path.join(dir, name);
  return isFile(file) ? readFileSync(file, 'utf8') : null;
}

function readPackage(dir) {
  const text = readProjectFile(dir, 'package.json');
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new RepoError('package.json is not valid JSON');
  }
}

/** Name of the open source license in a text, or null. */
export function licenseName(text) {
  const plain = text.toLowerCase().split(/\s+/).join(' ').replaceAll('license, version', 'license version');
  if (NOT_OPEN.some((phrase) => plain.includes(phrase))) return null;
  return LICENSES.find(([, phrase]) => plain.includes(phrase))?.[0] ?? null;
}

function findLicense(dir) {
  const files = readdirSync(dir).filter((name) => /^(?:licen[cs]e|copying|unlicense)/i.test(name));
  const names = files.map((name) => licenseName(readProjectFile(dir, name) ?? ''));
  return names.length > 0 && names.every(Boolean) ? names.join(' or ') : null;
}

function yarnInstall(dir) {
  const isModern = readProjectFile(dir, 'yarn.lock').includes('__metadata:');
  return isModern ? ['install', '--immutable', '--mode=skip-build'] : ['install', '--frozen-lockfile', '--ignore-scripts', '--non-interactive'];
}

function pipSteps(dir) {
  const files = readdirSync(dir).filter((name) => /^requirements[\w.-]*\.txt$/.test(name) && isFile(path.join(dir, name)));
  const wanted = files.length > 0 ? files.flatMap((name) => ['-r', name]) : [];
  return [
    { command: 'python3', args: ['-m', 'venv', '.venv'] },
    { command: '.venv/bin/python', args: ['-m', 'pip', 'install', '--only-binary', ':all:', 'pytest', ...wanted] },
  ];
}

/** Pick the package manager from the lockfile. install never runs the project's own scripts. */
export function findPackageManager(dir) {
  const has = (name) => isFile(path.join(dir, name));
  if (has('package.json')) {
    if (has('pnpm-lock.yaml')) return { name: 'pnpm', language: 'js', install: [{ command: 'pnpm', args: ['install', '--frozen-lockfile', '--ignore-scripts'] }] };
    if (has('yarn.lock')) return { name: 'yarn', language: 'js', install: [{ command: 'yarn', args: yarnInstall(dir) }] };
    if (has('package-lock.json') || has('npm-shrinkwrap.json')) {
      return { name: 'npm', language: 'js', install: [{ command: 'npm', args: ['ci', '--ignore-scripts', '--no-audit', '--no-fund'] }] };
    }
  }
  if (has('uv.lock')) {
    // Building the project itself would run its code while the network is open, so only its dependencies are installed.
    const args = ['sync', '--frozen', '--all-extras', '--no-build', '--no-install-project', '--no-install-workspace', '--no-python-downloads'];
    return { name: 'uv', language: 'python', install: [{ command: 'uv', args }] };
  }
  if (readdirSync(dir).some((name) => /^requirements[\w.-]*\.txt$/.test(name))) return { name: 'pip', language: 'python', install: pipSteps(dir) };
  return null;
}

/** Settings a script gives its test runner that a single-file run needs too. */
function keepFlags(tokens) {
  const kept = [];
  tokens.forEach((token, index) => {
    if (FLAGS_WITH_VALUE.includes(token) && tokens[index + 1]) kept.push(token, tokens[index + 1]);
    else if (FLAGS_WITH_VALUE.some((flag) => token.startsWith(`${flag}=`)) || token.startsWith('--experimental-')) kept.push(token);
  });
  return kept;
}

/** Find the test runner in a package script, so one file can be run with a report that code can read. */
export function findRunner(script) {
  const tokens = script.split(/\s+/).map((token) => token.replaceAll('"', '').replaceAll("'", ''));
  const index = tokens.findIndex((token) => JS_RUNNERS.includes(path.basename(token)));
  if (index === -1) return null;
  const name = path.basename(tokens[index]);
  const stop = tokens.findIndex((token, at) => at > index && ['&&', '||', ';', '|'].includes(token));
  const rest = tokens.slice(index + 1, stop === -1 ? undefined : stop);
  if (['node', 'tsx'].includes(name) && !rest.includes('--test')) return null;
  return { name, flags: keepFlags(rest) };
}

function pythonTests(dir) {
  if (!existsSync(path.join(dir, '.venv/bin/pytest'))) return { reason: 'pytest is not among the installed packages' };
  const args = ['PYTHONPATH=src:.', '.venv/bin/python', '-m', 'pytest'];
  return { testCommand: { command: '/usr/bin/env', args, runner: { name: 'pytest', flags: [] } }, typecheckCommand: null };
}

function findTypecheck(dir, manager, scripts) {
  const script = TYPE_SCRIPTS.find((name) => scripts[name]);
  if (script) return { command: manager, args: ['run', script] };
  const hasTsc = isFile(path.join(dir, 'tsconfig.json')) && existsSync(path.join(dir, 'node_modules/.bin/tsc'));
  return hasTsc ? { command: 'node_modules/.bin/tsc', args: ['--noEmit', '-p', '.'] } : null;
}

/** The unit test and type check commands, or the reason there are none. */
export function findCommands(dir, manager) {
  if (manager.language === 'python') return pythonTests(dir);
  const scripts = readPackage(dir)?.scripts ?? {};
  const name = TEST_SCRIPTS.find((item) => scripts[item] && !scripts[item].includes('no test specified'));
  if (!name) return { reason: 'package.json has no test script' };
  const runner = findRunner(scripts[name]);
  if (!runner) return { reason: `the "${name}" script uses a test runner Vesper does not know` };
  if (runner.name !== 'node' && !existsSync(path.join(dir, 'node_modules/.bin', runner.name))) return { reason: `${runner.name} was not installed` };
  return { testCommand: { command: manager.name, args: ['run', name], runner }, typecheckCommand: findTypecheck(dir, manager.name, scripts) };
}

function checkUrl(url) {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (parsed?.protocol !== 'https:' || parsed.username || parsed.password) throw new RepoError('the repository address must be a plain https link');
}

/** Take an empty folder. A half-made copy left by an earlier Vesper run has a marker beside it and is removed. */
function claimFolder(dir) {
  const marker = `${dir}.vesper-unfinished`;
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    if (!existsSync(marker)) throw new RepoError(`the folder is not empty: ${dir}`);
    rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(path.dirname(dir), { recursive: true });
  writeFileSync(marker, '');
  return () => rmSync(marker, { force: true });
}

async function clone(run, { url, dir, commit }) {
  await git(run, path.dirname(dir), ['clone', '--quiet', '--depth', '1', '--no-tags', '--single-branch', '--', url, dir]);
  if (commit) {
    if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new RepoError('the recorded commit must be a full commit id');
    await git(run, dir, ['fetch', '--quiet', '--depth', '1', 'origin', commit]);
    await git(run, dir, ['checkout', '--quiet', '--detach', commit]);
  }
  mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
  appendFileSync(path.join(dir, '.git', 'info', 'exclude'), '\nnode_modules/\n.venv/\n__pycache__/\n.pytest_cache/\n');
  return (await git(run, dir, ['rev-parse', 'HEAD'])).trim();
}

/** Put every tracked file back to the commit and remove files git does not know. Installed packages stay. */
export async function resetTree(run, dir, commit) {
  await git(run, dir, ['reset', '--quiet', '--hard', commit]);
  await git(run, dir, ['clean', '--quiet', '-ffd']);
}

/** Last lines of a command's output, for a reason a person can read. */
export function shortOutput(reply) {
  if (reply.timedOut) return 'it took too long';
  const lines = `${reply.stdout}\n${reply.stderr}`.trim().split('\n').slice(-8);
  return `exit code ${reply.code}: ${lines.join(' | ').slice(-600)}`;
}

const passed = (reply) => reply.code === 0 && !reply.timedOut;

async function install(run, dir, manager) {
  for (const step of manager.install) {
    const reply = await run(step.command, step.args, { cwd: dir, network: true, timeoutMs: INSTALL_TIMEOUT_MS });
    if (!passed(reply)) throw new RepoError(`install with ${manager.name} failed: ${shortOutput(reply)}`);
  }
}

async function runBaseline(run, dir, { testCommand, typecheckCommand }) {
  const options = { cwd: dir, network: false, timeoutMs: TEST_TIMEOUT_MS };
  const tests = await run(testCommand.command, testCommand.args, options);
  const baseline = { ok: passed(tests), detail: shortOutput(tests) };
  if (!baseline.ok || !typecheckCommand) return { baseline, typecheckCommand: null };
  const types = await run(typecheckCommand.command, typecheckCommand.args, options);
  if (passed(types)) return { baseline, typecheckCommand };
  // A type check that already fails says nothing about a fix.
  return { baseline: { ...baseline, detail: `${baseline.detail} | type check skipped, it already fails` }, typecheckCommand: null };
}

async function prepare({ url, dir, run, commit: wanted }, found) {
  checkUrl(url);
  const finish = claimFolder(dir);
  found.commit = await clone(run, { url, dir, commit: wanted });
  found.license = findLicense(dir);
  if (!found.license) throw new RepoError('no known open source license file');
  const manager = findPackageManager(dir);
  if (!manager) throw new RepoError('no lockfile Vesper knows (npm, pnpm, yarn, uv or pip requirements)');
  found.packageManager = manager.name;
  await install(run, dir, manager);
  const { reason, ...commands } = findCommands(dir, manager);
  if (reason) throw new RepoError(reason);
  Object.assign(found, commands, await runBaseline(run, dir, commands));
  if (!found.baseline.ok) throw new RepoError(`the tests fail before any change: ${found.baseline.detail}`);
  await resetTree(run, dir, found.commit);
  finish();
}

/** Copy a repo, install it and prove its tests pass. Returns { ok, reason, commit, testCommand, typecheckCommand, baseline, ... }. */
export async function prepareRepo({ url, dir, run = runStep, commit = null }) {
  const found = { commit, license: null, packageManager: null, testCommand: null, typecheckCommand: null, baseline: null };
  try {
    await prepare({ url, dir, run, commit }, found);
    return { ok: true, reason: '', ...found };
  } catch (error) {
    if (!(error instanceof RepoError)) throw error;
    return { ok: false, reason: error.message, ...found };
  }
}

const isWanted = (repo, now) => !repo.fork && !repo.archived && !repo.disabled && !repo.private && Boolean(repo.license)
  && LANGUAGES.includes(repo.language) && repo.size > 0 && repo.size <= MAX_REPO_KB
  && now - Date.parse(repo.pushed_at) <= MAX_AGE_DAYS * DAY_MS;

function scoreRepo(repo) {
  const words = `${repo.name} ${repo.description ?? ''} ${(repo.topics ?? []).join(' ')}`.toLowerCase().split(/[^a-z0-9]+/);
  const hasWord = (list) => list.some((word) => words.includes(word));
  let score = Math.min(20, Math.log2(1 + (repo.stargazers_count ?? 0)));
  if (hasWord(['sdk', 'client', 'library', 'package'])) score += 100;
  if (hasWord(['js', 'py', 'node', 'python', 'typescript', 'javascript'])) score += 20;
  if (hasWord(['example', 'examples', 'demo', 'template', 'docs', 'website', 'starter', 'cookbook'])) score -= 100;
  return score - repo.size / MAX_REPO_KB;
}

/** true for a file that holds tests or their data. */
export function isTestPath(file) {
  const parts = file.toLowerCase().split('/');
  const name = parts.pop();
  const folders = ['test', 'tests', '__tests__', '__mocks__', '__snapshots__', '__fixtures__', 'fixtures', 'spec', 'specs', 'e2e'];
  return parts.some((part) => folders.includes(part)) || /\.(?:test|spec)\.[a-z]+$/.test(name) || /^test_.+\.py$/.test(name) || name.endsWith('_test.py');
}

async function hasTests(repo, ghJsonFn) {
  try {
    const { tree } = await ghJsonFn(['api', `repos/${repo.full_name}/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`]);
    return (tree ?? []).some((item) => item.type === 'blob' && isTestPath(item.path));
  } catch {
    return false; // an empty or unreadable repo cannot be used, and the others still can
  }
}

/** The org's usable public repos, best first: [{ name, url, language, score }]. Empty when none qualifies. */
export async function chooseRepo(org, { ghJson: ghJsonFn = ghJson, now = Date.now } = {}) {
  if (!/^[A-Za-z0-9-]+$/.test(org)) throw new RepoError(`not a GitHub organization name: ${org}`);
  const repos = await ghJsonFn(['api', `users/${org}/repos?type=owner&sort=pushed&per_page=100`]);
  const ranked = repos.filter((repo) => isWanted(repo, now()))
    .map((repo) => ({ repo, score: scoreRepo(repo) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_TREE_CHECKS);
  const usable = [];
  for (const { repo, score } of ranked) {
    if (await hasTests(repo, ghJsonFn)) {
      usable.push({ name: repo.full_name, url: `https://github.com/${repo.full_name}.git`, language: repo.language, score });
    }
  }
  return usable;
}

/** Look for the same bug in open and closed issues and pull requests. Returns { reported, matches }. */
export async function alreadyReported({ repo, words, ghJson: ghJsonFn = ghJson }) {
  const clean = words.map((word) => word.replaceAll('"', '').trim()).filter(Boolean);
  if (clean.length === 0) throw new RepoError('there are no words to search the issues for');
  const matches = [];
  for (const kind of ['issue', 'pr']) {
    const query = `repo:${repo} is:${kind} ${clean.map((word) => `"${word}"`).join(' ')}`;
    const reply = await ghJsonFn(['api', `search/issues?per_page=20&q=${encodeURIComponent(query)}`]);
    if (!Array.isArray(reply?.items)) throw new RepoError('GitHub gave no usable search result');
    matches.push(...reply.items.map((item) => ({ number: item.number, title: item.title, url: item.html_url, state: item.state, kind })));
  }
  return { reported: matches.length > 0, matches };
}
