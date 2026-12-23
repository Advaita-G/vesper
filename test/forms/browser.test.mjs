import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  after, afterEach, before, beforeEach, describe, it,
} from 'node:test';
import { chromium } from 'playwright';
import { fillForm, openForReview } from '../../src/forms/fill.mjs';
import { readForm } from '../../src/forms/read-form.mjs';

const skip = existsSync(chromium.executablePath()) ? false : 'Chromium is not installed. Run: npx playwright install chromium';
const HTML = readFileSync(new URL('../fixtures/application-form.html', import.meta.url));

const entry = (field, label, type, value) => ({ field, label, type, value, factIds: ['f_1'] });
const FILLED = [
  entry('name', 'Your details: Full name', 'text', 'Ada Moss'),
  entry('email', 'Your details: Email', 'email', 'ada@moss.example'),
  entry('year', 'School year', 'select-one', 'Second year'),
  entry('sponsorship', 'Will you need visa sponsorship?', 'radio', 'No'),
  entry('languages', 'Languages you use', 'checkbox', ['JavaScript', 'Go']),
  entry('city', 'City', 'combobox', 'Pune'),
  entry('project', 'Describe one project', 'textarea', 'A log parser.\nIt loses nothing.'),
  entry('resume', 'Resume', 'file', 'resume'),
  entry('remote', 'I can work remotely', 'checkbox', 'Yes'), // makes the page try to submit by itself
];
const PLAN = { filled: FILLED, questions: [], left: [{ field: 'signature', label: 'Signature', why: 'Only you can agree or sign.' }] };

const valuesOf = (page) => page.evaluate(() => {
  const { elements } = document.getElementById('application');
  const ticked = (name) => [...document.getElementsByName(name)].filter((item) => item.checked).map((item) => item.value);
  return {
    name: elements.name.value,
    email: elements.email.value,
    year: elements.year.value,
    sponsorship: ticked('sponsorship'),
    languages: ticked('languages'),
    city: elements.city.dataset.picked,
    project: elements.project.value,
    resume: [...elements.resume.files].map((file) => file.name),
    remote: elements.remote.checked,
    certify: elements.certify.checked,
    signature: elements.signature.value,
    trap: elements.website_url.value,
  };
});
const EXPECTED = {
  name: 'Ada Moss', email: 'ada@moss.example', year: '2', sponsorship: ['0'], languages: ['js', 'go'], city: 'Pune',
  project: 'A log parser.\nIt loses nothing.', resume: ['ada.pdf'], remote: true, certify: false, signature: '', trap: '',
};

describe('forms in a browser', { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vesper-forms-'));
  const resumePath = path.join(dir, 'ada.pdf');
  let requests = [];
  let server;
  let browser;
  let page;
  let url;

  before(async () => {
    writeFileSync(resumePath, '%PDF-');
    server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url.split('?')[0]}`);
      response.writeHead(200, { 'content-type': 'text/html' }).end(HTML);
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    url = `http://127.0.0.1:${server.address().port}/apply`;
    browser = await chromium.launch();
  });
  after(async () => {
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
  });
  beforeEach(async () => {
    page = await browser.newPage();
    await page.goto(url);
    requests = [];
  });
  afterEach(() => page.close());

  it('ignores footer signup fields even when a saved answer matches', async () => {
    await page.setContent(`<footer><form><input name="email" type="email" placeholder="Enter work email">
      <button>Subscribe</button></form></footer>`);
    assert.deepEqual(await readForm(page), []);
    const plan = { filled: [entry('email', 'Enter work email', 'email', 'ada@moss.example')] };
    const result = await fillForm({ page, plan });
    assert.equal(result.skipped.length, 1);
    assert.equal(await page.locator('input').inputValue(), '');
  });

  it('reads the real labels, types, options and required marks', async () => {
    const fields = await readForm(page);
    const byName = Object.fromEntries(fields.map(({ field, ...rest }) => [field, rest]));
    assert.deepEqual(Object.keys(byName), ['name', 'email', 'phone', 'github', 'emergency_email', 'year', 'sponsorship', 'languages',
      'remote', 'city', 'project', 'nickname', 'gender', 'resume', 'cover_letter', 'certify', 'signature']);
    assert.deepEqual(byName.name, { label: 'Your details: Full name', type: 'text', required: true, options: [] });
    assert.deepEqual(byName.phone, { label: 'Your details: Phone', type: 'tel', required: true, options: [] });
    assert.deepEqual(byName.github, { label: 'Your details: GitHub profile', type: 'text', required: false, options: [] });
    assert.equal(byName.emergency_email.label, 'Emergency contact: Email');
    assert.deepEqual(byName.year, { label: 'School year', type: 'select-one', required: true, options: ['First year', 'Second year'] });
    assert.deepEqual(byName.sponsorship, { label: 'Will you need visa sponsorship?', type: 'radio', required: true, options: ['Yes', 'No'] });
    assert.deepEqual(byName.languages, { label: 'Languages you use', type: 'checkbox', required: false, options: ['JavaScript', 'Python', 'Go'] });
    assert.deepEqual(byName.remote, { label: 'I can work remotely', type: 'checkbox', required: false, options: [] });
    assert.equal(byName.city.type, 'combobox');
  });

  it('fills every kind of field, saves a picture and submits nothing', async () => {
    const screenshotPath = path.join(dir, 'pictures', 'form.png');
    const result = await fillForm({ page, plan: PLAN, resumePath, screenshotPath });
    assert.deepEqual(result.skipped, []);
    assert.deepEqual(result.filled, FILLED.map((item) => item.field));
    assert.deepEqual(await valuesOf(page), EXPECTED);
    assert.equal(result.humanCheck, 'reCAPTCHA');
    assert.deepEqual(result.left, PLAN.left);
    assert.equal(statSync(screenshotPath).mode & 0o777, 0o600);
    assert.equal(result.submitAttempts, 3, 'the page tried to submit in three ways');
    assert.deepEqual(requests, [], 'no submit, autosave, upload or page change reached the server');
    assert.equal(page.url(), url);
  });

  it('still blocks the submit button after filling', async () => {
    await fillForm({ page, plan: { filled: [] } });
    await page.getByRole('button', { name: 'Submit application' }).click();
    await page.evaluate(() => document.getElementById('application').submit());
    await page.waitForTimeout(200);
    assert.deepEqual(requests, []);
  });

  it('never signs or certifies, even when a plan says so, and reports what did not fit', async () => {
    const filled = [
      entry('certify', 'I certify that these answers are true', 'checkbox', 'Yes'),
      entry('signature', 'Signature', 'text', 'Ada Moss'),
      entry('nickname', 'Nickname', 'text', 'Adalina'),
      entry('year', 'School year', 'select-one', 'Third year'),
      entry('name', 'Another label', 'text', 'Ada Moss'),
      entry('gone', 'Gone', 'text', 'x'),
      entry('resume', 'Resume', 'file', 'resume'),
    ];
    const result = await fillForm({ page, plan: { filled } });
    assert.deepEqual(result.filled, []);
    assert.deepEqual(result.skipped.map((item) => item.field), filled.map((item) => item.field));
    assert.ok(result.skipped.every((item) => item.why));
    const values = await valuesOf(page);
    assert.deepEqual([values.certify, values.signature, values.name], [false, '', '']);
    assert.equal(await page.locator('[name=nickname]').inputValue(), '');
  });

  it('opens a visible browser with the answers, submits nothing, then lets the person submit', async () => {
    let options;
    const launch = (asked) => {
      options = asked;
      return chromium.launch(); // stays headless in tests
    };
    const plan = { ...PLAN, filled: FILLED.filter((item) => item.field !== 'remote') };
    const review = await openForReview({ launch, url, plan, resumePath });
    try {
      assert.deepEqual(options, { headless: false });
      assert.deepEqual(review.skipped, []);
      assert.deepEqual(await valuesOf(review.page), { ...EXPECTED, remote: false });
      assert.equal(review.browser.isConnected(), true);
      assert.equal(requests.includes('POST /submit'), false);
      await review.page.locator('[name=certify]').check();
      await review.page.locator('[name=signature]').fill('Ada Moss');
      await review.page.locator('[name=phone]').fill('5550100');
      await Promise.all([review.page.waitForURL('**/submit'), review.page.getByRole('button', { name: 'Submit application' }).click()]);
      assert.equal(requests.filter((line) => line === 'POST /submit').length, 1);
    } finally {
      await review.browser.close();
    }
  });

  it('refuses an address that is not a web page and closes the browser when the page does not open', async () => {
    const plan = { filled: [] };
    await assert.rejects(openForReview({ launch: () => assert.fail('must not launch'), url: 'file:///etc/hosts', plan }), { code: 'bad_url' });
    let opened;
    const launch = async () => {
      opened = await chromium.launch();
      return opened;
    };
    await assert.rejects(openForReview({ launch, url: 'http://127.0.0.1:1/', plan }), { code: 'not_opened' });
    assert.equal(opened.isConnected(), false);
  });
});
