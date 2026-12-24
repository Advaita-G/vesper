/** Fakes for every outside effect of the night. The jobs, the drafts and the checks run through the real modules. */
import {
  appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { runProcess } from '../src/builder/sandbox.mjs';
import { readConfig } from '../src/night/config.mjs';
import {
  fixDraft, makeFacts, makeJob, plainDraft,
} from '../test/apply/fixtures.mjs';

export const START = Date.parse('2026-12-22T20:00:00.000Z');
export const HOUR = 3_600_000;

const BUGGY = '/** Adds two numbers. */\nexport const add = (a, b) => a - b;\n';
const TEST = `import assert from 'node:assert/strict';
import { it } from 'node:test';
import { add } from '../src/add.mjs';
it('adds', () => assert.equal(add(1, 2), 3));
it('keeps zero', () => assert.equal(add(1, 0), 1));
`;
const REPORT = {
  found: true, title: 'Empty lines end the import', user_impact: 'An import stops at the first empty line and the other rows are lost.',
  promise: { file: 'src/add.mjs', line: 1, quote: 'Adds two numbers.' },
};

export const company = (name, github = null) => ({ slug: name.toLowerCase(), name, boards: ['ashby'], github });

export const jobAt = (name, patch = {}) => makeJob({
  id: `ashby:${name.toLowerCase()}:1`, company: name, slug: name.toLowerCase(), board: 'ashby', seenAt: new Date(START).toISOString(), ...patch,
});

export const makeConfig = (dir, patch = {}) => ({
  ...readConfig({ stopAt: new Date(START + 8 * HOUR).toISOString(), maxModelCalls: 60, maxFinalists: 3, companiesPerScan: 2, home: path.join(dir, 'home') }, { env: {}, now: START }),
  ...patch,
});

const EMAIL_FIELD = { field: 'email', label: 'Email', type: 'email', required: true, options: [] };
export const HARD_FIELD = { field: 'why', label: 'Why do you want to work here?', type: 'textarea', required: true, options: [] };

function readInput(prompt) {
  const start = prompt.lastIndexOf('\n## Input\n') + '\n## Input\n'.length;
  return JSON.parse(prompt.slice(start, prompt.lastIndexOf('\n\nAnswer with exactly one JSON object')));
}

const decide = (job) => ({
  jobId: job.id, fit: 'finalist', score: 80, unknowns: [],
  reasons: [{ text: 'The work matches.', quote: 'You will work on our JavaScript ingestion pipeline.', factIds: ['f_parser'] }],
});

function writeFor(input) {
  const text = JSON.stringify(input.proof.status === 'fixed' ? fixDraft() : plainDraft());
  return JSON.parse(text.replaceAll('Hi Lumen team', `Hi ${input.job.company} team`));
}

const ANSWERS = {
  scout: () => ({ drop: [] }),
  picker: ({ jobs }) => ({ decisions: jobs.map(decide) }),
  builder: ({ repos }) => ({ order: repos.map((repo) => repo.name), why: 'It is close to the job.' }),
  writer: writeFor,
  checker: () => ({ pass: true, problems: [] }),
};

export const reply = (value) => ({ code: 0, stdout: JSON.stringify({ type: 'result', result: JSON.stringify(value) }), stderr: '', timedOut: false });
export const limitReply = (text) => ({ code: 1, stdout: JSON.stringify({ type: 'result', is_error: true, result: text }), stderr: '', timedOut: false });

const put = (dir, file, text) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};

// The fixture repo is our own code, so it runs without the sandbox. NODE_TEST_CONTEXT would change the nested report.
const { NODE_TEST_CONTEXT, ...env } = process.env;
const run = (command, args, { cwd, timeoutMs }) => runProcess(command, args, { cwd, timeoutMs, env });

async function git(dir, ...args) {
  const result = await run('git', args, { cwd: dir, timeoutMs: 20_000 });
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function prepareRepo({ dir }) {
  put(dir, 'src/add.mjs', BUGGY);
  put(dir, 'package.json', '{"type":"module"}\n');
  put(dir, 'test/old.test.mjs', "import { it } from 'node:test';\nit('old', () => {});\n");
  await git(dir, 'init', '--quiet', '-b', 'main');
  await git(dir, 'config', 'user.name', 'Test');
  await git(dir, 'config', 'user.email', 'test@example.com');
  await git(dir, 'add', '-A');
  await git(dir, '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'first');
  const testCommand = { command: 'node', args: ['--test'], runner: { name: 'node', flags: [] } };
  return { ok: true, reason: '', commit: await git(dir, 'rev-parse', 'HEAD'), testCommand, typecheckCommand: null, baseline: { ok: true, detail: 'ok' } };
}

/** The Builder's own outside effects. Tirion is a function that edits files; git and the tests are real. */
function builderFakes(track) {
  const runTirion = ({ workspace, prompt }) => {
    const isFix = prompt.includes('The locked test file is');
    return track(isFix ? 'tirion-fix' : 'tirion-find', path.basename(workspace), async () => {
      if (isFix) put(workspace, 'src/add.mjs', BUGGY.replace('a - b', 'a + b'));
      else put(workspace, 'test/add.test.mjs', TEST);
      return { exitCode: 1, outcome: 'incomplete', sessionId: 's', text: isFix ? '' : JSON.stringify(REPORT), timedOut: false };
    });
  };
  return {
    sandboxAvailable: async () => true,
    prepareRepo: (options) => track('prepare', path.basename(options.dir), () => prepareRepo(options)),
    runTirion,
    run,
    reviewFix: ({ dir }) => track('review', path.basename(dir), async () => ({ ok: true, reviewer: 'codex', realBug: true, blocking: [], notes: [], reason: '' })),
    alreadyReported: async () => ({ reported: false, matches: [] }),
    sonar: async () => ({ ok: true, status: 'OK', findings: [] }),
  };
}

/** Writes each call to calls.jsonl. A call named in hangAt never ends the first time, so a test can kill the process there. */
function makeTrack(dir, hangAt) {
  const log = (entry) => appendFileSync(path.join(dir, 'calls.jsonl'), `${JSON.stringify(entry)}\n`);
  const marker = path.join(dir, 'hang.marker');
  return async (name, id, work) => {
    log({ phase: 'start', name, id });
    if (name === hangAt && !existsSync(marker)) {
      writeFileSync(marker, '');
      await new Promise(() => { setInterval(() => {}, 1000); });
    }
    const result = await work();
    log({ phase: 'finish', name, id });
    return result;
  };
}

export const readCalls = (dir) => readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));

/**
 * A world for one night. companies is [{ company, jobs }]. answers replaces what an agent says: a function of
 * (input, count) that returns an object, or a raw reply made with limitReply.
 */
export function makeWorld({ dir, world, answers = {}, hangAt = null, fields = () => [EMAIL_FIELD], repos = () => ['pipe'], ...deps }) {
  const clock = { now: START };
  const track = makeTrack(dir, hangAt);
  const counts = {};
  const execute = async ({ prompt }) => {
    const role = /^You are the (\w+) of a night crew/.exec(prompt)[1].toLowerCase();
    const input = readInput(prompt);
    counts[role] = (counts[role] ?? 0) + 1;
    const id = input.job?.company ?? input.jobs?.map((job) => job.id).join(',') ?? '';
    const value = await track(role, id, async () => (answers[role] ?? ANSWERS[role])(input, counts[role]));
    return value.stdout ? value : reply(value);
  };
  const scoutJobs = async ({ companies }) => {
    const jobs = world.filter((item) => companies.some(({ slug }) => slug === item.company.slug)).flatMap((item) => item.jobs);
    await track('scout_jobs', companies.map(({ slug }) => slug).join(','), async () => {});
    return { jobs, stats: { companies: companies.length, reached: companies.length, listings: jobs.length, internships: jobs.length }, problems: [] };
  };
  return {
    clock,
    counts,
    now: () => clock.now,
    deps: {
      loadProfile: () => ({ version: 1, facts: makeFacts(), answers: [], updatedAt: null }),
      loadCompanies: () => world.map((item) => item.company),
      scoutJobs,
      sandboxAvailable: async () => true,
      chooseRepo: async (org) => repos(org).map((name) => ({ name: `${org}/${name}`, url: `https://github.com/${org}/${name}.git`, language: 'JavaScript', score: 1 })),
      checkSonar: async () => ({ ok: true }),
      builder: builderFakes(track),
      stopLeftovers: async () => {},
      readForm: async (job) => fields(job),
      fillForm: async ({ job, plan }) => track('fill', job.company, async () => ({
        filled: plan.filled.map((entry) => entry.field), skipped: [], left: plan.left, humanCheck: null, submitAttempts: 0,
      })),
      sleep: async (ms) => { clock.now += ms; },
      execute,
      ...deps,
    },
  };
}
