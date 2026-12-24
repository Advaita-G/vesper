import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DAY_MS = 86_400_000;
const DEFAULT_MODEL = 'claude-opus-5-6';
const KNOWN = ['stopAt', 'maxModelCalls', 'maxFinalists', 'companiesPerScan', 'practiceCompany', 'models', 'modelTimeoutSeconds',
  'builder', 'tirion', 'sonar', 'home', 'workDir'];

export class ConfigError extends Error {
  name = 'ConfigError';
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const expand = (file) => (file === '~' || file.startsWith('~/') ? path.join(homedir(), file.slice(1)) : file);
const isInside = (child, parent) => child === parent || child.startsWith(`${parent}${path.sep}`);

/** Collects every mistake, so the person can fix them all at once. */
class Reader {
  problems = [];

  constructor(raw) {
    this.raw = raw;
  }

  fail(message) {
    this.problems.push(message);
    return null;
  }

  whole(name, { min, max, fallback, from = this.raw, label = name }) {
    const value = from[name] ?? fallback;
    const isValid = Number.isInteger(value) && value >= min && value <= max;
    return isValid ? value : this.fail(`"${label}" must be a whole number from ${min} to ${max}.`);
  }

  section(name) {
    const value = this.raw[name] ?? {};
    if (isObject(value)) return value;
    this.fail(`"${name}" must be a group of settings in { }.`);
    return {};
  }

  model(from, name) {
    const value = from[name] ?? DEFAULT_MODEL;
    const isValid = typeof value === 'string' && /^[a-z][a-z0-9.-]{1,60}$/.test(value);
    return isValid ? value : this.fail(`"models.${name}" must be a model name such as "${DEFAULT_MODEL}".`);
  }

  folder(value, label) {
    if (isText(value) && path.isAbsolute(expand(value))) return path.resolve(expand(value));
    return this.fail(`${label} must be a full folder path, such as "/Users/you/.vesper" or "~/.vesper".`);
  }
}

/** "07:30" is the next time the clock shows it. Anything else must be a full ISO time. */
export function readStopAt(value, now = Date.now()) {
  if (typeof value !== 'string') return null;
  const clock = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (clock) {
    const at = new Date(now);
    at.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    if (at.getTime() <= now) at.setDate(at.getDate() + 1);
    return at.toISOString();
  }
  const isIso = /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value) && !Number.isNaN(Date.parse(value));
  return isIso ? new Date(value).toISOString() : null;
}

/** A new night must stop in the next 24 hours. A resumed one may be past its stop time: it then only finishes. */
export function checkStopAt(stopAt, now = Date.now()) {
  const left = Date.parse(stopAt) - now;
  if (left <= 0) throw new ConfigError(`"stopAt" is ${stopAt}, which is in the past. Pick a later time, such as "07:00".`);
  if (left > DAY_MS) throw new ConfigError(`"stopAt" is ${stopAt}, more than 24 hours away. Pick a time in the next 24 hours.`);
}

function readTirion(reader) {
  const { path: command = 'tirion', home = null } = reader.section('tirion');
  const hint = '"tirion.path" must be "tirion" or the full path of the program.';
  if (!isText(command)) return reader.fail(hint);
  const file = expand(command);
  if (file.includes('/') && !path.isAbsolute(file)) return reader.fail(hint);
  if (file.includes('/') && !existsSync(file)) return reader.fail(`"tirion.path" points to ${command}, but there is no such file.`);
  return { path: file, home: home === null ? null : reader.folder(home, '"tirion.home"') };
}

function readSonarUrl(reader, value) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  const isSafe = url && (url.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname));
  return isSafe ? url.href.replace(/\/$/, '') : reader.fail('"sonar.baseUrl" must be an https address, such as "https://sonarcloud.io".');
}

function readSonar(reader) {
  if (reader.raw.sonar === undefined || reader.raw.sonar === null) return null;
  const { projectKey, organization = null, baseUrl = 'https://sonarcloud.io', tokenEnv = 'SONAR_TOKEN', scanner = 'sonar-scanner', ...rest } = reader.section('sonar');
  if ('token' in rest) reader.fail('Do not write the SonarQube token in this file. Put it in an environment variable and name that in "sonar.tokenEnv".');
  if (typeof projectKey !== 'string' || !/^[\w.:-]{1,400}$/.test(projectKey)) reader.fail('"sonar.projectKey" must be the key of your SonarQube project.');
  if (organization !== null && !isText(organization)) reader.fail('"sonar.organization" must be text, or be left out.');
  if (typeof tokenEnv !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(tokenEnv)) reader.fail('"sonar.tokenEnv" must be the name of an environment variable, such as "SONAR_TOKEN".');
  if (!isText(scanner)) reader.fail('"sonar.scanner" must be "sonar-scanner" or the full path of the program.');
  return { projectKey, organization, baseUrl: readSonarUrl(reader, baseUrl), tokenEnv, scanner };
}

/** The private folder. VESPER_HOME wins over the file, because the website sets it. */
function readHome(reader, env) {
  const home = env.VESPER_HOME
    ? reader.folder(env.VESPER_HOME, 'The environment variable VESPER_HOME')
    : reader.folder(reader.raw.home ?? '~/.vesper', '"home"');
  if (home && isInside(home, path.resolve(ROOT))) return reader.fail(`VESPER_HOME is ${home}, inside the Vesper code. Private data must stay outside it, for example in ~/.vesper.`);
  return home;
}

function readWorkDir(reader, home) {
  if (reader.raw.workDir !== undefined) return reader.folder(reader.raw.workDir, '"workDir"');
  // Beside the private folder and not in it, so strangers' code never sits next to the profile.
  return home && `${home}-work`;
}

/** Check the settings and fill in the defaults. Throws one ConfigError that lists every mistake. */
export function readConfig(raw, { env = process.env, now = Date.now() } = {}) {
  if (!isObject(raw)) throw new ConfigError('The settings must be one JSON object in { }.');
  const reader = new Reader(raw);
  const unknown = Object.keys(raw).filter((name) => !KNOWN.includes(name));
  if (unknown.length > 0) reader.fail(`Vesper does not know these settings: ${unknown.join(', ')}. Check the spelling.`);
  const models = reader.section('models');
  const builder = reader.section('builder');
  const { reviewer = 'claude' } = builder;
  if (!['claude', 'codex'].includes(reviewer)) reader.fail('"builder.reviewer" must be "claude" or "codex".');
  const home = readHome(reader, env);
  const stopAt = readStopAt(raw.stopAt, now) ?? reader.fail('"stopAt" must be a clock time such as "07:00", or a full time such as "2026-12-23T07:00:00+05:30".');
  const { practiceCompany = null } = raw;
  if (practiceCompany !== null && !isText(practiceCompany)) reader.fail('"practiceCompany" must be a company from src/jobs/companies.json, such as "exa".');
  const config = {
    stopAt,
    stopAtSetting: raw.stopAt,
    maxModelCalls: reader.whole('maxModelCalls', { min: 1, max: 2000 }),
    maxFinalists: reader.whole('maxFinalists', { min: 1, max: 10, fallback: 3 }),
    companiesPerScan: reader.whole('companiesPerScan', { min: 1, max: 100, fallback: 15 }),
    practiceCompany,
    practice: false,
    models: { crew: reader.model(models, 'crew'), builder: reader.model(models, 'builder') },
    modelTimeoutMs: reader.whole('modelTimeoutSeconds', { min: 30, max: 1800, fallback: 300 }) * 1000,
    builder: {
      reviewer,
      tries: reader.whole('tries', { min: 1, max: 2, fallback: 2, from: builder, label: 'builder.tries' }),
      minutesPerTry: reader.whole('minutesPerTry', { min: 5, max: 20, fallback: 20, from: builder, label: 'builder.minutesPerTry' }),
    },
    tirion: readTirion(reader),
    sonar: readSonar(reader),
    home,
    workDir: readWorkDir(reader, home),
  };
  if (reader.problems.length > 0) throw new ConfigError(reader.problems.join('\n'));
  return config;
}

function readFile(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw new ConfigError(`The settings file ${file} could not be read: ${error.message}`);
    throw new ConfigError(`There is no settings file at ${file}. Make one with: cp vesper.config.example.json vesper.config.json`);
  }
}

export function loadConfig(file, options) {
  const text = readFile(file);
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`${file} is not valid JSON: ${error.message}`);
  }
  try {
    return readConfig(raw, options);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    throw new ConfigError(`${file} needs a change:\n${error.message}`);
  }
}

/** "runs/<id>" lives in the private folder, because a run holds drafts with contact details. A full path is used as it is. */
export function runFolder(run, home) {
  const dir = path.resolve(home, expand(run));
  if (isInside(dir, path.resolve(ROOT))) throw new ConfigError(`${dir} is inside the Vesper code. A run holds private data. Use "runs/<id>" or a folder elsewhere.`);
  return dir;
}
