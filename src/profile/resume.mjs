import { readFile } from 'node:fs/promises';
import { extractText, getDocumentProxy } from 'unpdf';
import { digest } from '../night/journal.mjs';

export const MAX_RESUME_BYTES = 10 * 1024 * 1024;
export const MAX_RESUME_PAGES = 10;
const MIN_TEXT_CHARACTERS = 100; // less than this on a whole resume means the pages are pictures
const HEADER_SEARCH_BYTES = 1024; // PDF readers accept a few stray bytes before the header

// Eligibility and preferences are missing on purpose: they only come from the person's own answers.
const RESUME_KINDS = new Set(['project', 'skill', 'education', 'contact', 'link', 'story']);

export class ResumeError extends Error {
  name = 'ResumeError';

  /** code: not_pdf | too_large | too_many_pages | locked | unreadable | no_text | bad_reply */
  constructor(code, message, options) {
    super(message, options);
    this.code = code;
  }
}

/** Turn every run of whitespace into one space, so line breaks in a PDF do not matter. */
export const collapse = (text) => text.split(/\s+/).filter(Boolean).join(' ');

/** Collapsed text, or an empty string for anything that is not text. */
export const cleanText = (value) => (typeof value === 'string' ? collapse(value) : '');

/** Read one file from prompts/. */
export const loadPrompt = (name) => readFile(new URL(`../../prompts/${name}.md`, import.meta.url), 'utf8');

function checkBytes(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('readResumePdf needs the bytes of the file');
  if (bytes.byteLength > MAX_RESUME_BYTES) {
    throw new ResumeError('too_large', 'This file is over 10 MB. Export a smaller PDF and upload it again.');
  }
  const start = Buffer.from(bytes.subarray(0, HEADER_SEARCH_BYTES)).toString('latin1');
  if (!start.includes('%PDF-')) {
    throw new ResumeError('not_pdf', 'This file is not a PDF. Export your resume as a PDF and upload it again.');
  }
}

function readingError(cause) {
  if (cause?.name === 'PasswordException') {
    return new ResumeError('locked', 'This PDF has a password. Save a copy without one and upload it again.', { cause });
  }
  return new ResumeError('unreadable', 'This PDF is damaged and could not be read. Export it again and upload the new file.', { cause });
}

async function readPages(pdf) {
  const pages = pdf.numPages;
  if (pages > MAX_RESUME_PAGES) {
    throw new ResumeError('too_many_pages', `This PDF has ${pages} pages. Upload a resume of ${MAX_RESUME_PAGES} pages or fewer.`);
  }
  const { text } = await extractText(pdf, { mergePages: true });
  return { text: text.trim(), pages };
}

async function parsePdf(bytes) {
  let pdf = null;
  try {
    pdf = await getDocumentProxy(Uint8Array.from(bytes), { verbosity: 0 }); // the parser takes over its input, so it gets a copy
    return await readPages(pdf);
  } catch (error) {
    throw error instanceof ResumeError ? error : readingError(error);
  } finally {
    await pdf?.loadingTask.destroy();
  }
}

/** Read a resume. Returns { text, pages }, or throws a ResumeError that says what to do. */
export async function readResumePdf(bytes) {
  checkBytes(bytes);
  const resume = await parsePdf(bytes);
  if (resume.text.replace(/\s/g, '').length < MIN_TEXT_CHARACTERS) {
    throw new ResumeError('no_text', 'This PDF has almost no text. It looks like a scan. Export your resume as text from the program you wrote it in, then upload that PDF.');
  }
  return resume;
}

/** Why a fact cannot be kept, or null when it can. */
function problemWith({ kind, text, quote }, resumeText) {
  if (!RESUME_KINDS.has(kind)) return 'this kind of fact is not taken from a resume';
  if (!text) return 'the fact has no text';
  if (!quote) return 'the fact has no quote';
  if (!resumeText.includes(quote)) return 'the quote is not in the resume';
  return null;
}

const toFact = ({ kind, text, quote }) => ({
  id: `f_${digest({ kind, text })}`,
  kind,
  text,
  source: { type: 'resume', quote },
  status: 'proposed',
});

/**
 * Ask the model for facts and keep those whose quote is really in the resume.
 * Returns { facts, dropped }. Each dropped entry says why.
 */
export async function extractFacts({ text, ask }) {
  const reply = await ask(await loadPrompt('extract-resume'), { resume: text });
  if (!Array.isArray(reply?.facts)) {
    throw new ResumeError('bad_reply', 'The AI did not return a list of facts from the resume. Try again.');
  }
  const resumeText = collapse(text);
  const facts = new Map();
  const dropped = [];
  for (const item of reply.facts) {
    const found = { kind: cleanText(item?.kind), text: cleanText(item?.text), quote: cleanText(item?.quote) };
    const fact = toFact(found);
    const why = problemWith(found, resumeText) ?? (facts.has(fact.id) ? 'the fact is listed twice' : null);
    if (why) dropped.push({ ...found, why });
    else facts.set(fact.id, fact);
  }
  return { facts: [...facts.values()], dropped };
}
