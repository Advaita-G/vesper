import { chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  addressesIn, confirmedFacts, mentions, sortAnswers, wordsOf,
} from '../apply/claims.mjs';
import { digest } from '../night/journal.mjs';
import { factFrame, jobQuestion } from '../profile/questions.mjs';
import { cleanText } from '../profile/resume.mjs';
import { readControls } from './read-form.mjs';

const ACTION_TIMEOUT_MS = 5_000;
const LOAD_TIMEOUT_MS = 45_000;
const SETTLE_MS = 500; // lets the page's own late reactions to filling run into the block
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export class FormError extends Error {
  name = 'FormError';

  /** code: bad_url | not_opened | no_screenshot */
  constructor(code, message, options) {
    super(message, options);
    this.code = code;
  }
}

// ---------- What only the person may do ----------

const CHOICE_TYPES = new Set(['radio', 'checkbox', 'select-one', 'select-multiple', 'combobox']);
const SIGNATURE_WORDS = ['signature', 'e signature', 'sign here', 'sign below', 'i certify', 'certify', 'attest', 'i agree', 'type your name to'];
const CONSENT_WORDS = [...SIGNATURE_WORDS, 'consent', 'agree', 'agreement', 'accept', 'terms', 'privacy', 'acknowledge', 'acknowledgement',
  'i confirm', 'declare', 'declaration', 'i understand', 'i have read', 'i authorize', 'i authorise', 'sign'];
const CONSENT_OPTIONS = ['i agree', 'i certify', 'i consent', 'i accept', 'i acknowledge', 'i confirm', 'i attest', 'i declare', 'i understand', 'i have read'];
const HUMAN_WORDS = ['captcha', 'recaptcha', 'hcaptcha', 'not a robot', 'are you human', 'are you a robot'];
const RESUME_WORDS = ['resume', 'cv', 'curriculum vitae', 'r\u00e9sum\u00e9'];

const fieldText = ({ field, label }) => `${field.replaceAll('_', ' ')} . ${label}`;

function isConsent({ label, type, options }) {
  if (!CHOICE_TYPES.has(type)) return mentions(label, SIGNATURE_WORDS);
  return mentions(label, CONSENT_WORDS) || options.some((option) => mentions(option, CONSENT_OPTIONS));
}

const isResume = (field) => field.type === 'file' && mentions(fieldText(field), RESUME_WORDS) && !mentions(field.label, ['cover letter']);

/** Why a field is left for the person, or null when Vesper may fill it. */
function whyLeft(field) {
  if (mentions(fieldText(field), HUMAN_WORDS)) return 'This checks that you are human.';
  if (isConsent(field)) return 'Only you can agree or sign.';
  if (field.type === 'custom') return 'Vesper cannot fill this kind of field.';
  if (field.type === 'file' && !isResume(field)) return 'Vesper only attaches your resume here. Add this file yourself.';
  return null;
}

// ---------- Finding an answer ----------

// Words that tie a question to one company, so an answer given to another company may be wrong here.
const COMPANY_WORDS = ['us', 'we', 'our', 'here', 'this', 'the company', 'the role', 'the position', 'the job', 'the country'];
const GROUP_NAMES = ['personal information', 'personal details', 'contact information', 'contact details', 'your details', 'about you', 'basic information'];

const lower = (text) => wordsOf(text).join(' ').toLowerCase();

/** The label without a general legend. "Emergency contact: Email" stays whole, so it is not taken for the person's own. */
function ownLabel({ label }) {
  const text = lower(label);
  const group = GROUP_NAMES.find((name) => text.startsWith(`${name} `));
  return group ? text.slice(group.length + 1) : text;
}

const linkOf = (start, parts) => (link) => link.startsWith(start) && link.split('/').length === parts;
const CONTACT_FIELDS = [
  { labels: ['email', 'e mail', 'email address', 'e mail address', 'your email', 'your email address'], kind: 'contact', isMatch: (link) => link.includes('@'), prefix: '' },
  { labels: ['github', 'github url', 'github profile', 'github link', 'github profile url'], kind: 'link', isMatch: linkOf('github.com/', 2), prefix: 'https://' },
  { labels: ['linkedin', 'linkedin url', 'linkedin profile', 'linkedin link', 'linkedin profile url'], kind: 'link', isMatch: linkOf('linkedin.com/in/', 3), prefix: 'https://' },
];

/** An address the facts give exactly once. Two different ones are a choice for the person. */
function fromContact(field, { facts }) {
  const contact = CONTACT_FIELDS.find(({ labels }) => labels.includes(ownLabel(field)));
  if (!contact) return null;
  const found = facts.filter((fact) => fact.kind === contact.kind)
    .flatMap((fact) => addressesIn(fact.text).filter(contact.isMatch).map((link) => ({ link, fact })));
  const isOne = new Set(found.map(({ link }) => link)).size === 1;
  return isOne ? { value: `${contact.prefix}${found[0].link}`, factIds: [found[0].fact.id] } : null;
}

const toQuestion = (field, job) => jobQuestion({ ...field, name: field.field }, job);

/** The person's own answer to this same question, here or on an earlier form. */
function fromSavedAnswer(field, { facts, job }) {
  const question = toQuestion(field, job);
  const { prefix } = factFrame(question.id, question.text);
  const isBound = field.type === 'textarea' || mentions(question.text, COMPANY_WORDS);
  const answers = facts.filter((fact) => fact.source?.type === 'answer');
  const fact = answers.find((item) => item.id === `f_${digest({ questionId: question.id })}`)
    ?? answers.find((item) => !isBound && item.text.startsWith(prefix));
  return fact ? { value: fact.source.quote, factIds: [fact.id] } : null;
}

const fromDraft = (field, { answers }) => answers.find((answer) => answer.field === field.field) ?? null;

/** Draft answers that rest on confirmed facts. sortAnswers drops sensitive ones the person did not answer. */
function usableAnswers({ fields, facts, draft, job }) {
  const known = new Set(facts.map((fact) => fact.id));
  const byName = new Map(fields.map((field) => [field.field, field]));
  const answers = (draft?.answers ?? []).filter(({ field, factIds }) => byName.get(field)?.label
    && Array.isArray(factIds) && factIds.length > 0 && factIds.every((id) => known.has(id)));
  // A label such as "Please select" can hide a sensitive topic, so the options count as part of it.
  const labelled = answers.map((answer) => ({ ...answer, label: [byName.get(answer.field).label, ...byName.get(answer.field).options].join(' . ') }));
  const named = fields.map((field) => ({ ...field, name: field.field }));
  return sortAnswers({ draft: { answers: labelled }, facts, job, fields: named }).answers;
}

// ---------- Making an answer fit the field ----------

const findOption = (options, text) => options.find((option) => option.toLowerCase() === cleanText(text).toLowerCase()) ?? null;

function fitMany(options, text) {
  const whole = findOption(options, text);
  if (whole) return [whole];
  const parts = text.split(/[,;\n]/).filter((part) => part.trim()).map((part) => findOption(options, part));
  return parts.length > 0 && parts.every(Boolean) ? [...new Set(parts)] : null;
}

/** The answer in the form the field takes, or null when it does not fit exactly. */
function fitValue({ type, options }, text) {
  if (!cleanText(text)) return null;
  if (type === 'select-multiple' || (type === 'checkbox' && options.length > 0)) return fitMany(options, text);
  if (type === 'checkbox') return findOption(['Yes', 'No'], text);
  return options.length > 0 || type === 'radio' || type === 'select-one' ? findOption(options, text) : text;
}

function findAnswer(field, context) {
  if (isResume(field)) return { value: 'resume', factIds: [] };
  for (const source of [fromSavedAnswer, fromContact, fromDraft]) {
    const answer = source(field, context);
    const value = answer && fitValue(field, answer.value);
    if (value) return { value, factIds: answer.factIds };
  }
  return null;
}

/**
 * Decide what goes into each field. Returns { filled, questions, left }:
 * filled is [{ field, label, type, value, factIds }], questions asks about required fields nothing answers,
 * and left is [{ field, label, why }], the fields only the person may fill. job ties questions to one opening.
 */
export function planFill({ fields, facts, draft = null, job = null }) {
  const confirmed = confirmedFacts(facts);
  const opening = { id: null, company: 'The company', ...job };
  const context = { facts: confirmed, job: opening, answers: usableAnswers({ fields, facts: confirmed, draft, job: opening }) };
  const plan = { filled: [], questions: [], left: [] };
  for (const field of fields) {
    const { field: name, label, type, required } = field;
    const why = whyLeft(field);
    const answer = why ? null : findAnswer(field, context);
    if (why) plan.left.push({ field: name, label, why });
    else if (answer) plan.filled.push({ field: name, label, type, ...answer });
    else if (required) plan.questions.push(toQuestion(field, opening));
  }
  return plan;
}

// ---------- Making sure nothing is submitted ----------

/** Runs inside the page: stops every form submission, whether a person, a button or a script starts it. */
function guardPage() {
  if (window.vesperGuard) return;
  const guard = { isOn: true, attempts: 0 };
  const { submit } = HTMLFormElement.prototype;
  window.vesperGuard = guard;
  window.addEventListener('submit', (event) => {
    if (!guard.isOn) return;
    guard.attempts += 1;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  HTMLFormElement.prototype.submit = function guardedSubmit() {
    if (guard.isOn) guard.attempts += 1;
    else submit.call(this);
  };
}

function isPageNavigation(request) {
  if (!request.isNavigationRequest()) return false;
  try {
    return request.frame().parentFrame() === null;
  } catch {
    return true; // a new window has no frame yet
  }
}

/** Refuse everything that could carry answers away: requests that send data, and leaving the page. */
function guardRequest(route) {
  const request = route.request();
  const isSafe = SAFE_METHODS.has(request.method()) && !isPageNavigation(request);
  return isSafe ? route.fallback() : route.abort('aborted');
}

async function blockSubmission(page) {
  const context = page.context();
  await context.route('**/*', guardRequest);
  await page.evaluate(guardPage);
  return {
    openNetwork: () => context.unroute('**/*', guardRequest),
    openForms: () => page.evaluate(() => { window.vesperGuard.isOn = false; }),
    attempts: () => page.evaluate(() => window.vesperGuard.attempts),
  };
}

// ---------- Filling ----------

const locate = (page, { index }) => page.locator(`[data-vesper-control="${index}"]`);
const lettersOf = (text) => wordsOf(text).join('');

async function fillText({ page, field, value }) {
  const control = locate(page, field.controls[0]);
  await control.fill(value, { timeout: ACTION_TIMEOUT_MS });
  // A form may add spaces or dashes. It may not cut the answer short.
  if (lettersOf(await control.inputValue()) === lettersOf(value)) return;
  await control.fill('', { timeout: ACTION_TIMEOUT_MS });
  throw new Error('the form changed the answer');
}

/** Tick exactly this input. A click by position could land on a link or a submit button instead. */
async function setChecked(page, control, isWanted) {
  const input = locate(page, control);
  if (await input.isChecked() !== isWanted) await input.evaluate((node) => node.click());
  if (await input.isChecked() !== isWanted) throw new Error('the choice did not stay');
}

async function fillChoice({ page, field, value }) {
  const wanted = [value].flat();
  const chosen = field.controls.filter(({ option }) => wanted.includes(option));
  if (chosen.length !== wanted.length) throw new Error('an option is missing');
  for (const control of chosen) await setChecked(page, control, true);
}

async function fillCheckbox(entry) {
  if (entry.field.options.length > 0) return fillChoice(entry);
  return setChecked(entry.page, entry.field.controls[0], entry.value === 'Yes');
}

async function fillSelect({ page, field, value }) {
  const labels = [value].flat().map((label) => ({ label }));
  await locate(page, field.controls[0]).selectOption(labels, { timeout: ACTION_TIMEOUT_MS });
}

/** Type into a text box with a list, then pick the option with exactly this name. */
async function fillCombobox({ page, field, value }) {
  const control = locate(page, field.controls[0]);
  await control.fill(value, { timeout: ACTION_TIMEOUT_MS });
  try {
    await page.getByRole('option', { name: value, exact: true }).first().evaluate((option) => {
      if (option.closest('button:not([type="button"]), input')) throw new Error('this option is a submit button');
      option.click();
    }, undefined, { timeout: ACTION_TIMEOUT_MS });
  } catch (error) {
    await control.fill('', { timeout: ACTION_TIMEOUT_MS });
    throw error;
  }
}

async function attachResume({ page, field, resumePath }) {
  await locate(page, field.controls[0]).setInputFiles(resumePath, { timeout: ACTION_TIMEOUT_MS });
}

const FILLERS = {
  file: attachResume, radio: fillChoice, checkbox: fillCheckbox, combobox: fillCombobox, 'select-one': fillSelect, 'select-multiple': fillSelect,
};

/** Why a planned answer cannot go in, or null. The page may have changed since the plan was made. */
function whySkipped(entry, field, resumePath) {
  if (!field || field.label !== entry.label || field.type !== entry.type) return 'The form changed, so this field was not filled.';
  if (entry.type === 'file' && !resumePath) return 'No resume file was given.';
  return whyLeft(field);
}

async function fillOne({ page, entry, field, resumePath }) {
  const why = whySkipped(entry, field, resumePath);
  if (why) return why;
  try {
    await (FILLERS[entry.type] ?? fillText)({ page, field, value: entry.value, resumePath });
    return null;
  } catch {
    return 'The form did not accept this answer. Fill it in yourself.'; // reported, and the other fields go on
  }
}

async function fillEntries({ page, entries, resumePath }) {
  const fields = new Map((await readControls(page)).map((field) => [field.field, field]));
  const result = { filled: [], skipped: [] };
  for (const entry of entries) {
    const why = await fillOne({ page, entry, field: fields.get(entry.field), resumePath });
    if (why) result.skipped.push({ field: entry.field, label: entry.label, why });
    else result.filled.push(entry.field);
  }
  return result;
}

/** Runs inside the page: the name of a human check, or null. It is only looked at, never touched. */
function findHumanCheck() {
  const kinds = {
    reCAPTCHA: '.g-recaptcha, iframe[src*="recaptcha"]',
    hCaptcha: '.h-captcha, iframe[src*="hcaptcha"]',
    Turnstile: '.cf-turnstile, iframe[src*="challenges.cloudflare.com"]',
    'human check': '[id*="captcha" i], [name*="captcha" i], [class*="captcha" i], iframe[title*="captcha" i]',
  };
  return Object.keys(kinds).find((kind) => document.querySelector(kinds[kind])) ?? null;
}

async function saveScreenshot(page, file) {
  try {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await page.screenshot({ path: file, fullPage: true });
    await chmod(file, 0o600);
  } catch (cause) {
    throw new FormError('no_screenshot', `The form was filled, but its picture could not be saved to ${file}. Check the disk and try again.`, { cause });
  }
}

/**
 * Fill the form of an open page and save a picture of it. It never submits, and submission stays blocked
 * afterwards: close the page when done. The block also stops uploads, so a resume picked here stays on this computer.
 * Returns { filled, skipped, left, humanCheck, submitAttempts, screenshotPath }.
 */
export async function fillForm({ page, plan, resumePath = null, screenshotPath = null }) {
  const guard = await blockSubmission(page);
  const result = await fillEntries({ page, entries: plan.filled, resumePath });
  await page.waitForTimeout(SETTLE_MS);
  if (screenshotPath) await saveScreenshot(page, screenshotPath);
  const [humanCheck, submitAttempts] = [await page.evaluate(findHumanCheck), await guard.attempts()];
  return { ...result, left: plan.left ?? [], humanCheck, submitAttempts, screenshotPath };
}

// ---------- Opening the form for the person ----------

function checkUrl(url) {
  const { protocol } = URL.parse(url) ?? {};
  if (protocol !== 'https:' && protocol !== 'http:') throw new FormError('bad_url', 'This job has no web address for its form. Open the job post yourself.');
}

async function openPage(browser, url) {
  const page = await browser.newPage({ viewport: null });
  await page.goto(url, { waitUntil: 'load', timeout: LOAD_TIMEOUT_MS });
  await page.locator('input:visible, select:visible, textarea:visible').first().waitFor({ timeout: LOAD_TIMEOUT_MS });
  return page;
}

/** The resume goes in last with the network open, because many forms upload a file as soon as it is picked. */
async function fillForReview({ page, plan, resumePath }) {
  const isFile = (entry) => entry.type === 'file';
  const guard = await blockSubmission(page);
  const answers = await fillEntries({ page, entries: plan.filled.filter((entry) => !isFile(entry)), resumePath });
  await page.waitForTimeout(SETTLE_MS);
  await guard.openNetwork();
  const files = await fillEntries({ page, entries: plan.filled.filter(isFile), resumePath });
  await page.waitForTimeout(SETTLE_MS);
  await guard.openForms();
  return { filled: [...answers.filled, ...files.filled], skipped: [...answers.skipped, ...files.skipped] };
}

/**
 * Open a visible browser with the same answers and leave it open. The person checks them and submits.
 * launch(options) resolves to a Playwright browser. Without resumePath the person attaches the resume.
 * Returns { browser, page, filled, skipped, left, humanCheck }.
 */
export async function openForReview({ launch, url, plan, resumePath = null }) {
  checkUrl(url);
  const browser = await launch({ headless: false });
  try {
    const page = await openPage(browser, url);
    const result = await fillForReview({ page, plan, resumePath });
    return { browser, page, ...result, left: plan.left ?? [], humanCheck: await page.evaluate(findHumanCheck) };
  } catch (cause) {
    await browser.close();
    throw new FormError('not_opened', 'The form could not be opened and filled. Open the job post yourself, or try again.', { cause });
  }
}
