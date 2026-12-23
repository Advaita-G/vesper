import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const PAUSE_MS = 1_000; // between two requests to the same host
const TIMEOUT_MS = 30_000;
const REFUSED = new Set([403, 429]);

const INTERNSHIP = /\b(?:interns?|internships?|co[-\u2010\u2011]ops?)\b/i;
// Staff jobs that run an internship program are not internships.
const RUNS_INTERNS = /\b(?:interns?|internships?|co[-\u2010\u2011]ops?) (?:programs? )?(?:manager|coordinator|recruiter|director)\b/i;

const BLOCK_TAGS = new Set(['p', 'div', 'br', 'ul', 'ol', 'tr', 'table', 'section', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'blockquote']);
const HIDDEN_TAGS = new Set(['script', 'style']);
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '\u2013', mdash: '\u2014', bull: '\u2022', middot: '\u00b7',
  hellip: '\u2026', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', euro: '\u20ac', pound: '\u00a3',
  eacute: '\u00e9', trade: '\u2122', reg: '\u00ae', copy: '\u00a9',
};

export class HttpError extends Error {
  constructor(status, url) {
    super(`${url} answered ${status}`);
    this.name = 'HttpError';
    this.status = status;
  }
}

export const loadCompanies = () => JSON.parse(readFileSync(new URL('./companies.json', import.meta.url), 'utf8'));

/** Get one public JSON document. A status other than 2xx is an HttpError. */
export async function fetchPublicJson(url, { signal } = {}) {
  const response = await fetch(url, { signal, headers: { accept: 'application/json', 'user-agent': 'vesper-job-reader' } });
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(response.status, url);
  }
  return response.json();
}

/** True when a job title means an internship or a co-op. */
export const isInternshipTitle = (title) => typeof title === 'string' && INTERNSHIP.test(title) && !RUNS_INTERNS.test(title);

function decodeEntity(whole, name) {
  if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
  const isHex = name[1].toLowerCase() === 'x';
  const code = isHex ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
}

const decodeEntities = (text) => text.replace(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z]{2,8});/gi, decodeEntity);

/** Collapse spaces inside lines and drop empty lines. */
const tidy = (text) => text.split('\n').map((line) => line.split(/\s/).filter(Boolean).join(' ')).filter(Boolean).join('\n');

const tagName = (tag) => /^\/?([a-z][a-z\d]{0,20})/i.exec(tag)?.[1].toLowerCase() ?? '';

function spacing(name, isClosing) {
  if (name === 'li') return isClosing ? '\n' : '\n- ';
  if (name === 'td' || name === 'th') return ' ';
  return BLOCK_TAGS.has(name) ? '\n' : '';
}

/** Read the tag that starts at `open`: the text it leaves behind and where to continue. Null when it never ends. */
function readTag(html, lower, open) {
  if (html.startsWith('<!--', open)) {
    const end = html.indexOf('-->', open + 4);
    return end < 0 ? null : { text: '', next: end + 3 };
  }
  const end = html.indexOf('>', open);
  if (end < 0) return null;
  const name = tagName(html.slice(open + 1, open + 24));
  const isClosing = html[open + 1] === '/';
  if (!HIDDEN_TAGS.has(name) || isClosing) return { text: spacing(name, isClosing), next: end + 1 };
  const close = lower.indexOf(`</${name}`, end);
  return close < 0 ? null : { text: '', next: close };
}

/** Remove tags in one forward pass, so hostile input cannot make it slow. */
function stripTags(html) {
  const lower = html.toLowerCase();
  const parts = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open < 0) break;
    parts.push(html.slice(at, open));
    const isTag = /[a-z/!]/i.test(html[open + 1] ?? '');
    const tag = isTag ? readTag(html, lower, open) : { text: '<', next: open + 1 };
    if (!tag) return parts.join(''); // the rest is an unfinished tag
    parts.push(tag.text);
    at = tag.next;
  }
  parts.push(html.slice(at));
  return parts.join('');
}

/** Turn HTML into clean plain text, one line per block. */
export const htmlToText = (html) => tidy(decodeEntities(stripTags(String(html ?? ''))));

const text = (value) => (typeof value === 'string' ? value.trim() : '');

const joinPlaces = (places) => [...new Set(places.map(text).filter(Boolean))].join('; ');

function lastPathPart(url) {
  const parts = URL.canParse(url) ? new URL(url).pathname.split('/').filter(Boolean) : [];
  return parts.at(-1) ?? '';
}

function leverDescription(posting) {
  // Lever keeps the requirements in separate lists, outside the plain description.
  const lists = Array.isArray(posting.lists) ? posting.lists : [];
  const sections = lists.map((list) => `${text(list?.text)}\n${htmlToText(list?.content)}`);
  return tidy([text(posting.descriptionPlain), ...sections, text(posting.additionalPlain)].join('\n'));
}

const BOARDS = {
  ashby: {
    url: (slug) => `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
    listings: (body) => body?.jobs,
    isOpen: (raw) => raw.isListed !== false,
    title: (raw) => raw.title,
    read: (raw) => ({
      id: raw.id ?? lastPathPart(raw.jobUrl),
      location: joinPlaces([raw.location, ...(raw.secondaryLocations ?? []).map((place) => place?.location)]),
      remote: raw.isRemote === true,
      url: raw.jobUrl,
      applyUrl: raw.applyUrl,
      description: tidy(text(raw.descriptionPlain)),
    }),
  },
  greenhouse: {
    url: (slug) => `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`,
    listings: (body) => body?.jobs,
    isOpen: () => true,
    title: (raw) => raw.title,
    read: (raw) => ({
      id: raw.id,
      location: text(raw.location?.name),
      remote: false,
      url: raw.absolute_url,
      applyUrl: raw.absolute_url,
      description: htmlToText(decodeEntities(text(raw.content))),
    }),
  },
  lever: {
    url: (slug) => `https://api.lever.co/v0/postings/${slug}?mode=json`,
    listings: (body) => body,
    isOpen: () => true,
    title: (raw) => raw.text,
    read: (raw) => ({
      id: raw.id,
      location: joinPlaces([raw.categories?.location, ...(raw.categories?.allLocations ?? [])]),
      remote: raw.workplaceType === 'remote',
      url: raw.hostedUrl,
      applyUrl: raw.applyUrl,
      description: leverDescription(raw),
    }),
  },
};

const isWebUrl = (value) => typeof value === 'string' && URL.canParse(value) && new URL(value).protocol === 'https:';

/** Turn one raw listing into the Job shape. Throws when the listing has no usable id or link. */
function toJob(raw, { company, board, seenAt }) {
  const fields = BOARDS[board].read(raw);
  if (!fields.id || !isWebUrl(fields.url)) throw new Error(`the listing "${BOARDS[board].title(raw)}" has no usable id or link`);
  // A custom Greenhouse listing may have only a newsletter form. Keep the listing as the job link.
  if (board === 'greenhouse' && new URL(fields.url).searchParams.get('gh_jid') === String(fields.id)) {
    const params = new URLSearchParams({ for: company.slug, token: fields.id });
    fields.applyUrl = `https://job-boards.greenhouse.io/embed/job_app?${params}`;
  }
  return {
    id: `${board}:${company.slug}:${fields.id}`,
    company: company.name,
    slug: company.slug,
    board,
    title: text(BOARDS[board].title(raw)),
    location: fields.location,
    remote: fields.remote || /\bremote\b/i.test(fields.location),
    url: fields.url,
    applyUrl: isWebUrl(fields.applyUrl) ? fields.applyUrl : fields.url,
    description: fields.description,
    seenAt,
  };
}

/** Wrap fetchJson with a pause per host, a timeout per request and one retry for a server error. */
function politeReader({ fetchJson, wait, now }) {
  const lastRequest = new Map();

  const request = async (url) => {
    const { host } = new URL(url);
    if (lastRequest.has(host)) {
      const elapsed = now().getTime() - lastRequest.get(host);
      const pause = Math.min(PAUSE_MS, PAUSE_MS - elapsed);
      if (pause > 0) await wait(pause);
    }
    try {
      return await fetchJson(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } finally {
      lastRequest.set(host, now().getTime());
    }
  };

  return async (url) => {
    try {
      return await request(url);
    } catch (error) {
      if (!(error?.status >= 500)) throw error;
      return request(url);
    }
  };
}

const describeError = (error) => (error?.name === 'TimeoutError' ? `no answer within ${TIMEOUT_MS / 1000} seconds` : String(error?.message ?? error));

/** One pass over the boards: collects jobs, counts and problems. */
class Scouting {
  jobs = new Map();
  problems = [];
  blocked = new Map();
  listings = 0;
  reached = new Set();

  constructor({ read, now, onProgress }) {
    this.read = read;
    this.now = now;
    this.onProgress = onProgress;
  }

  problem(company, board, kind, message, status = null) {
    const entry = { company: company?.name ?? null, slug: company?.slug ?? null, board, kind, status, message };
    this.problems.push(entry);
    return entry;
  }

  async company(company) {
    if (!text(company?.slug) || !text(company?.name) || !Array.isArray(company.boards)) {
      this.problem(company, null, 'bad_company', 'the company entry needs a slug, a name and a list of boards');
      return;
    }
    for (const board of company.boards) await this.board(company, board);
  }

  async board(company, board) {
    if (!Object.hasOwn(BOARDS, board)) {
      this.problem(company, board, 'bad_company', `"${board}" is not a job board Vesper can read`);
      return;
    }
    if (this.blocked.has(board)) {
      this.blocked.get(board).skipped.push(company.slug);
      return;
    }
    try {
      const body = await this.read(BOARDS[board].url(encodeURIComponent(company.slug)));
      this.keep(company, board, body);
    } catch (error) {
      this.failed(company, board, error);
    }
  }

  keep(company, board, body) {
    const listings = BOARDS[board].listings(body);
    if (!Array.isArray(listings)) throw new Error('the board answered with something that is not a job list');
    this.reached.add(company);
    const open = listings.filter((raw) => raw && BOARDS[board].isOpen(raw));
    this.listings += open.length;
    const internships = open.filter((raw) => isInternshipTitle(BOARDS[board].title(raw)));
    for (const raw of internships) this.keepOne(company, board, raw);
    this.onProgress({ company: company.name, board, outcome: 'read', listings: open.length, internships: internships.length });
  }

  keepOne(company, board, raw) {
    try {
      const job = toJob(raw, { company, board, seenAt: this.now().toISOString() });
      this.jobs.set(job.id, job);
    } catch (error) {
      this.problem(company, board, 'bad_listing', describeError(error));
    }
  }

  failed(company, board, error) {
    const status = error?.status ?? null;
    if (status === 404) {
      this.onProgress({ company: company.name, board, outcome: 'no_board' });
      return;
    }
    const isRefusal = REFUSED.has(status);
    const problem = this.problem(company, board, isRefusal ? 'blocked' : 'failed', describeError(error), status);
    if (isRefusal) {
      problem.message = `${board} refused with ${status}, so Vesper stopped using it for the night`;
      problem.skipped = [];
      this.blocked.set(board, problem);
    }
    this.onProgress({ company: company.name, board, outcome: problem.kind, message: problem.message });
  }
}

/**
 * Read public job boards and keep open internships. A company that fails is
 * recorded in problems and the rest go on. A blocked problem lists the companies
 * skipped because of it. fetchJson(url, {signal}) throws an error with a status.
 */
export async function scoutJobs({
  companies = loadCompanies(), fetchJson = fetchPublicJson, wait = sleep, now = () => new Date(), onProgress = () => {},
} = {}) {
  const scouting = new Scouting({ read: politeReader({ fetchJson, wait, now }), now, onProgress });
  for (const company of companies) await scouting.company(company);
  const jobs = [...scouting.jobs.values()];
  return {
    jobs,
    stats: { companies: companies.length, reached: scouting.reached.size, listings: scouting.listings, internships: jobs.length },
    problems: scouting.problems,
  };
}
