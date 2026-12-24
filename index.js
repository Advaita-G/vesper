import { createSea } from './sea.js';

const $ = (selector, root = document) => root.querySelector(selector);
const win = $('#main');
const hero = $('#hero');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const phone = matchMedia('(max-width: 759px)');
const sea = createSea($('#sea'), still);
sea.follow(win);

/** Build elements without innerHTML, so text from a job post can never become code. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat(3).filter((child) => child !== null && child !== undefined && child !== false && child !== ''));
  return node;
}

const button = (label, onclick, className = 'quiet', extra = {}) => el('button', { type: 'button', className, onclick, ...extra }, label);
const link = (label, href, className = 'quiet') => el('a', { href, className }, label);
const away = (label, href) => (href ? el('a', { href, target: '_blank', rel: 'noreferrer', className: 'text-link' }, label) : null);
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** The text without the dots and spaces at its end. */
function withoutEnd(text) {
  let end = text.length;
  while (end > 0 && /[.\s]/.test(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

const setup = 'https://github.com/Advaita-G/vesper#try-the-sample';
const quoteOf = (fact) => (fact.source?.type === 'resume' ? fact.source.quote : null);
const timeOf = (date) => new Date(date).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const dayOf = (date) => new Date(date).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

// ---------- The window ----------

// Width and height of the window on each screen. A missing height fits what is inside.
const SIZES = {
  start: { width: 1060, top: () => hero.getBoundingClientRect().bottom + (phone.matches ? 28 : 44), full: true },
  facts: { width: 1240, full: true },
  profile: { width: 640, full: true },
  question: { width: 720 },
  plan: { width: 680 },
  night: { width: 1180, full: true },
  message: { width: 520 },
  morning: { width: 1320, full: true },
};
const HOURS = { start: 0, message: 0, facts: 0.02, profile: 0.02, question: 0.04, plan: 0, night: 0, morning: 1 };

let screen = null;
function place(isInstant = false) {
  if (!screen) return;
  const { width, top, full } = SIZES[screen];
  const head = phone.matches ? 56 : 64;
  const side = phone.matches ? 8 : Math.max(28, Math.min(72, innerWidth * 0.055));
  const foot = phone.matches ? 8 : 40;
  const wide = Math.min(width, innerWidth - side * 2);
  const room = innerHeight - head - foot;
  win.style.setProperty('--inside', `${wide}px`);
  const inner = win.lastElementChild;
  const tall = top ? innerHeight - head : full ? Math.min(room, 1000) : Math.min(room, inner?.offsetHeight ?? 300);
  const y = top ? top() : head + Math.max(0, (room - tall) * (full ? 0.3 : 0.42));
  win.classList.toggle('instant', isInstant);
  Object.assign(win.style, { width: `${wide}px`, height: `${tall}px`, top: `${Math.round(y)}px` });
}
addEventListener('resize', () => place(true));
new MutationObserver(() => { if (screen && !SIZES[screen].full) place(); }).observe(win, { childList: true, subtree: true, characterData: true });

/** The hour on the water, and header text that stays readable on it. */
function light(day) {
  sea.set({ day, rough: 1 });
  document.body.classList.toggle('bright', day > 0.6);
}

/** The first page goes from night to morning once. That is the product in a few seconds. */
let dawnTimer = null;
let isMorning = false;
function dawn() {
  if (isMorning || still.matches) { light(1); return; }
  light(0);
  const from = performance.now() + 1500;
  dawnTimer = setInterval(() => {
    const share = Math.max(0, Math.min(1, (performance.now() - from) / 6000));
    light(share ** 4 / (share ** 4 + (1 - share) ** 4)); // quick through the middle, where no text color reads well
    if (share === 1) { isMorning = true; clearInterval(dawnTimer); }
  }, 50);
}

function show(name, ...children) {
  const isFirst = screen === null;
  if (name !== 'start') hero.replaceChildren();
  screen = name;
  document.body.dataset.screen = name;
  win.replaceChildren(el('div', { className: `inside ${name}` }, children));
  place(isFirst);
  sea.follow(name === 'night' ? null : win); // at night the jobs float on the open water
  sea.set({ hush: name === 'night' ? 1 : 0 });
  clearInterval(dawnTimer);
  if (name === 'start') dawn(); else light(HOURS[name]);
  const active = { plan: 'tonight', night: 'tonight', morning: 'morning', facts: 'profile', profile: 'profile' }[name];
  for (const item of document.querySelectorAll('#top nav a')) {
    if (item.hash === `#/${active}`) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
  }
}

const message = (title, text, ...actions) => show('message', el('h1', {}, title), text && el('p', {}, text), el('div', { className: 'actions' }, actions));

// ---------- Finding the way ----------

let visit = 0;
const notOpened = (error) => message('This did not open', error.message, button('Try again', openPage, 'main'));
const openPage = () => { route().catch(notOpened); };
async function route() {
  const mine = ++visit;
  const reply = await fetch('sample.json');
  if (!reply.ok) throw new Error('The sample morning could not load. Check your connection and try again.');
  const data = { ...await reply.json(), isSample: true };
  if (mine !== visit) return;
  const [, page, company] = location.hash.split('/');
  if (page === 'morning') {
    const chosen = data.report.finalists.find(item => slug(item.job.company) === company);
    show('morning', desk.view(data, chosen?.id));
    desk.settle();
    desk.land();
    return;
  }
  hero.replaceChildren(
    el('div', {}, el('h1', {}, 'Apply in your sleep.'), el('p', {}, 'Vesper finds internships and drafts the applications overnight. In the morning, you press Apply.')),
    el('div', { className: 'actions' },
      link('Explore sample', '#/morning', 'main')));
  const inner = desk.view(data);
  $('.deep', inner).inert = true;
  show('start', inner, el('a', { className: 'cover', href: '#/morning', 'aria-label': data.isSample ? 'Look around a sample morning' : 'Open this morning' }));
}

addEventListener('hashchange', openPage);
$('.skip').addEventListener('click', event => {
  event.preventDefault();
  win.focus({ preventScroll: true });
});
$('nav a[href="#/morning"]').addEventListener('click', () => {
  if (location.hash === '#/morning') openPage();
});

// ---------- Morning ----------

const slug = (name) => String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function logo(company, size = 32) {
  const box = el('span', { className: 'logo', 'aria-hidden': 'true' });
  box.style.setProperty('--logo', `${size}px`);
  const picture = el('img', { src: `logos/${slug(company)}.png`, alt: '', width: size, height: size, onerror: () => { box.classList.add('letter'); box.replaceChildren((company ?? '?')[0].toUpperCase()); } });
  box.append(picture);
  return box;
}

const icon = (path) => { const box = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); box.setAttribute('viewBox', '0 0 16 16'); box.setAttribute('aria-hidden', 'true'); box.classList.add('icon'); const line = document.createElementNS('http://www.w3.org/2000/svg', 'path'); line.setAttribute('d', path); box.append(line); return box; };
const CHECK = 'M3 8.5l3.2 3.2L13 4.8', DOWN = 'M4 6.2l4 4 4-4', LEFT = 'M10 3.5L5.5 8l4.5 4.5';

const stateOf = (item) => item.delivery?.state ?? null;
function groupOf(item) {
  const state = stateOf(item);
  if (item.status === 'sent' || ['waiting', 'sending'].includes(state)) return 'applied';
  if (item.status === 'rejected_by_person' || item.status === 'turned_down') return 'no';
  if (item.status === 'ready' || (item.status === 'approved' && [null, 'stopped'].includes(state))) return 'ready';
  return 'needs';
}
const GROUPS = [['ready', 'Ready'], ['needs', 'Needs you'], ['applied', 'Applied'], ['no', 'Turned down']];

/** The morning window. It opens on the shore: good jobs stand above the waterline and the rest lie under it.
    One job opens as a letter, with the list beside it. */
const desk = (() => {
  let data, openId, claimAt, showsCode, showsNo, shore, list, detail, root, sunkId;
  const items = () => {
    const { finalists, failures, turnedDown } = data.report;
    const known = new Set(finalists.map((item) => item.id));
    return [...finalists, ...failures.filter((item) => !known.has(item.id)).map((item) => ({ ...item, status: 'failed', job: { company: item.company, title: item.title, url: item.url } })),
      ...turnedDown.map((item) => ({ ...item, status: 'turned_down' }))];
  };
  const inGroup = (name) => items().filter((item) => groupOf(item) === name);
  /** All turned-down jobs of one company share one row. */
  const siblings = (item) => (item.status === 'turned_down' ? data.report.turnedDown.filter((one) => one.job.company === item.job.company).map((one) => ({ ...one, status: 'turned_down' })) : [item]);
  const askedOf = (item) => (item.questions ?? []).filter(({ id }) => data.report.questions.some((question) => question.id === id));
  const open = () => items().find((item) => item.id === openId) ?? null;
  const firstOpen = () => (inGroup('ready')[0] ?? inGroup('needs')[0])?.id ?? null;

  function view(next, caseId) {
    data = next;
    openId = caseId || null;
    sunkId = null;
    claimAt = null; showsCode = false;
    showsNo = Boolean(caseId && groupOf(open() ?? {}) === 'no');
    shore = el('section', { className: 'shore fresh', 'aria-label': 'This morning' });
    list = el('aside', { className: 'side list' });
    detail = el('section', { className: 'detail', 'aria-label': 'Open application' });
    root = el('div', { className: 'desk', 'data-view': open() ? 'detail' : 'shore' }, shore, list, detail);
    draw();
    setTimeout(() => shore.classList.remove('fresh'), 1400);
    return root;
  }

  function draw() {
    const [a, b] = [$('.rows', list)?.scrollTop ?? 0, $('.reading-area', detail)?.scrollTop ?? 0];
    const active = document.activeElement;
    const focused = active?.dataset?.row;
    const pressed = root.contains(active) && (active.dataset.keep ?? active.textContent);
    if (open()) {
      shore.replaceChildren();
      drawList();
      drawDetail();
    } else {
      list.replaceChildren();
      detail.replaceChildren();
      drawShore();
    }
    if ($('.rows', list)) $('.rows', list).scrollTop = a;
    const area = $('.reading-area', detail);
    if (area) area.scrollTop = b;
    if (focused) [...list.querySelectorAll('[data-row]')].find((row) => row.dataset.row === focused)?.focus({ preventScroll: true });
    if (pressed) [...root.querySelectorAll('button, a')].find((one) => (one.dataset.keep ?? one.textContent) === pressed)?.focus({ preventScroll: true });
  }

  /** After a decision, the next application is where the person is. */
  const land = () => (open() ? $('h2', detail) : $('h1', shore))?.focus({ preventScroll: true });

  const reveal = () => $('.row[aria-current]', list)?.scrollIntoView({ block: 'nearest' });

  /** The water calms as fewer decisions wait. */
  function settle() {
    const waiting = inGroup('ready').length + inGroup('needs').length;
    const all = Math.max(1, data.report.finalists.length);
    sea.set({ day: 1, rough: Math.min(1, waiting / all) });
  }

  async function choose(id) {
    const before = open() ?? items().find((item) => item.id === id);
    if (screen === 'start') {
      location.hash = '#/morning/' + slug(before.job.company);
      return;
    }
    history.replaceState(null, '', '#/morning');
    const isTurning = Boolean(openId) !== Boolean(id);
    const from = isTurning && logoOf(before)?.getBoundingClientRect();
    openId = id; claimAt = null; showsCode = false;
    if (id && groupOf(open() ?? {}) === 'no') showsNo = true;
    root.dataset.view = id ? 'detail' : 'shore';
    draw();
    reveal();
    if (from) glide(logoOf(before), from);
    const area = $('.reading-area', detail);
    if (area) area.scrollTop = 0;
  }

  // ----- The shore -----

  const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
  const spoken = (count) => NUMBERS[count] ?? String(count);
  /** Where the logo of a job is right now, on the shore or on its letter. */
  const logoOf = (item) => item && (open() ? $('.detail-top .logo, .no header .logo', detail) : [...shore.querySelectorAll('[data-logo]')].find((one) => one.dataset.logo === (item.status === 'turned_down' ? siblings(item)[0].id : item.id))?.querySelector('.logo'));
  /** The logo is the same object in both places, so it travels between them. */
  function glide(box, from) {
    const to = box?.getBoundingClientRect();
    if (!to?.width || !from.width || still.matches) return;
    box.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`, transformOrigin: '0 0' }, { transform: 'none', transformOrigin: '0 0' }], { duration: 380, easing: 'cubic-bezier(.23, 1, .32, 1)' });
  }

  function headline() {
    const [ready, needs, applied] = ['ready', 'needs', 'applied'].map((name) => inGroup(name).length);
    const { totals, run } = data.report;
    if (ready || needs) return [ready && `${spoken(ready)} ${ready === 1 ? 'is' : 'are'} ready.`, needs && `${spoken(needs)} ${needs === 1 ? 'needs' : 'need'} you.`].filter(Boolean).join(' ');
    if (applied) return inGroup('applied').every((item) => item.status === 'sent') ? `Done. You applied to ${plural(applied, 'job')}.` : 'Done. The last ones are leaving.';
    return totals.jobs ? 'Nothing was good enough last night.' : run.endReason ?? 'No jobs were read.';
  }

  /** The one reason to care, in a line. */
  function pitch(item) {
    if (item.status === 'failed' || (stateOf(item) && !['waiting', 'sending', 'stopped'].includes(stateOf(item)) && item.status !== 'sent')) return `${subOf(item)}.`;
    if (item.proof?.status === 'fixed') return `We fixed a bug in their code. ${item.proof.impact ?? item.proof.title}`;
    const reason = item.decision?.reasons?.[0]?.text;
    return reason ? `${withoutEnd(reason)}.` : item.reason;
  }

  function actions(item) {
    return button(item.email ? 'Read the letter' : 'See why', () => choose(item.id).then(land), 'main');
  }

  /** The words that decided it, from the job post. A cut quote says so. */
  const quoted = (text) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}…`);
  const wordsOf = (item) => item.proof?.status !== 'fixed' && item.decision?.reasons?.find((reason) => reason.quote)?.quote;

  const job = (item) => el('li', { className: 'job', 'data-logo': item.id },
    logo(item.job.company, 76), el('div', { className: 'job-name' }, el('h2', {}, item.job.company), el('p', { title: item.job.title }, item.job.title)),
    el('p', { className: 'job-why' }, pitch(item)), item.proof?.status === 'fixed' && counted(item.proof),
    wordsOf(item) && el('blockquote', { className: 'job-quote' }, quoted(wordsOf(item))),
    el('div', { className: 'actions' }, actions(item)));

  function drawShore() {
    const good = items().filter((item) => groupOf(item) !== 'no');
    const no = items().filter((item) => item.status === 'turned_down' && siblings(item)[0].id === item.id);
    const { totals } = data.report;
    const chosen = no.find((item) => item.id === sunkId) ?? (phone.matches ? null : no.find((item) => (item.reason ?? '').length > 50) ?? no[0]); // a phone keeps the room for the good jobs until one is pressed
    const at = $('.sunk', shore)?.scrollLeft ?? 0;
    shore.replaceChildren(...[
      el('div', { className: 'air' },
        el('header', { className: 'shore-top' }, el('h1', { tabIndex: -1 }, headline()), el('div', { className: 'shore-date' }, nights('div'), el('p', {}, [`${plural(totals.jobs, 'job')} read`, kindOf()].filter(Boolean).join(', ')))),
        good.length > 0 ? el('ol', { className: 'stand', 'data-count': Math.min(good.length, 4) }, good.map(job))
          : el('div', { className: 'nothing' }, el('p', {}, totals.jobs ? 'Vesper would rather send nothing than send a bad one. You can widen the search and try again.' : 'You can start again tonight.'), link('Run locally', setup, 'main'))),
      no.length > 0 && el('div', { className: 'deep' },
        el('div', { className: 'deep-top' }, el('h2', {}, `${plural(totals.turnedDown ?? no.length, 'job')} at ${no.length === 1 ? '1 company' : `${no.length} companies`} did not float`), !firstOpen() && good.length > 0 && link('Run locally', setup, 'quiet')),
        el('div', { className: 'sunk', role: 'group', 'aria-label': 'Companies Vesper turned down' }, no.map((item) => el('button', { type: 'button', 'data-logo': item.id, 'data-keep': `sunk ${item.id}`, 'aria-pressed': String(item === chosen), 'aria-label': item.job.company, title: item.job.company, onclick: () => { sunkId = item.id; draw(); } }, logo(item.job.company, 44)))),
        chosen && el('p', { className: 'sunk-why', 'aria-live': 'polite' }, el('b', {}, chosen.job.company), el('span', {}, chosen.reason ?? 'It did not match what you asked for.'), button(siblings(chosen).length === 1 ? 'See the job' : `See all ${siblings(chosen).length} jobs`, () => choose(chosen.id).then(land), 'text-link', { 'data-keep': 'post' })))].filter(Boolean));
    $('.sunk', shore)?.scrollTo(at, 0);
  }

  function subOf(item) {
    const state = stateOf(item);
    if (state === 'waiting') return 'Leaving in a moment';
    if (state === 'sending') return 'Sending now';
    if (item.status === 'sent') return `Applied ${timeOf(item.delivery?.at ?? Date.now())}`;
    if (state === 'opened') return 'Finish it in the browser';
    if (state === 'unsure') return 'Check if it was sent';
    if (state === 'failed') return 'Could not be sent';
    if (item.status === 'needs_answer') return askedOf(item).length ? plural(askedOf(item).length, 'question') : 'Check this one';
    if (item.status === 'failed') return 'Vesper got stuck here';
    if (item.status === 'rejected_by_person') return 'You skipped this one';
    if (item.status === 'turned_down') return item.reason ?? item.job.title;
    return item.job.title;
  }
  const row = (item) => el('button', { type: 'button', className: 'row', 'data-row': item.id, 'aria-current': siblings(item).some((one) => one.id === openId) ? 'true' : null, onclick: () => choose(item.id) },
    logo(item.job.company), el('span', { className: 'row-text' }, el('b', {}, item.job.company), el('span', {}, subOf(item))),
    siblings(item).length > 1 ? el('span', { className: 'more' }, `${siblings(item).length} jobs`) : item.status === 'sent' ? icon(CHECK) : item.proof?.status === 'fixed' && groupOf(item) === 'ready' && el('span', { className: 'fixed' }, 'Bug fixed'));

  const kindOf = () => { const { run } = data.report; return data.isSample || /sample/i.test(run.note ?? '') ? 'sample night' : run.practice ? 'practice night' : run.status !== 'finished' ? 'stopped early' : ''; };
  function nights(tag = 'h1') {
    const { run } = data.report;
    const when = dayOf(run.endedAt ?? run.startedAt ?? Date.now());
    return el(tag, {}, when);
  }

  function drawList() {
    const groups = GROUPS.map(([name, title]) => {
      const all = inGroup(name);
      if (!all.length) return null;
      const rows = name === 'no' ? all.filter((item) => siblings(item)[0].id === item.id) : all;
      const isClosed = name === 'no' && !showsNo;
      const top = name === 'no'
        ? el('button', { type: 'button', className: 'group-title', 'aria-expanded': String(!isClosed), onclick: () => { showsNo = !showsNo; draw(); } }, `${title} ${all.length}`, icon(DOWN))
        : el('h2', { className: 'group-title' }, `${title} ${all.length}`);
      return el('section', {}, top, !isClosed && rows.map(row));
    });
    list.replaceChildren(
      el('div', { className: 'list-top' }, el('button', { type: 'button', className: 'to-shore', onclick: () => choose(null).then(land) }, icon(LEFT), 'This morning')),
      el('div', { className: 'rows', onkeydown: walk }, groups),
      el('div', { className: 'list-foot' }, link('Inspect the real run', 'https://github.com/Advaita-G/vesper/tree/main/runs/exa-fresh', 'text-link')));
  }
  function walk(event) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    const rows = [...list.querySelectorAll('.row')];
    const next = rows[rows.indexOf(document.activeElement) + step];
    if (!next) return;
    event.preventDefault();
    next.focus();
    if (!phone.matches) choose(next.dataset.row).catch(sayError);
  }

  // ----- The open application -----

  function drawDetail() {
    const item = open();
    const { job } = item;
    const place = [job.location, job.remote && !/remote/i.test(job.location ?? '') && 'remote'].filter(Boolean).join(', ');
    if (item.status === 'turned_down') { detail.replaceChildren(turnedDown(item)); return; }
    detail.replaceChildren(
      el('header', { className: 'detail-top' }, el('button', { type: 'button', className: 'back', 'aria-label': 'Back to the list', onclick: () => choose(null) }, icon(LEFT)),
        logo(job.company, 44), el('div', { className: 'title' }, el('h2', { tabIndex: -1 }, job.title), el('p', {}, el('span', { className: 'where', title: place }, [job.company, place].filter(Boolean).join(' · ')), away('Job post', job.url))),
        el('div', { className: 'decide' }, link('Run locally', setup, 'main'))),
      el('div', { className: 'reading-area', tabIndex: -1 }, notice(item) ?? '', application(item) ?? ''));
    line();
  }

  function notice(item) {
    const { delivery, problems = [] } = item;
    if (item.status === 'failed') return el('div', { className: 'notice' }, el('b', {}, 'Vesper could not finish this one'), el('p', {}, item.reason, ' ', away('Apply on their site', item.job.url)));
    if (delivery?.reason && item.status !== 'sent') return el('div', { className: 'notice' }, el('b', {}, { opened: 'One step left', unsure: 'Was this sent?', failed: 'This was not sent', stopped: 'Not sent yet' }[delivery.state]), el('p', {}, delivery.reason, ' ', away('Open it', delivery.link)));
    if (item.status === 'needs_answer') return el('div', { className: 'notice' }, el('b', {}, askedOf(item).length ? item.reason ?? 'This one needs you' : 'You answered. Read it once more.'), askedOf(item).map((question) => el('p', {}, question.text)));
    if (problems.length && item.status === 'ready') return el('div', { className: 'notice' }, el('b', {}, 'Read this before you apply'), problems.map((one) => el('p', {}, one.text && `“${one.text}” `, one.why)));
    return null;
  }

  function turnedDown(item) {
    const jobs = siblings(item);
    // Jobs turned down for the same line share it.
    const groups = Object.values(Object.groupBy(jobs, ({ quote, reason }) => `${quote}|${reason}`));
    return el('div', { className: 'reading-area no', tabIndex: -1 },
      el('header', {}, el('button', { type: 'button', className: 'back', 'aria-label': 'Back to the list', onclick: () => choose(null) }, icon(LEFT)), logo(item.job.company, 44), el('div', {}, el('h2', { tabIndex: -1 }, item.job.company), el('p', {}, `Vesper turned down ${jobs.length === 1 ? 'this job' : `these ${jobs.length} jobs`}`))),
      groups.map((group) => el('section', {}, group[0].quote && el('blockquote', {}, quoted(group[0].quote)), el('p', { className: 'fit' }, group[0].reason ?? 'It did not match what you asked for.'),
        el('ul', { className: 'roles' }, group.map(({ job }) => el('li', {}, el('span', {}, el('b', {}, job.title), job.location && el('span', {}, job.location)), away('Job post', job.url)))))));
  }

  function application(item) {
    if (item.status === 'failed' && !item.email) return null; // the notice above already says why
    if (!item.email) return el('p', { className: 'fit' }, item.reason ?? 'There is no draft here.');
    const reasons = item.decision?.reasons ?? [];
    return el('div', {}, el('p', { className: 'fit' }, reasons.slice(0, 2).map(({ text }) => `${withoutEnd(text)}.`).join(' ')),
      [el('div', { className: 'pair' }, letter(item), el('aside', { className: 'proof', 'aria-live': 'polite' })), answersOf(item)],
      showsCode && item.proof?.diff && code(item));
  }

  const whereTo = (item) => {
    if (item.email.to) return `Email to ${item.email.to}`;
    const words = item.email.body.trim().slice(0, 30);
    const usesLetter = (item.form?.filled ?? []).some((entry) => String(entry.value).includes(words));
    return usesLetter || !item.form?.filled?.length ? 'Your letter' : 'Your letter. This form has no box for it.';
  };

  /** The letter as people read it. Each sentence that rests on a fact can be pressed to see that fact. */
  function letter(item) {
    const { subject, body } = item.email;
    const claims = item.claims ?? [];
    const used = [];
    const paragraphs = body.split(/\n\s*\n/).map((text) => {
      const spots = claims.map((claim, index) => ({ index, at: text.indexOf(claim.text), claim })).filter(({ at }) => at >= 0).sort((a, b) => a.at - b.at);
      const parts = [];
      let from = 0;
      for (const { index, at, claim } of spots) {
        if (at < from) continue;
        used.push(index);
        parts.push(text.slice(from, at), el('button', { type: 'button', className: 'claim', 'data-claim': index, onclick: () => { claimAt = index; line(); } }, claim.text));
        from = at + claim.text.length;
      }
      return el('p', {}, parts, text.slice(from));
    });
    if (claimAt === null) claimAt = used.find((index) => claims[index].proof) ?? used[0] ?? null;
    return el('article', { className: 'letter' }, el('div', { className: 'letter-top' }, el('span', {}, whereTo(item))),
      el('h3', {}, subject), paragraphs);
  }

  /** Put the proof level with the chosen sentence. */
  function line() {
    const item = open();
    const side = $('.proof', detail);
    if (!item || !side) return;
    for (const node of detail.querySelectorAll('.claim')) node.setAttribute('aria-pressed', String(Number(node.dataset.claim) === claimAt));
    const claim = item.claims?.[claimAt];
    const quotes = item.proof?.status === 'fixed' ? [] : (item.decision?.reasons ?? []).filter((reason) => reason.quote);
    const inside = [proofOf(item, claim), quotes.length > 0 && el('div', { className: 'proof-in from-post' }, el('h3', {}, 'From their job post'), quotes.map((reason) => el('figure', {}, el('blockquote', {}, quoted(reason.quote)), el('figcaption', {}, `${withoutEnd(reason.text)}.`))))].filter(Boolean);
    side.hidden = !inside.length;
    side.parentElement.classList.toggle('alone', !inside.length);
    side.replaceChildren(...inside);
  }

  function proofOf(item, claim) {
    if (claim?.proof || (!claim && item.proof?.status === 'fixed')) return item.proof?.status === 'fixed' ? fix(item) : null;
    if (!claim) return null;
    const known = claim.factIds.map((id) => data.facts.facts.find((fact) => fact.id === id)).filter(Boolean);
    if (!known.length) return null;
    return el('div', { className: 'proof-in' }, known.slice(0, 2).map((fact) => {
      const answer = data.facts.answers.find((one) => one.factId === fact.id);
      return [el('h4', {}, answer ? 'You told Vesper' : 'Your résumé says'), el('p', {}, answer ? [answer.value].flat().join(', ') : quoteOf(fact) ?? fact.text)];
    }));
  }

  /** The bug as a picture: how many rows before, how many after. */
  function counted(proof) {
    const impact = proof.impact ?? '';
    const [after, ...later] = impact.matchAll(/\d+/g);
    const before = later.find((number) => impact.startsWith(' records', number.index + number[0].length));
    if (!before || Number(before[0]) > 8) return null;
    const bars = (count, name) => el('div', { className: `bars ${name}` }, el('div', {}, Array.from({ length: Number(count) }, () => el('i'))), el('span', {}, `${name === 'was' ? 'Their code' : 'Our fix'}: ${count} rows`));
    return el('div', { className: 'counted' }, bars(before[0], 'was'), bars(after[0], 'is'));
  }

  function fix(item) {
    const { proof } = item;
    const passed = (proof.checks ?? []).filter((check) => check.ok && ['test_fails_first', 'fix_passes', 'full_suite'].includes(check.name));
    return el('div', { className: 'proof-in' }, el('h4', {}, 'The bug we fixed for them'), el('p', {}, proof.impact ?? proof.title),
      counted(proof),
      el('ul', { className: 'checks' }, passed.map((check) => el('li', {}, icon(CHECK), check.detail))),
      button(showsCode ? 'Hide the code' : 'See the code', () => { showsCode = !showsCode; draw(); if (showsCode) $('.code', detail)?.scrollIntoView({ block: 'nearest', behavior: still.matches ? 'instant' : 'smooth' }); }, 'text-link', { 'data-keep': 'code' }));
  }

  function code(item) {
    const lines = item.proof.diff.split('\n').filter((text) => !/^(index |diff --git)/.test(text));
    return el('section', { className: 'code' }, el('h3', {}, item.proof.repo), el('pre', { tabIndex: 0 }, lines.map((text) => el('span', { className: /^\+(?!\+\+)/.test(text) ? 'added' : /^-(?!--)/.test(text) ? 'gone' : /^(@@|\+\+\+|---)/.test(text) ? 'where' : '' }, `${text}\n`))));
  }

  const answersOf = (item) => item.answers.length > 0 && el('section', { className: 'answers' }, el('h3', {}, 'Form answers'),
    el('dl', {}, item.answers.map((answer) => el('div', {}, el('dt', {}, answer.label), el('dd', {}, [answer.value].flat().join(', '))))));

  return { view, settle, land };
})();

openPage();
