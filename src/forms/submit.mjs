import { chromium } from 'playwright';
import { openForReview } from './fill.mjs';

const RESULT_MS = 20_000;
const LOOK_AGAIN_MS = 400;
const SUBMIT_NAMES = /^(apply( now)?|(submit|send|apply)( my| your)? application)$/i;
const DONE_WORDS = /\b(thank(s| you) for (applying|your application)|application (has been |was )?(received|submitted|sent)|we('ve| have) received your application)\b/gi;

const opened = (reason) => ({ state: 'opened', reason });

/** Why a person has to finish this form, or null when every answer went in and nothing asks for a human. */
function whyPerson({ skipped, left, humanCheck }) {
  if (humanCheck) return 'This site checks that you are human. The form is filled in and open. Finish it there.';
  const open = [...skipped, ...left][0];
  return open ? `“${open.label || 'One field'}” needs you. The rest is filled in and open. Finish it there.` : null;
}

/** The one button that submits this form. With none or several, nobody guesses. */
async function findSubmit(page) {
  const form = page.locator('form:has([data-vesper-control])');
  if (await form.count() !== 1) return null;
  const byName = form.getByRole('button', { name: SUBMIT_NAMES }).filter({ visible: true });
  return await byName.count() === 1 ? byName : null;
}

const confirmations = async (page) => (await page.locator('body').innerText()).toLowerCase().match(DONE_WORDS) ?? [];
const isRefused = (page) => page.evaluate(() => Boolean(document.querySelector('form :invalid, form [aria-invalid="true"]'))).catch(() => false);

/** Only the site's own words count as sent. A click that leads nowhere clear stays unsure. */
async function readResult(page, limitMs, before) {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    if (await isRefused(page)) return opened('The site wants something changed before it accepts this. The form is open. Finish it there.');
    const messages = await confirmations(page);
    if (messages.some((text) => !before.includes(text))) return { state: 'sent', reason: null };
    await new Promise((resolve) => { setTimeout(resolve, LOOK_AGAIN_MS); });
  }
  return { state: 'unsure', reason: 'The site did not say if it got your application. Look at the open form before you try again.' };
}

/**
 * Submit a form the person applied to. It opens in a visible browser, and the button is pressed once.
 * Anything a person must do leaves the filled form open. Returns { state: sent | opened | unsure, reason }.
 */
export async function submitForm({ url, plan, resumePath = null, launch = (options) => chromium.launch(options), resultMs = RESULT_MS }) {
  const review = await openForReview({ launch, url, plan, resumePath });
  const { browser, page } = review;
  const why = whyPerson(review);
  if (why) return opened(why);
  const button = await findSubmit(page);
  if (!button) return opened('Vesper could not identify one application button. Nothing was sent. Review the open page.');
  let result;
  try {
    const before = await confirmations(page);
    await button.click();
    result = await readResult(page, resultMs, before);
  } catch {
    result = { state: 'unsure', reason: 'The form closed before the site answered. Check your email before you try again.' };
  }
  if (result.state === 'sent') await browser.close();
  return result;
}
