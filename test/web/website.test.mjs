import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { readResumePdf } from '../../src/profile/resume.mjs';
import { ANSWERS, RESUME, finalist, readyProfile, saveRun, start, temp, turnedDown } from './helpers.mjs';

test('the shipped site goes from a PDF to a sent application', async (t) => {
  const home = temp();
  const sent = [];
  const site = await start({
    home, publicDir: undefined, readResumePdf, undoMs: 1500, isTestInbox: true,
    mailer: { mode: 'smtp', deliver: async (mail) => { sent.push(mail); return { messageId: 'test' }; } },
    submitForm: async (form) => { sent.push(form); return { state: 'sent', reason: null }; },
  });
  t.after(async () => { await site.close(); rmSync(home, { recursive: true, force: true }); });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  const clickLink = (name) => page.getByRole('link', { name, exact: true }).click();
  const screen = (name) => page.waitForSelector(`body[data-screen="${name}"] #main h1`);
  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  await page.setContent(`<p>${RESUME} This project tracks the tides over time on the coast of California.</p>`);
  const buffer = await page.pdf();

  // A new visitor sees the sample morning behind one button.
  await page.goto(site.url);
  await page.getByRole('heading', { name: 'Apply in your sleep.' }).waitFor();
  await page.locator('#hero').getByRole('button', { name: 'Upload résumé' }).waitFor();
  await fits();

  await page.setInputFiles('#resume', { name: 'sample.pdf', mimeType: 'application/pdf', buffer });
  await screen('facts');
  assert.ok(await page.locator('.sheet canvas + mark').count(), 'facts point back to the real page');
  await click('Yes, use these');

  // One question at a time, until the plan.
  await screen('question');
  const { core } = (await site.call('GET', '/api/questions')).json;
  for (let i = 0; i < 40 && await page.locator('body[data-screen="question"]').count(); i++) {
    const title = await page.locator('.question h1').innerText();
    const question = core.find((one) => one.text === title);
    const value = String(ANSWERS[question?.id] ?? 'I wrote the simulation.');
    await fits();
    if (await page.locator('#answer').count()) {
      await page.locator('#answer').fill(value);
      await click('Continue');
    } else {
      const wanted = page.locator('.choice').filter({ hasText: value === 'false' ? 'No' : value });
      await (await wanted.count() ? wanted.first() : page.locator('.choice').first()).click();
      if (question?.kind === 'multi') await click('Continue');
    }
    await page.waitForFunction((old) => document.querySelector('.question h1')?.innerText !== old, title);
  }
  await screen('plan');
  assert.doesNotMatch(await page.locator('.search').innerText(), /false|null|undefined/);
  await click('Short practice');
  await page.locator('.now').waitFor();
  const { runs } = (await site.call('GET', '/api/runs')).json;
  assert.equal(runs[0].practice, true);

  // The night ends and the morning opens by itself. An older night is one press away.
  saveRun(home, 'older', [finalist('Northwind'), turnedDown('Example')], { startedAt: '2026-12-19T03:00:00Z', endedAt: '2026-12-19T10:00:00Z' });
  saveRun(home, runs[0].id, [finalist('Acme')]);
  const job = (name) => page.locator('.job').filter({ hasText: name });
  const read = (name) => job(name).getByRole('button', { name: 'Read the letter' }).click();
  await job('Acme').waitFor();
  await page.locator('.night-pick').click();
  await page.locator('#nights a[href="#/morning/older"]').click();
  await read('Northwind');
  await fits();

  // An edit is kept, a skip can be put back, and Apply sends once.
  await click('Edit');
  await page.locator('#f-subject').fill('A tide simulation');
  await click('Done');
  await page.locator('.letter h3', { hasText: 'A tide simulation' }).waitFor();
  await click('Skip');
  await page.locator('#undo').getByRole('button', { name: 'Undo' }).click();
  await read('Northwind');
  await page.locator('.decide').getByRole('button', { name: /^Apply/ }).click();
  await job('Northwind').getByText(/^Leaving in/).waitFor();
  assert.equal(sent.length, 0, 'nothing leaves while Undo is open');
  await job('Northwind').getByRole('button', { name: 'Undo' }).click();
  await page.waitForTimeout(1800);
  assert.equal(sent.length, 0, 'Undo stops it');
  await job('Northwind').getByRole('button', { name: /^Apply/ }).click();
  await page.getByText('Sent to the test inbox.').waitFor();
  assert.equal(sent.length, 1);
  assert.equal((await site.call('GET', '/api/runs/older/report')).json.finalists[0].status, 'sent');

  // A question from the night is answered, then read once more before Apply.
  const question = { id: 'q_job_office', text: 'Which office?', kind: 'choice', options: ['London', 'Remote'], required: true };
  saveRun(home, 'blocked', [finalist('Vista', { status: 'needs_answer', check: { problems: [], questions: [question] } })]);
  await page.goto(`${site.url}#/morning/blocked`);
  await clickLink('Answer');
  await click('Remote');
  await click('Looks right');
  await job('Vista').getByRole('button', { name: /^Apply/ }).waitFor();
  const result = (await site.call('GET', '/api/runs/blocked/report')).json;
  assert.equal(result.finalists[0].status, 'ready');
  assert.equal(result.finalists[0].approval, null);
  assert.equal(sent.length, 1);

  assert.deepEqual(errors, []);
  assert.equal((await page.request.get(`${site.url}report.workflow.md`)).status(), 404);
});

test('an edit survives a lost connection, and two applications each keep their Undo', async (t) => {
  const home = temp();
  readyProfile(home);
  const sent = [];
  const site = await start({ home, publicDir: undefined, undoMs: 3000, isTestInbox: true, submitForm: async ({ item }) => { sent.push(item.job.company); return { state: 'sent', reason: null }; } });
  t.after(async () => { await site.close(); rmSync(home, { recursive: true, force: true }); });
  saveRun(home, 'night', [finalist('Acme'), finalist('Bolt'), finalist('Cove')]);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1322, height: 815 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const line = (text) => page.locator('.note').filter({ hasText: text });
  await page.goto(`${site.url}#/morning/night`);
  await page.locator('.job').filter({ hasText: 'Acme' }).getByRole('button', { name: 'Read the letter' }).click();

  let isDown = true;
  await page.route('**/draft', (route) => (isDown ? route.abort() : route.continue()));
  await button('Edit').click();
  await page.locator('#f-subject').fill('A tide simulation');
  await page.locator('#saved', { hasText: 'Not saved yet' }).waitFor();
  await page.locator('.row').filter({ hasText: 'Bolt' }).click();
  await line('Your edit is not saved yet').waitFor();
  assert.equal(await page.locator('#f-subject').inputValue(), 'A tide simulation');
  isDown = false;
  await button('Done').click();
  await page.locator('.letter h3', { hasText: 'A tide simulation' }).waitFor();
  await page.reload();
  await page.locator('.letter h3', { hasText: 'A tide simulation' }).waitFor();

  const applyNow = async () => { await page.locator('.decide').getByRole('button', { name: /^Apply/ }).focus(); await page.keyboard.press('Enter'); };
  await applyNow();
  await line('Applying to Acme').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H2', 'focus lands on the next application');
  await page.waitForTimeout(1500);
  await applyNow();
  await line('Applying to Bolt').waitFor();
  assert.equal(await line('Applying to Acme').count(), 1, 'the first Undo is still there');
  await line('Acme got nothing').waitFor();
  await line('Applying to Bolt').getByRole('button', { name: 'Undo' }).click();
  await page.waitForTimeout(3200);
  assert.deepEqual(sent, ['Acme']);
  assert.deepEqual(errors, []);
});
