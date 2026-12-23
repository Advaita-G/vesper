/**
 * What happens after the person presses Apply: a short wait that can be undone, then one real delivery.
 * The state is on disk before anything leaves, so a crash never sends the same application twice.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { submitForm } from '../forms/submit.mjs';
import { createMailer } from '../outbox/mail.mjs';
import { Outbox, OutboxError } from '../outbox/outbox.mjs';
import { isEmail } from '../profile/questions.mjs';

export const UNDO_MS = 10_000;

const CLOSED = 'Vesper was closed before this left. Nothing was sent.';
const CLOSED_LATE = 'Vesper was closed while this was leaving. Check your email or the company’s site before you try again.';
const NO_WAY = 'This job lists no email address and no form. Open the job post to apply.';
const FAILED = 'This could not be sent. Nothing left your computer.';

export const deliveryDefaults = (home, env = process.env) => ({
  undoMs: UNDO_MS,
  mailer: createMailer(env),
  outbox: new Outbox({ dir: path.join(home, 'outbox') }),
  submitForm,
  isTestInbox: false,
  deliveries: new Map(),
});

const keyOf = ({ id, caseId }) => `${id}/${caseId}`;

/** A saved wait or send only counts while this process is really doing it. */
export function deliveryView(ctx, runId, { id: caseId, delivery }) {
  if (!delivery) return null;
  const isAlive = ctx.deliveries.has(keyOf({ id: runId, caseId }));
  if (delivery.state === 'waiting' && !isAlive) return { ...delivery, state: 'stopped', reason: CLOSED };
  if (delivery.state === 'sending' && !isAlive) return { ...delivery, state: 'unsure', reason: CLOSED_LATE };
  return delivery;
}

const mailTo = (item) => (isEmail(item.draft.email.to ?? '') ? item.draft.email.to : null);

async function byEmail(ctx, item, resumePath) {
  const { to, subject, body } = item.draft.email;
  if (ctx.mailer.mode === 'compose') {
    return { state: 'opened', link: ctx.mailer.composeUrl({ to, subject, body }), reason: 'Your email account is not connected. The email is ready. Open it and press send.' };
  }
  const entry = ctx.outbox.approve(item.id, { to, subject, body });
  const saved = await ctx.outbox.send(entry.id, (message) => ctx.mailer.deliver(message, { resumePath }));
  return { state: saved.status, reason: saved.reason, messageId: saved.id };
}

function byForm(ctx, item, resumePath) {
  const url = item.job.applyUrl || item.job.url;
  const { filled = [], left = [], skipped = [], questions = [] } = item.form ?? {};
  if (filled.length === 0) {
    return { state: 'opened', link: url, reason: 'Vesper could not fill this form. Open it and use the answers from here.' };
  }
  return ctx.submitForm({ url, plan: { filled, left: [...left, ...skipped, ...questions.map(({ text }) => ({ label: text }))], questions }, resumePath, item });
}

async function deliver(ctx, item) {
  const file = path.join(ctx.home, 'resume.pdf');
  const resumePath = existsSync(file) ? file : null;
  if (mailTo(item)) return byEmail(ctx, item, resumePath);
  if (/^https?:/i.test(item.job?.applyUrl || item.job?.url || '')) return byForm(ctx, item, resumePath);
  return { state: 'failed', reason: NO_WAY };
}

const reasonOf = (error) => (error instanceof OutboxError || error?.name === 'FormError' ? error.message : FAILED);

/** save(change) runs change(item) under the run lock and returns the saved item. */
async function run(ctx, key, save) {
  try {
    const item = save(() => ({ delivery: { state: 'sending', at: ctx.now().toISOString() } }));
    let result;
    try {
      result = await deliver(ctx, item);
    } catch (error) {
      ctx.log(error);
      result = { state: 'failed', reason: reasonOf(error) };
    }
    save(() => ({ status: result.state === 'sent' ? 'sent' : 'approved', delivery: { ...result, at: ctx.now().toISOString() } }));
  } catch (error) {
    ctx.log(error); // the saved state says waiting or sending, and the person is told what that means
  } finally {
    ctx.deliveries.delete(key);
  }
}

export function schedule(ctx, params, save) {
  const key = keyOf(params);
  const timer = setTimeout(() => {
    ctx.deliveries.set(key, null);
    run(ctx, key, save).catch((error) => ctx.log(error));
  }, ctx.undoMs);
  ctx.deliveries.set(key, timer);
}

/** True when nothing has left yet, so the decision can still be taken back. */
export function cancel(ctx, params) {
  const key = keyOf(params);
  if (!ctx.deliveries.has(key)) return true;
  const timer = ctx.deliveries.get(key);
  if (!timer) return false;
  clearTimeout(timer);
  ctx.deliveries.delete(key);
  return true;
}
