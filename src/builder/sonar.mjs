import { setTimeout as sleep } from 'node:timers/promises';

const REQUEST_TIMEOUT_MS = 30_000;
const POLL_MS = 5_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

export class SonarError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'SonarError';
    this.status = status;
  }
}

async function requestJson(url, { token }) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new SonarError(response.status, `SonarQube answered ${response.status}`);
  return response.json();
}

function apiUrl(baseUrl, route, params) {
  const url = new URL(route, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
  }
  return url.href;
}

export async function patchProject({ baseUrl, projectKey }, token) {
  const url = apiUrl(baseUrl, 'api/components/show', { component: projectKey });
  const { component } = await requestJson(url, { token });
  return component;
}

const conditionFinding = (item) => ({
  kind: 'condition', rule: item.metricKey, message: `${item.metricKey} is ${item.actualValue}, the limit is ${item.errorThreshold}`, file: null, line: null,
});

const issueFinding = (item) => ({
  kind: 'issue', rule: item.rule, message: item.message, file: String(item.component ?? '').split(':').pop(), line: item.line ?? null,
});

async function readIssues(get, projectKey, scope) {
  const findings = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const reply = await get('api/issues/search', { componentKeys: projectKey, ...scope, resolved: false, sinceLeakPeriod: true, ps: PAGE_SIZE, p: page });
    const issues = reply.issues ?? [];
    findings.push(...issues.map(issueFinding));
    if (issues.length < PAGE_SIZE) break;
  }
  return findings;
}

/** One look at the gate: { status } when there is an answer, otherwise { waiting }. */
async function readGate(get, projectKey, scope, scanId) {
  try {
    let analysisId;
    if (scanId) {
      // The before and after must be adjacent: a concurrent upload changes the comparison baseline.
      const { analyses } = await get('api/project_analyses/search', { project: projectKey, ps: 2 });
      const [after, before] = analyses ?? [];
      if (after?.projectVersion !== `${scanId}-after`) return { waiting: 'waiting for this patch analysis' };
      if (!after.key || before?.projectVersion !== `${scanId}-before`) return { status: 'wrong_baseline', conditions: [] };
      analysisId = after.key;
    }
    const { projectStatus } = await get('api/qualitygates/project_status', analysisId ? { analysisId } : { projectKey, ...scope });
    const status = projectStatus?.status ?? 'NONE';
    return status === 'NONE' ? { waiting: 'no analysis yet' } : { status, analysisId, conditions: projectStatus.conditions ?? [] };
  } catch (error) {
    if ([401, 403].includes(error.status)) return { status: 'unauthorized', conditions: [] };
    return { waiting: error.message }; // not analysed yet, or a passing network problem
  }
}

async function describe(get, projectKey, scope, gate) {
  const failed = gate.conditions.filter((item) => item.status === 'ERROR').map(conditionFinding);
  const base = { ok: gate.status === 'OK', status: gate.status };
  if (gate.analysisId) base.analysisId = gate.analysisId;
  if (gate.status === 'wrong_baseline') return { ...base, findings: [], reason: 'another scan interrupted the patch comparison' };
  if (gate.status === 'unauthorized') return { ...base, findings: [], reason: 'SonarQube refused the token' };
  try {
    return { ...base, findings: [...failed, ...await readIssues(get, projectKey, scope)] };
  } catch (error) {
    return { ...base, findings: failed, reason: `the issue list could not be read: ${error.message}` };
  }
}

/**
 * Wait for the quality gate of the main branch, or of one other branch or pull request. Only "OK" is a pass.
 * The caller must have finished the analysis of this change first, or an older result could be read.
 */
export async function waitForGate({
  projectKey, pullRequest, branch, scanId, baseUrl = 'https://sonarcloud.io', token, fetchJson = requestJson,
  wait = sleep, timeoutMs = 300_000, now = Date.now,
} = {}) {
  if (!projectKey) return { ok: false, status: 'not_configured', findings: [] };
  const scope = pullRequest ? { pullRequest } : { branch };
  const get = (route, params) => fetchJson(apiUrl(baseUrl, route, params), { token });
  const deadline = now() + timeoutMs;
  for (;;) {
    const gate = await readGate(get, projectKey, scope, scanId);
    if (gate.status) return describe(get, projectKey, scope, gate);
    if (now() + POLL_MS > deadline) return { ok: false, status: 'timeout', findings: [], reason: gate.waiting };
    await wait(POLL_MS);
  }
}
