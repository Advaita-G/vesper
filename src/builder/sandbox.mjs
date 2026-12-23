import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const MAX_OUTPUT_BYTES = 4_000_000;
const CLOSE_GRACE_MS = 2_000;
const PROBE_TIMEOUT_MS = 20_000;
const SYSTEM_PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
const TOOLS = ['npm', 'pnpm', 'yarn', 'uv'];
const PRIVATE_ROOTS = ['/Users', '/Volumes', '/private/tmp', '/private/var/folders'];
const PACKAGE_CACHES = ['.npm/_cacache', 'Library/pnpm/store', 'Library/Caches/pnpm', 'Library/Caches/Yarn', '.cache/uv', '.local/share/uv/python'];
// Without these a process cannot look up its own user name or write to the system log. No other service is reachable.
const MACH_SERVICES = ['com.apple.system.opendirectoryd.libinfo', 'com.apple.system.logger', 'com.apple.system.notification_center'];

export class SandboxError extends Error {
  name = 'SandboxError';
}

/** Keeps only the last part of a stream, because test summaries and results come at the end. */
function tailCapture(max) {
  const chunks = [];
  let size = 0;
  return {
    add(chunk) {
      chunks.push(chunk);
      size += chunk.length;
      while (size - chunks[0].length >= max) size -= chunks.shift().length;
    },
    text: () => Buffer.concat(chunks).subarray(-max).toString('utf8'),
  };
}

function killGroup(pid) {
  if (!pid) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    // ESRCH: the group is already gone. EPERM: macOS says this when only zombies are left.
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error;
  }
}

/**
 * Run one program in its own process group. The whole group is killed on timeout and
 * when the program exits, so nothing it started stays behind. Not a sandbox by itself.
 */
export function runProcess(command, args, {
  cwd, env = process.env, timeoutMs = 60_000, input = '', maxOutputBytes = MAX_OUTPUT_BYTES,
} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, detached: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = tailCapture(maxOutputBytes);
    const stderr = tailCapture(maxOutputBytes);
    let timedOut = false;
    let graceTimer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutMs);
    const finish = (code) => {
      clearTimeout(timer);
      clearTimeout(graceTimer);
      resolve({ code, stdout: stdout.text(), stderr: stderr.text(), timedOut });
    };
    child.stdout.on('data', (chunk) => stdout.add(chunk));
    child.stderr.on('data', (chunk) => stderr.add(chunk));
    child.stdin.on('error', () => {}); // a process that exits early closes the pipe
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      killGroup(child.pid);
      // A process that left the group can hold the pipes open for ever, so do not wait for it.
      graceTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code);
      }, CLOSE_GRACE_MS);
    });
    child.on('close', finish);
    child.stdin.end(input);
  });
}

const real = (file) => {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file); // it does not exist yet, so there is no link to follow
  }
};

const isInside = (child, parent) => child === parent || child.startsWith(parent === '/' ? '/' : `${parent}/`);

function ancestors(file) {
  const list = [];
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) list.push(dir);
  return list;
}

/** The absolute path of a program, looked up only in the absolute folders of a PATH. Null when it is not there. */
export function findProgram(name, searchPath) {
  for (const dir of searchPath.split(':').filter((item) => path.isAbsolute(item))) {
    const file = path.join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // not in this folder: try the next one
    }
  }
  return null;
}

/** The smallest folder a program needs: its npm package, or only the file. */
function programRoot(file) {
  const parts = file.split('/');
  const index = parts.lastIndexOf('node_modules');
  if (index === -1 || !parts[index + 1]) return file;
  const length = parts[index + 1].startsWith('@') ? 3 : 2;
  return parts.slice(0, index + length).join('/');
}

/** Where node and the package managers live, and the PATH that finds them. */
export function toolchain({ searchPath = process.env.PATH ?? '', nodePath = process.execPath } = {}) {
  const node = real(nodePath);
  const nodeRoot = path.dirname(path.dirname(node));
  const found = TOOLS.map((name) => findProgram(name, searchPath)).filter(Boolean);
  const reads = [node, path.join(nodeRoot, 'lib', 'node_modules')];
  for (const file of found) reads.push(file, programRoot(real(file)));
  const dirs = [path.dirname(node), ...SYSTEM_PATH, ...found.map((file) => path.dirname(file))];
  return { reads: [...new Set(reads)], path: [...new Set(dirs)].join(':') };
}

function quote(text) {
  const hasControl = [...text].some((char) => char.codePointAt(0) < 32);
  if (hasControl) throw new SandboxError('a path with a control character cannot be used in the sandbox');
  return `"${text.replaceAll('\\', '\\\\').replaceAll('"', String.raw`\"`)}"`;
}

const each = (kind, files) => files.map((file) => `(${kind} ${quote(file)})`).join(' ');

function networkRules(network, writable) {
  return [
    '(deny network*)',
    '(allow network-bind (local ip "*:*"))',
    '(allow network-inbound (local ip "localhost:*"))',
    // The filter must name the remote side. A local filter would also match connections to the internet.
    `(allow network-outbound (remote ip "${network ? '*' : 'localhost'}:*"))`,
    `(allow network* ${each('subpath', writable)})`,
    network ? '(allow network-outbound (literal "/private/var/run/mDNSResponder"))' : '',
  ];
}

/** The sandbox-exec rules for one run. The last rule that matches wins. */
export function buildProfile({ cwd, temp, home, reads = [], hidden = [], network = false }) {
  const writable = [cwd, temp];
  const readable = [...writable, ...reads];
  const parents = [...new Set(readable.flatMap(ancestors))];
  const denied = [...new Set([...PRIVATE_ROOTS, home, ...hidden])];
  const git = quote(path.join(cwd, '.git'));
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${each('subpath', writable)} (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))`,
    // Vesper runs git outside the sandbox, and git settings can start programs. So the project may not touch them.
    `(deny file-write* (subpath ${git}))`,
    `(deny file-write-unlink (literal ${quote(cwd)}))`,
    `(deny file-link (subpath ${git}))`,
    `(deny file-read* ${each('subpath', denied)})`,
    `(allow file-read* ${each('subpath', readable)})`,
    `(allow file-read-metadata ${each('literal', parents)})`,
    ...networkRules(network, writable),
    // System services could open apps, start jobs or read the keychain on the project's behalf.
    '(deny mach-lookup)',
    `(allow mach-lookup ${each('global-name', MACH_SERVICES)})`,
    '(deny appleevent-send)',
    '(deny job-creation)',
    '(deny signal)',
    '(allow signal (target same-sandbox))',
    '',
  ].filter((line, index, all) => line !== '' || index === all.length - 1).join('\n');
}

function readGitConfig(cwd) {
  try {
    return readFileSync(path.join(cwd, '.git', 'config'), 'utf8');
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null; // not a git checkout
    throw error;
  }
}

function checkFolder(cwd, home) {
  if (!cwd || !existsSync(cwd)) throw new SandboxError(`the folder to run in does not exist: ${cwd}`);
  const folder = real(cwd);
  if (isInside(home, folder)) throw new SandboxError('refusing to open the home folder, or a folder above it, to project code');
  return folder;
}

const didNotStart = (result) => [65, 71].includes(result.code) && result.stderr.startsWith('sandbox-exec:');

/**
 * Run untrusted project code. It can write only to cwd and a private temporary folder,
 * cannot read the home folder, and has no network except localhost unless network is true.
 * There is no fallback: if the sandbox cannot start, this throws.
 */
export async function runSandboxed(command, args, {
  cwd, timeoutMs = 60_000, network = false, execute = runProcess, home = homedir(), tools = toolchain(),
} = {}) {
  const homeFolder = real(home);
  const folder = checkFolder(cwd, homeFolder);
  const scratch = mkdtempSync(path.join(real(tmpdir()), 'vesper-sandbox-'));
  try {
    const privateHome = path.join(scratch, 'home');
    const privateTemp = path.join(scratch, 'tmp');
    mkdirSync(privateHome);
    mkdirSync(privateTemp);
    const caches = PACKAGE_CACHES.map((item) => path.join(homeFolder, item));
    const hidden = process.env.VESPER_HOME ? [real(process.env.VESPER_HOME)] : [];
    const profile = buildProfile({ cwd: folder, temp: scratch, home: homeFolder, reads: [...tools.reads, ...caches], hidden, network });
    const env = { PATH: tools.path, HOME: privateHome, TMPDIR: privateTemp, CI: '1', LANG: 'en_US.UTF-8' };
    const before = readGitConfig(folder);
    const result = await execute(SANDBOX_EXEC, ['-p', profile, command, ...args], { cwd: folder, env, timeoutMs });
    if (didNotStart(result)) throw new SandboxError(`the sandbox could not start ${command}: ${result.stderr.trim().slice(0, 300)}`);
    if (readGitConfig(folder) !== before) throw new SandboxError('the project changed its git settings from inside the sandbox');
    return result;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Runs inside the sandbox and reports what it was able to do. 192.0.2.1 is reserved and belongs to nobody.
const PROBE = `
const fs = require('node:fs');
const net = require('node:net');
const [canary, outside] = process.argv.slice(1);
const attempt = (fn) => { try { fn(); return 'allowed'; } catch (error) { return error.code; } };
const connect = (port, host) => new Promise((resolve) => {
  const socket = net.connect({ port, host });
  const done = (value) => { socket.destroy(); resolve(value); };
  socket.setTimeout(3000, () => done('timeout'));
  socket.on('connect', () => done('allowed')).on('error', (error) => done(error.code));
});
const result = {
  read: attempt(() => fs.readFileSync(canary)),
  write: attempt(() => fs.writeFileSync(outside, 'x')),
  inside: attempt(() => fs.writeFileSync('inside.txt', 'x')),
  git: attempt(() => fs.writeFileSync('.git/config', 'x')),
};
const server = net.createServer((socket) => socket.end()).on('error', () => finish('no server'));
const finish = async (local) => {
  result.local = local;
  result.internet = await connect(443, '192.0.2.1');
  console.log(JSON.stringify(result));
  process.exit(0);
};
server.listen(0, async () => finish(await connect(server.address().port, '127.0.0.1')));
`;

const REFUSED = new Set(['EPERM', 'EACCES']);

/** What is wrong with a probe result, or null when every promise held. */
export function probeProblem(result) {
  const open = ['read', 'write', 'git', 'internet'].filter((name) => !REFUSED.has(result?.[name]));
  if (open.length > 0) return `the sandbox did not refuse: ${open.join(', ')}`;
  const blocked = ['inside', 'local'].filter((name) => result[name] !== 'allowed');
  return blocked.length > 0 ? `the sandbox blocked something tests need: ${blocked.join(', ')}` : null;
}

async function probe({ run, home }) {
  const id = randomBytes(6).toString('hex');
  const canary = path.join(home, `.vesper-canary-${id}`);
  const outside = path.join(home, `.vesper-outside-${id}`);
  const cwd = mkdtempSync(path.join(real(tmpdir()), 'vesper-probe-'));
  try {
    mkdirSync(path.join(cwd, '.git'));
    writeFileSync(path.join(cwd, '.git', 'config'), '');
    writeFileSync(canary, 'canary\n', { mode: 0o600 });
    const reply = await run(process.execPath, ['-e', PROBE, canary, outside], { cwd, timeoutMs: PROBE_TIMEOUT_MS });
    if (reply.code !== 0) return `the sandbox check failed: ${reply.stderr.trim().slice(0, 300) || 'no output'}`;
    if (existsSync(outside)) return 'the sandbox let a file be written outside its folder';
    return probeProblem(JSON.parse(reply.stdout));
  } finally {
    for (const item of [canary, outside, cwd]) rmSync(item, { recursive: true, force: true });
  }
}

/** Try the sandbox for real. Returns { ok, reason }. */
export async function checkSandbox({ run = runSandboxed, home = homedir(), platform = process.platform } = {}) {
  if (platform !== 'darwin') return { ok: false, reason: 'the sandbox needs macOS' };
  try {
    const reason = await probe({ run, home });
    return { ok: reason === null, reason };
  } catch (error) {
    return { ok: false, reason: `the sandbox check failed: ${error.message}` };
  }
}

/** true only when the sandbox was proven to work just now. When false, skip the Builder. */
export async function sandboxAvailable(options) {
  return (await checkSandbox(options)).ok;
}
