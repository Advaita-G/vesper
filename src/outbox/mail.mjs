import { readFile } from 'node:fs/promises';
import path from 'node:path';
import nodemailer from 'nodemailer';

const TLS_PORT = 465; // TLS from the first byte. Other ports start plain and must upgrade.
const CONNECT_TIMEOUT_MS = 20_000;
const SOCKET_TIMEOUT_MS = 60_000;

// Nodemailer reports these only when the message was not accepted.
const REFUSED = {
  EAUTH: 'The mail server did not accept the login. Check the mail user and password.',
  ENOAUTH: 'The mail server did not accept the login. Check the mail user and password.',
  EENVELOPE: 'The mail server refused the sender or the address.',
  EMESSAGE: 'The mail server refused the message.',
  EDNS: 'The mail server was not found. Check VESPER_SMTP_HOST and the internet connection.',
  ETLS: 'A safe connection to the mail server was not possible. Check VESPER_SMTP_HOST and VESPER_SMTP_PORT.',
};

/** Holds only plain words: no address, password or text of the message, so it is safe to show and log. */
export class MailError extends Error {
  name = 'MailError';

  /** refused: true only when the message was surely not accepted. */
  constructor(message, { refused }) {
    super(message);
    this.refused = refused;
  }
}

function toMailError(error) {
  if (error?.originalCode === 'ECONNREFUSED') {
    return new MailError('The mail server did not answer. Check VESPER_SMTP_HOST and VESPER_SMTP_PORT.', { refused: true });
  }
  const reason = REFUSED[error?.code];
  if (!reason) return new MailError('The connection to the mail server was lost while sending.', { refused: false });
  const code = Number.isInteger(error.responseCode) ? ` The server said ${error.responseCode}.` : '';
  return new MailError(`${reason}${code}`, { refused: true });
}

function readPort(value) {
  const port = Number(value || TLS_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new RangeError('VESPER_SMTP_PORT must be a port number, such as 465 or 587.');
  return port;
}

function transportOptions(env) {
  const port = readPort(env.VESPER_SMTP_PORT);
  return {
    host: env.VESPER_SMTP_HOST,
    port,
    secure: port === TLS_PORT,
    requireTLS: true,
    tls: { minVersion: 'TLSv1.2' },
    auth: { user: env.VESPER_SMTP_USER, pass: env.VESPER_SMTP_PASS },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    logger: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/** Read before connecting, so a missing file can never break a message halfway. */
async function readAttachments(resumePath) {
  if (!resumePath) return [];
  try {
    return [{ filename: path.basename(resumePath), content: await readFile(resumePath) }];
  } catch {
    throw new MailError('The resume file could not be read, so nothing was sent. Upload it again.', { refused: true });
  }
}

/** The same outbox id always gives the same Message-ID, so a repeated message can be recognised. */
const fixedMessageId = (id, user) => `<vesper-${id}@${user.split('@')[1] || 'vesper.invalid'}>`;

function smtpMailer(env, createTransport) {
  const transport = createTransport(transportOptions(env));
  const user = env.VESPER_SMTP_USER;
  return {
    mode: 'smtp',
    /** Give this to Outbox.send. To attach a resume: (entry) => deliver(entry, { resumePath }). */
    async deliver({ id, to, subject, body }, { resumePath = null } = {}) {
      const attachments = await readAttachments(resumePath);
      const messageId = fixedMessageId(id, user);
      try {
        const info = await transport.sendMail({ from: user, to, subject, text: body, messageId, attachments });
        return { messageId, response: info?.response ?? null };
      } catch (error) {
        throw toMailError(error); // the original is dropped on purpose: it can hold addresses
      }
    },
  };
}

/** A link that opens Gmail with the message ready. The person presses send. */
export function composeUrl({ to, subject, body }) {
  const fields = Object.entries({ to, su: subject, body }).filter(([, value]) => value)
    .map(([name, value]) => `&${name}=${encodeURIComponent(value)}`);
  return `https://mail.google.com/mail/?view=cm&fs=1${fields.join('')}`;
}

/** Real sending when a mail account is set up, otherwise links to ready drafts. */
export function createMailer(env, { createTransport = nodemailer.createTransport } = {}) {
  const isConnected = env.VESPER_SMTP_HOST && env.VESPER_SMTP_USER && env.VESPER_SMTP_PASS;
  return isConnected ? smtpMailer(env, createTransport) : { mode: 'compose', composeUrl };
}
