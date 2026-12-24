#!/usr/bin/env node
import { existsSync, mkdtempSync, rmSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkSandbox, runProcess } from './builder/sandbox.mjs';
import { patchProject } from './builder/sonar.mjs';
import { runTirion } from './builder/tirion.mjs';
import { loadConfig, readConfig } from './night/config.mjs';
import { childEnv } from './night/model.mjs';
import { ProfileStore } from './profile/profile.mjs';

// Check everything a night needs:
//   node src/doctor.mjs [--config vesper.config.json]

const NODE_NEEDED = [22, 18];
const DISK_NEEDED_GB = 10;
const GB = 1024 ** 3;
const COMMAND_TIMEOUT_MS = 30_000;
const TIRION_TIMEOUT_MS = 180_000;
const AGAIN = 'npm run doctor';

const good = (detail = '') => ({ ok: true, detail });
const bad = (detail, fix) => ({ ok: false, detail, fix });

// ---------- Outside effects, replaced in tests ----------

/** Run a program. A missing one is an answer here, not an error. */
async function runCommand(command, args) {
  try {
    return await runProcess(command, args, { env: childEnv(), timeoutMs: COMMAND_TIMEOUT_MS });
  } catch (error) {
    if (!['ENOENT', 'EACCES'].includes(error.code)) throw error;
    return { code: 127, stdout: '', stderr: 'not installed', timedOut: false, isMissing: true };
  }
}

async function openChromium() {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  await browser.close();
}

async function isTokenValid(baseUrl, token) {
  const response = await fetch(`${baseUrl}/api/authentication/validate`, {
    headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS),
  });
  return response.ok && (await response.json()).valid === true;
}

function freeDisk(folder) {
  let place = folder;
  while (!existsSync(place)) place = path.dirname(place); // the folder is made on the first run
  const { bavail, bsize } = statfsSync(place);
  return bavail * bsize;
}

const DEFAULT_DEPS = {
  run: runCommand,
  runTirion,
  checkSandbox,
  openChromium,
  isTokenValid,
  freeDisk,
  isProfileReady: (home) => new ProfileStore({ home }).isReady(),
  nodeVersion: process.versions.node,
  env: process.env,
};

// ---------- The checks ----------

function checkNode({ nodeVersion }) {
  const [major, minor] = nodeVersion.split('.').map(Number);
  const isNew = major > NODE_NEEDED[0] || (major === NODE_NEEDED[0] && minor >= NODE_NEEDED[1]);
  return isNew ? good(nodeVersion) : bad(`this is Node.js ${nodeVersion}, and Vesper needs ${NODE_NEEDED.join('.')} or newer`, 'brew install node');
}

async function checkTirion({ config, runTirion: ask }) {
  const { tirion, models } = config;
  const workspace = mkdtempSync(path.join(tmpdir(), 'vesper-doctor-'));
  const env = { TIRION_BUILD_BASE_MODEL: models.builder, ...(tirion.home ? { TIRION_HOME: tirion.home } : {}) };
  try {
    const reply = await ask({ command: tirion.path, workspace, env, prompt: 'Do not use any tool. Answer with the single word: ready', timeoutMs: TIRION_TIMEOUT_MS });
    if (/\bready\b/i.test(reply.text)) return good(`answered with ${models.builder}`);
    return bad(`Tirion started but gave no answer with ${models.builder} (exit code ${reply.exitCode})`, `${tirion.path} auth login`);
  } catch (error) {
    if (error.kind === 'login') return bad('Tirion is not signed in', `${tirion.path} auth login`);
    if (error.kind === 'missing') return bad(`Tirion was not found at "${tirion.path}". Put its full path in "tirion.path" in vesper.config.json`, 'which -a tirion');
    throw error;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

function isSignedIn(stdout) {
  try {
    return JSON.parse(stdout).loggedIn === true;
  } catch {
    return false; // no JSON means no sign-in to rely on
  }
}

async function checkClaude({ run }) {
  const reply = await run('claude', ['auth', 'status']);
  if (reply.isMissing) return bad('Claude Code is not installed', 'npm install -g @anthropic-ai/claude-code');
  return reply.code === 0 && isSignedIn(reply.stdout) ? good('signed in') : bad('Claude is not signed in', 'claude auth login');
}

async function checkCodex({ run }) {
  const reply = await run('codex', ['login', 'status']);
  if (reply.isMissing) return bad('Codex is not installed, so a fresh Claude session reviews the fixes', 'npm install -g @openai/codex');
  return reply.code === 0 ? good('signed in') : bad('Codex is not signed in, so a fresh Claude session reviews the fixes', 'codex login');
}

async function checkSafety({ checkSandbox: check }) {
  const { ok, reason } = await check();
  return ok ? good('it blocks private files and the internet') : bad(`${reason}. Without it the Builder is skipped. Run this in the normal Terminal app`, AGAIN);
}

async function checkGit({ run }) {
  const version = await run('git', ['--version']);
  if (version.code !== 0) return bad('git is not installed', 'xcode-select --install');
  const email = await run('git', ['config', '--global', 'user.email']);
  if (email.stdout.trim() === '') return bad('git does not know your email address, so it cannot save a fix', 'git config --global user.email "you@example.com"');
  const name = await run('git', ['config', '--global', 'user.name']);
  return name.stdout.trim() === '' ? bad('git does not know your name, so it cannot save a fix', 'git config --global user.name "Your Name"') : good('ready to save fixes');
}

async function checkGh({ run }) {
  const reply = await run('gh', ['auth', 'status']);
  if (reply.isMissing) return bad('the GitHub CLI is not installed', 'brew install gh');
  return reply.code === 0 ? good('signed in') : bad('the GitHub CLI is not signed in', 'gh auth login');
}

async function checkBrowser({ openChromium: open }) {
  try {
    await open();
    return good('it opens');
  } catch (error) {
    return bad(`the browser for forms does not open: ${error.message.split('\n')[0]}`, 'npx playwright install chromium');
  }
}

/** Each company's code picks its own package tool. Without that tool the Builder must skip the company. */
async function checkPackageTools({ run }) {
  const replies = await Promise.all(['npm', 'pnpm', 'yarn', 'uv'].map(async (name) => ({ name, reply: await run(name, ['--version']) })));
  const missing = replies.filter(({ reply }) => reply.code !== 0).map(({ name }) => name);
  if (missing.length === 0) return good('npm, pnpm, yarn and uv work');
  const fixes = { npm: 'brew install node', pnpm: 'npm install -g pnpm@10', yarn: 'npm install -g yarn', uv: 'brew install uv' };
  return bad(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not installed, so Vesper cannot test the code of some companies`, missing.map((name) => fixes[name]).join(' && '));
}

function checkDisk({ config, freeDisk: free }) {
  const gigabytes = Math.floor(free(config.workDir) / GB);
  return gigabytes >= DISK_NEEDED_GB ? good(`${gigabytes} GB free`)
    : bad(`only ${gigabytes} GB are free, and a night needs ${DISK_NEEDED_GB} GB. Delete what you do not need`, 'du -sh ~/* | sort -h');
}

async function checkPower({ run }) {
  const { stdout } = await run('pmset', ['-g', 'batt']);
  return stdout.includes("'AC Power'") ? good('connected') : bad('the Mac runs on its battery. Plug in the charger, then check again', AGAIN);
}

async function checkSleep({ run }) {
  const { stdout } = await run('pmset', ['-g']);
  const valueOf = (name) => stdout.split('\n').map((line) => line.trim().split(/\s+/)).find(([key]) => key === name)?.[1];
  // "sleep prevented by ..." is not enough: that ends when the other app closes.
  return valueOf('SleepDisabled') === '1' || valueOf('sleep') === '0' ? good('the Mac stays awake')
    : bad('the Mac would fall asleep during the night. Keep the lid open too', 'sudo pmset -c sleep 0');
}

function checkProfile({ config, isProfileReady }) {
  try {
    return isProfileReady(config.home) ? good('ready') : bad('some required questions or facts are still open. Finish them in the browser', 'npm start');
  } catch (error) {
    return bad(error.message, 'npm start');
  }
}

export async function checkSonar({ config, run = runCommand, env = process.env, isTokenValid: validate = isTokenValid, getProject = patchProject }) {
  const { sonar } = config;
  if (!sonar) return bad('there are no "sonar" settings, so no fix can be accepted. Copy them from the example into vesper.config.json', 'cat vesper.config.example.json');
  const token = env[sonar.tokenEnv];
  if (!token) return bad(`the token is missing. Make one on ${sonar.baseUrl} under My Account, Security`, `export ${sonar.tokenEnv}="your token"`);
  const scanner = await run(sonar.scanner, ['--version']);
  if (scanner.code !== 0) return bad(`${sonar.scanner} is not installed`, 'brew install sonar-scanner');
  try {
    const isValid = await validate(sonar.baseUrl, token);
    if (!isValid) return bad(`SonarQube refused the token in ${sonar.tokenEnv}. Make a new one`, `export ${sonar.tokenEnv}="your token"`);
    const project = await getProject(sonar, token);
    if (project?.key !== sonar.projectKey || project.qualifier !== 'TRK' || (sonar.organization && sonar.organization !== project.organization)) {
      return bad('the SonarQube project or organization does not match the patch settings', 'open vesper.config.json');
    }
    return good(sonar.projectKey);
  } catch (error) {
    if ([401, 403, 404].includes(error.status)) return bad('the SonarQube patch project is missing or inaccessible', 'open vesper.config.json');
    return bad(`${sonar.baseUrl} did not answer: ${error.message}. Check the internet connection`, `curl -I ${sonar.baseUrl}`);
  }
}

const CHECKS = [
  ['Node.js', checkNode],
  ['Tirion', checkTirion],
  ['Claude', checkClaude],
  ['Codex', checkCodex, { isOptional: true }],
  ['Sandbox', checkSafety],
  ['Git', checkGit],
  ['GitHub CLI', checkGh],
  ['Browser', checkBrowser],
  ['Package tools', checkPackageTools],
  ['Disk space', checkDisk],
  ['Power', checkPower],
  ['Sleep', checkSleep],
  ['Profile', checkProfile],
  ['SonarQube', checkSonar],
];

async function runCheck([name, check, { isOptional = false } = {}], context) {
  try {
    return { name, isOptional, ...await check(context) };
  } catch (error) {
    return { name, isOptional, ...bad(`the check itself failed: ${error.message}`, AGAIN) };
  }
}

/** Run every check. onResult gets each one as it ends, because some take a minute. */
export async function runDoctor({ config, deps = {}, onResult = () => {} }) {
  const context = { ...DEFAULT_DEPS, ...deps, config };
  const results = [];
  for (const entry of CHECKS) {
    if (entry[1] === checkCodex && config.builder.reviewer !== 'codex') continue;
    const result = await runCheck(entry, context);
    results.push(result);
    onResult(result);
  }
  return { results, ok: results.every((result) => result.ok || result.isOptional) };
}

export function toLine({ name, ok, isOptional, detail, fix }) {
  if (ok) return `OK    ${name}: ${detail}`;
  return `${isOptional ? 'NOTE ' : 'WRONG'} ${name}${isOptional ? ' (optional)' : ''}: ${detail}.\n      Run: ${fix}`;
}

/** A broken settings file is one more finding. The other checks then use the defaults. */
function openConfig(file) {
  try {
    return { config: loadConfig(file), result: { name: 'Settings', ...good(file) } };
  } catch (error) {
    const fix = existsSync(file) ? `open -e ${file}` : 'cp vesper.config.example.json vesper.config.json';
    return { config: readConfig({ stopAt: '07:00', maxModelCalls: 1 }), result: { name: 'Settings', ...bad(error.message.replace(/\.$/, ''), fix) } };
  }
}

export async function main(argv, { deps, write = (text) => process.stdout.write(text) } = {}) {
  const isUsable = argv.length === 0 || (argv.length === 2 && argv[0] === '--config');
  if (!isUsable) {
    process.stderr.write('usage: node src/doctor.mjs [--config vesper.config.json]\n');
    return 2;
  }
  const print = (result) => write(`${toLine(result)}\n`);
  const { config, result } = openConfig(argv[1] ?? 'vesper.config.json');
  print(result);
  const { ok } = await runDoctor({ config, deps, onResult: print });
  const isReady = ok && result.ok;
  write(isReady ? '\nEverything is ready for the night.\n' : '\nFix the lines marked WRONG, then run this again.\n');
  return isReady ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
