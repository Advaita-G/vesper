import { mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { readJson, writeJsonAtomic } from './journal.mjs';

/** A name that is safe as a file name. */
export const safe = (name) => name.replace(/[^A-Za-z0-9._~-]/g, '_');

/**
 * Durable state of one run directory. Every write is atomic, so a SIGKILL
 * leaves each file either old or new, never half-written.
 */
export class RunStore {
  constructor(dir) {
    this.dir = dir;
    for (const sub of ['receipts', 'cases', 'units', 'queue', 'work', 'cache']) mkdirSync(path.join(dir, sub), { recursive: true });
  }

  path(...parts) {
    return path.join(this.dir, ...parts);
  }

  state() {
    return readJson(this.path('state.json'));
  }

  saveState(state) {
    writeJsonAtomic(this.path('state.json'), state);
  }

  // Finished step results. A step that already has one is never run again.
  receiptFile(key) {
    return this.path('receipts', `${safe(key)}.json`);
  }

  receipt(key) {
    return readJson(this.receiptFile(key));
  }

  /** Run fn once per key. The start is saved first, so a restart sees the attempt number. */
  async once(key, stage, fn) {
    const prior = this.receipt(key);
    if (prior?.done) return { result: prior.result, replayed: true, attempt: prior.attempts };
    const attempt = (prior?.attempts ?? 0) + 1;
    writeJsonAtomic(this.receiptFile(key), { key, stage, attempts: attempt, done: false });
    const result = await fn(attempt);
    writeJsonAtomic(this.receiptFile(key), { key, stage, attempts: attempt, done: true, result });
    return { result, replayed: false, attempt };
  }

  /** How many steps finished, by stage. */
  completedByStage() {
    const counts = {};
    for (const file of readdirSync(this.path('receipts'))) {
      if (!file.endsWith('.json')) continue;
      const receipt = readJson(this.path('receipts', file));
      if (receipt?.done) counts[receipt.stage] = (counts[receipt.stage] ?? 0) + 1;
    }
    return counts;
  }

  getCase(id) {
    return readJson(this.path('cases', `${safe(id)}.json`));
  }

  saveCase(id, patch) {
    const next = { ...this.getCase(id), ...patch, id };
    writeJsonAtomic(this.path('cases', `${safe(id)}.json`), next);
    return next;
  }

  cases() {
    return readdirSync(this.path('cases')).filter((f) => f.endsWith('.json')).map((f) => readJson(this.path('cases', f)));
  }

  unit(name) {
    return readJson(this.path('units', `${safe(name)}.json`), { status: 'new' });
  }

  saveUnit(name, data) {
    writeJsonAtomic(this.path('units', `${safe(name)}.json`), data);
  }

  // Groups of companies, in the order they were scanned: { n, companies, stage, jobs, open, slots }.
  groupFile(n) {
    return this.path('queue', `group-${n}.json`);
  }

  group(n) {
    return readJson(this.groupFile(n));
  }

  saveGroup(n, patch) {
    const next = { ...this.group(n), ...patch, n };
    writeJsonAtomic(this.groupFile(n), next);
    return next;
  }

  groups() {
    const list = [];
    for (let group = this.group(1); group; group = this.group(list.length + 1)) list.push(group);
    return list;
  }

  // The Builder's own steps for one repo, so a restart goes on in the middle of a fix.
  progress(name) {
    return readJson(this.path('work', `${safe(name)}.json`));
  }

  saveProgress(name, state) {
    writeJsonAtomic(this.path('work', `${safe(name)}.json`), state);
  }
}
