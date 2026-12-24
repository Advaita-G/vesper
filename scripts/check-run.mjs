// Check the published evidence offline. Only the organizers can decide event eligibility.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../runs/${file}`, import.meta.url), 'utf8');
const log = (name) => read(`${name}/log.jsonl`).trim().split('\n').map(JSON.parse);
const [, ...plug] = log('plug-test');
const trace = JSON.parse(read('plug-test/process.json'));
const kill = trace.find((row) => row.kind === 'exit' && row.text.s === 'SIGKILL');
const resumed = plug.find((event) => event.result === 'resumed from checkpoint');
assert.ok(kill.t < Date.parse(resumed.at));
assert.equal(trace.at(-1).text.c, 0);
for (const step of ['find_bug', 'test_fails_first', 'lock_test', 'fix_bug', 'full_suite', 'fails_without_fix', 'review']) {
  const done = plug.filter((e) => e.stage === 'builder' && e.step === step && e.result === 'done');
  assert.equal(done.length, 1, step);
  const beforeKill = ['find_bug', 'test_fails_first', 'lock_test'].includes(step);
  assert.ok(beforeKill ? Date.parse(done[0].at) < kill.t : done[0].at > resumed.at, step);
}
assert.ok(plug.some((e) => e.result.includes('not_configured')));
console.log('Crash test: SIGKILL, resume, one completion per checked step. Original gate unavailable.');

const replay = JSON.parse(read('exa/results.json'));
assert.equal(createHash('sha256').update(read('exa/exa-js.patch')).digest('hex'), replay.sha256);
assert.deepEqual(replay.analyses.map((a) => a.projectStatus.status), ['ERROR', 'OK']);
const coverage = replay.analyses.map((a) => a.projectStatus.conditions.find((c) => c.metricKey === 'new_coverage'));
assert.deepEqual(coverage.map((c) => [Number(c.actualValue), Number(c.errorThreshold)]), [[0, 80], [95, 80]]);
assert.ok(replay.checks.some((c) => c.name === 'sonar') && replay.checks.every((c) => c.ok));
console.log('Separate replay: patch digest matches. Coverage went from 0% to 95% against the same 80% minimum. Gate: ERROR to OK.');

const [summary, ...events] = log('night-1');
assert.equal(summary.status, 'finished', 'the unattended shift has not finished');
assert.equal(summary.damagedLines, 0);
const shifts = events.filter((e) => e.stage === 'shift');
assert.equal(shifts.length, 2);
assert.equal(shifts[0].result, 'started');
assert.match(shifts[1].result, /^finished/);
assert.equal(summary.restarts, 0);
const times = events.map((e) => Date.parse(e.at));
const gaps = times.slice(1).map((time, i) => time - times[i]);
assert.ok(gaps.every((ms) => ms >= 0 && ms <= 11 * 60_000), 'time went backwards or a gap exceeded 11 minutes');
assert.equal(shifts[0].at, summary.start);
assert.ok(Math.abs(Date.parse(summary.end) - Date.parse(shifts[1].at)) < 1000, 'end time differs from final event');
const elapsed = Date.parse(summary.end) - Date.parse(summary.start);
assert.ok(elapsed >= 6 * 3_600_000, 'under six hours');
assert.equal(summary.unattendedHours, Math.round(elapsed / 36_000) / 100);
const beats = events.filter((e) => e.stage === 'heartbeat').length;
const scans = events.filter((e) => e.stage === 'scout' && e.result.startsWith('done: 140 internships at 70 of 76 companies'));
assert.equal(scans.length, 6, 'expected six full board rechecks');
assert.equal(beats, 74, 'missing heartbeat');
assert.ok(scans.some((e) => Date.parse(e.at) - times[0] >= 5 * 3_600_000), 'missing late board check');
console.log(`${summary.runId}: ${events[0].at} to ${events.at(-1).at}`);
console.log(`${summary.unattendedHours} hours, ${beats} heartbeats, longest gap ${Math.ceil(Math.max(...gaps) / 1000)} seconds.`);
console.log('Rechecks reaching 70 of 76 companies (UTC):', scans.map((e) => e.at.slice(11, 19)).join(', '));

const [fresh, ...steps] = log('exa-fresh');
const result = JSON.parse(read('exa-fresh/results.json'));
assert.equal(fresh.runId, result.runId);
assert.equal(fresh.status, 'finished');
assert.equal(fresh.restarts, 0);
assert.equal(result.attempts, 1);
assert.equal(result.reviewer, 'claude');
assert.ok(result.checks.length === 7 && result.checks.every((check) => check.ok));
assert.equal(createHash('sha256').update(read('exa-fresh/exa-js.patch')).digest('hex'), result.sha256);
const completed = steps.filter((e) => e.stage === 'builder' && e.result === 'done');
assert.deepEqual(completed.map((e) => e.step), [
  'baseline', 'find_bug', 'test_fails_first', 'not_reported', 'lock_test', 'fix_bug', 'fix_scope', 'fix_passes',
  'full_suite', 'type_check', 'fails_without_fix', 'review', 'sonar', 'commit',
]);
const { before, after, projectStatus, url } = result.sonar;
assert.equal(before.projectVersion.replace(/-before$/, '-after'), after.projectVersion);
assert.equal(new URL(url).searchParams.get('analysisId'), after.key);
assert.equal(projectStatus.status, 'OK');
const metric = projectStatus.conditions.find((c) => c.metricKey === 'new_coverage');
assert.deepEqual([Number(metric.actualValue), Number(metric.errorThreshold)], [100, 80]);
const writer = steps.find((e) => e.stage === 'writer' && e.result.startsWith('done:'));
assert.ok(writer.at >= completed.at(-1).at && result.draft.checked && result.draft.proofExcerpt.length);
console.log('Fresh Exa practice: one attempt, Claude review, 100% new coverage, local commit before draft.');
