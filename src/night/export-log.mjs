#!/usr/bin/env node
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { coreQuestion } from '../profile/questions.mjs';
import { readConfig, runFolder } from './config.mjs';
import {
  readJournal, readJson, redact, writeFileAtomic,
} from './journal.mjs';
import { RunStore } from './store.mjs';

// Make the log of a night safe to publish:
//   node src/night/export-log.mjs --run runs/<id> [--out <folder>]

const HOUR_MS = 3_600_000;
const MAX_GAP_MS = 11 * 60_000; // the night writes a line every 5 minutes, so a longer silence means it was not running
const PASSAGE_WORDS = 4; // this many words in a row from the profile count as profile text
const REMOVED = '[removed]';
const EMAIL = /[^\s@<>"'(),;:]{1,64}@[^\s@<>"'(),;:]{1,190}/g;
const NUMBER_RUN = /\+?\d[\d ().-]{7,20}\d/g;
const LABELS = new Set(['Email', 'Phone', 'Name', 'Mobile', 'Address', 'Contact', 'Links', 'Link', 'GitHub', 'LinkedIn']);
const OPTIONS = ['q_age', 'q_sponsorship', 'q_remote', 'q_paid'].flatMap((id) => coreQuestion(id).options.map((option) => option.toLowerCase()));

export class LeakError extends Error {
  name = 'LeakError';
}

const collapse = (text) => String(text ?? '').split(/\s+/).filter(Boolean).join(' ');
const escapePattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
const wholeWord = (text, flags) => new RegExp(String.raw`(?<![\p{L}\p{N}])${escapePattern(text)}(?![\p{L}\p{N}])`, flags);
const wordSpans = (text) => [...text.matchAll(/[\p{L}\p{N}']+/gu)].map((match) => ({
  word: match[0].toLowerCase(), start: match.index, end: match.index + match[0].length,
}));

// ---------- What is private ----------

/** The value of a fact without its label: "Email: a@b.c" is "a@b.c". */
const valueOf = (text) => collapse(text.includes(': ') ? text.slice(text.indexOf(': ') + 2) : text);

const valuesOf = (fact) => [fact.text, valueOf(fact.text), fact.source?.quote].map(collapse).filter(Boolean);

/** The words of a name. They count one by one, because a log can hold a first name alone. */
function namesIn(fact) {
  if (fact.kind !== 'contact' || /[@\d]/.test(valueOf(fact.text))) return [];
  return valueOf(fact.text).split(/[\s,]+/).filter((word) => /^\p{Lu}[\p{L}'-]+$/u.test(word) && !LABELS.has(word));
}

/** Plain patterns for everything in the profile, longest first. Answers such as "Yes" say nothing alone and stay. */
function profilePatterns({ facts, answers }) {
  const values = new Set([...facts.flatMap(valuesOf), ...answers.map((answer) => collapse(answer.value))]);
  const links = facts.filter((fact) => fact.kind === 'link').flatMap((fact) => fact.text.split(/[\s,]+/)).filter((word) => /[./]/.test(word));
  const wanted = [...values, ...links].filter((value) => value.length >= 4 && !OPTIONS.includes(value.toLowerCase()));
  const names = [...new Set(facts.flatMap(namesIn))].map((name) => wholeWord(name, 'gu'));
  return [...wanted.sort((a, b) => b.length - a.length).map((value) => wholeWord(value, 'giu')), ...names];
}

function passagesOf({ facts }) {
  const passages = new Set();
  for (const text of facts.flatMap(valuesOf)) {
    const words = wordSpans(text).map((span) => span.word);
    for (let i = 0; i + PASSAGE_WORDS <= words.length; i += 1) passages.add(words.slice(i, i + PASSAGE_WORDS).join(' '));
  }
  return passages;
}

function removePassages(text, passages) {
  const spans = wordSpans(text);
  let clean = '';
  let from = 0;
  for (let i = 0; i + PASSAGE_WORDS <= spans.length; i += 1) {
    const group = spans.slice(i, i + PASSAGE_WORDS);
    if (!passages.has(group.map((span) => span.word).join(' '))) continue;
    if (group[0].start >= from) clean += text.slice(from, group[0].start) + REMOVED;
    from = group.at(-1).end;
  }
  return clean + text.slice(from);
}

function hidePhone(text) {
  const digits = text.replace(/\D/g, '').length;
  const isDate = /^\d{4}-\d\d-\d\d/.test(text);
  return digits >= 8 && !isDate ? REMOVED : text;
}

/** Returns a function that takes private details out of one text. */
export function makeCleaner(profile) {
  const patterns = profilePatterns(profile);
  const passages = passagesOf(profile);
  return (value) => {
    if (typeof value !== 'string') return null;
    let text = redact(collapse(value)).replace(EMAIL, REMOVED).replace(NUMBER_RUN, hidePhone);
    for (const pattern of patterns) text = text.replace(pattern, REMOVED);
    return removePassages(text, passages);
  };
}

/** A phone number counts however it is spaced. */
function contactPatterns(fact) {
  const digits = valueOf(fact.text).replace(/\D/g, '');
  const phone = digits.length >= 7 ? [new RegExp([...digits].join(String.raw`[^\d\n]{0,3}`))] : [];
  return [...valuesOf(fact).map((value) => new RegExp(escapePattern(value), 'iu')), ...namesIn(fact).map((name) => wholeWord(name, 'u')), ...phone];
}

/** The last check, on the finished text. The message names the fact by its id only. */
export function checkForLeaks(text, { facts }) {
  const leaked = facts.filter((fact) => fact.kind === 'contact' && fact.status === 'confirmed')
    .filter((fact) => contactPatterns(fact).some((pattern) => pattern.test(text)));
  if (leaked.length === 0) return;
  throw new LeakError(`The log still holds contact details (fact ${leaked.map((fact) => fact.id).join(', ')}). Nothing was written.`);
}

// ---------- The log ----------

/** Only named fields leave the journal, so a new private field cannot slip out. */
function publicStep(record, { clean, companyOf }) {
  const { receipt } = record;
  return {
    at: record.ts,
    company: companyOf(record.caseId),
    caseId: record.caseId,
    stage: record.stage,
    step: receipt?.step ?? receipt?.unit ?? receipt?.current ?? null,
    agent: record.agent ?? receipt?.role ?? null,
    result: clean(record.decision),
    attempt: record.attempt,
    elapsedMs: record.elapsedMs,
    callsUsed: receipt?.callsUsed ?? null,
  };
}

/** Time the night was really running. Silent gaps, after a kill or while the Mac slept, do not count. */
function runningMs(records) {
  let total = 0;
  for (let i = 1; i < records.length; i += 1) {
    const gap = Date.parse(records[i].ts) - Date.parse(records[i - 1].ts);
    if (gap > 0 && gap <= MAX_GAP_MS) total += gap;
  }
  return total;
}

function summarize({ records, torn, state, store, clean }) {
  const byStatus = {};
  for (const { status } of store.cases()) byStatus[status] = (byStatus[status] ?? 0) + 1;
  return {
    type: 'summary',
    runId: state.runId,
    start: records[0].ts,
    end: state.endedAt ?? records.at(-1).ts,
    status: state.status,
    endReason: clean(state.endReason),
    unattendedHours: Math.round((runningMs(records) / HOUR_MS) * 100) / 100,
    restarts: records.filter((record) => record.stage === 'shift' && record.decision === 'resumed').length,
    aiCalls: readJson(store.path('model-budget.json'))?.used ?? 0,
    applications: byStatus,
    damagedLines: torn,
    note: `Names, email addresses, phone numbers, home folders and profile text became "${REMOVED}" or "~". Silent gaps of more than 11 minutes do not count as unattended hours.`,
  };
}

const isShown = (step) => step.stage !== 'heartbeat' && (step.stage === 'shift' || step.result !== 'started');

function timelineRow(step) {
  const who = [step.company, step.agent].filter(Boolean).join(', ');
  const place = who ? ` (${who})` : '';
  const seconds = step.elapsedMs >= 1000 ? ` in ${Math.round(step.elapsedMs / 1000)} s` : '';
  return `- \`${step.at.slice(0, 19).replace('T', ' ')}\` **${step.stage}**${place} ${step.step ?? ''}: ${step.result}${seconds}`.replaceAll(' :', ':');
}

function toMarkdown(summary, steps) {
  const applications = Object.entries(summary.applications).map(([status, count]) => `${count} ${status.replaceAll('_', ' ')}`).join(', ');
  return [
    `# Night ${summary.runId}`,
    '',
    `- Start: ${summary.start}`,
    `- End: ${summary.end} (${summary.status})`,
    `- Why it ended: ${summary.endReason ?? 'it has not finished'}`,
    `- Unattended hours: ${summary.unattendedHours}`,
    `- Restarts: ${summary.restarts}`,
    `- AI calls: ${summary.aiCalls}`,
    `- Job posts: ${applications || 'none'}`,
    `- Signs of life: ${steps.filter((step) => step.stage === 'heartbeat').length} heartbeats`,
    '',
    summary.note,
    '',
    '## Timeline (UTC)',
    '',
    ...steps.filter(isShown).map(timelineRow),
    '',
  ].join('\n');
}

/** The facts of that night plus the facts of today, because either can be in the log. */
function readFacts(store, home) {
  const profiles = [store.path('profile.json'), home && path.join(home, 'profile.json')].filter(Boolean).map((file) => readJson(file)).filter(Boolean);
  if (profiles.length === 0) throw new Error('there is no saved profile, so Vesper cannot tell what is private. Nothing was written.');
  return { facts: profiles.flatMap((profile) => profile.facts ?? []), answers: profiles.flatMap((profile) => profile.answers ?? []) };
}

/** Write timeline.md and log.jsonl. Returns { files, summary }, or throws a LeakError and writes nothing. */
export function exportLog({ runDir, outDir = path.join(runDir, 'public'), home = null }) {
  if (!existsSync(path.join(runDir, 'journal.jsonl'))) throw new Error(`there is no run in ${runDir}`);
  const store = new RunStore(runDir);
  const { records, torn } = readJournal(store.path('journal.jsonl'));
  if (records.length === 0) throw new Error(`the log of ${runDir} is empty`);
  const profile = readFacts(store, home);
  const clean = makeCleaner(profile);
  const companies = new Map(store.cases().map((item) => [item.id, item.job?.company ?? null]));
  const steps = records.map((record) => publicStep(record, { clean, companyOf: (id) => companies.get(id) ?? null }));
  const summary = summarize({ records, torn, state: store.state() ?? {}, store, clean });
  const outputs = {
    'timeline.md': toMarkdown(summary, steps),
    'log.jsonl': `${[summary, ...steps].map((line) => JSON.stringify(line)).join('\n')}\n`,
  };
  for (const text of Object.values(outputs)) checkForLeaks(text, profile);
  const files = Object.keys(outputs).map((name) => path.join(outDir, name));
  Object.values(outputs).forEach((text, i) => writeFileAtomic(files[i], text));
  return { files, summary };
}

function readArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) options[argv[i]] = argv[i + 1];
  const { '--run': run, '--out': out, ...unknown } = options;
  return run && Object.keys(unknown).length === 0 ? { run, out } : null;
}

export function main(argv) {
  const args = readArgs(argv);
  if (!args) {
    process.stderr.write('usage: node src/night/export-log.mjs --run runs/<id> [--out <folder>]\n');
    return 2;
  }
  try {
    const { home } = readConfig({ stopAt: '07:00', maxModelCalls: 1 }); // only the private folder is needed here
    const { files, summary } = exportLog({ runDir: runFolder(args.run, home), outDir: args.out && path.resolve(args.out), home });
    process.stdout.write(`${files.join('\n')}\n${summary.unattendedHours} unattended hours, ${summary.restarts} restarts. Read both files before you publish them.\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`The log was not exported: ${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
