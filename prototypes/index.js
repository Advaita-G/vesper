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

// ---------- Talking to Vesper ----------

async function api(method, address, body) {
  const isFile = body instanceof Blob;
  const headers = body ? { 'content-type': isFile ? 'application/pdf' : 'application/json' } : {};
  let reply;
  try {
    reply = await fetch(address, { method, headers, body: isFile ? body : body && JSON.stringify(body) });
  } catch {
    throw new Error('Vesper is not answering. Check that it is still open in the terminal.');
  }
  const data = await reply.json().catch(() => ({}));
  if (!reply.ok) throw Object.assign(new Error(data.error?.message ?? 'Vesper did not answer. Try again.'), { code: data.error?.code });
  return data;
}

/** Run a button's work once, and show any problem in plain words. */
const doing = (work) => async (event) => {
  const pressed = event?.currentTarget;
  if (pressed?.disabled) return;
  if (pressed) pressed.disabled = true;
  try { await work(event); } catch (error) { say(error.message); } finally { if (pressed) pressed.disabled = false; }
};

// ---------- The one bar at the bottom ----------

const bar = $('#undo');
let sayTimer;
function drop(key) { [...bar.children].find((note) => note.dataset.key === key)?.remove(); }
/** One line at the bottom. A new line with the same key takes the place of the old one. */
function note(key, text, action = null) {
  const line = el('div', { className: 'note', 'data-key': key }, el('span', {}, text), action);
  const old = [...bar.children].find((one) => one.dataset.key === key);
  if (old) old.replaceWith(line); else bar.append(line);
  return line;
}
function say(text, action = null) {
  clearTimeout(sayTimer);
  note('say', text, action);
  sayTimer = setTimeout(() => drop('say'), 5200);
}
const sayError = (error) => say(error.message);
const hush = () => { clearTimeout(sayTimer); drop('say'); };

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
const go = (hash) => { if (location.hash === hash) openPage(); else location.hash = hash; };
async function route() {
  const mine = ++visit;
  stopLive();
  desk.stop();
  const [name = '', a, b] = location.hash.slice(2).split('/').map(decodeURIComponent);
  const screens = { '': startScreen, resume: factScreen, profile: factScreen, questions: questionScreen, tonight: tonightScreen, morning: morningScreen };
  try {
    await (screens[name] ?? startScreen)(a, b, () => mine === visit);
    if (mine === visit && document.activeElement === document.body) win.focus({ preventScroll: true });
  } catch (error) {
    if (mine === visit) notOpened(error);
  }
}
addEventListener('hashchange', () => { hush(); openPage(); });

// ---------- First page ----------

const pick = () => $('#resume').click();
$('#resume').addEventListener('change', (event) => readResume(event.target.files[0]));
addEventListener('dragover', (event) => { event.preventDefault(); document.body.classList.toggle('dragging', screen === 'start'); });
addEventListener('dragleave', (event) => { if (!event.relatedTarget) document.body.classList.remove('dragging'); });
addEventListener('drop', (event) => {
  event.preventDefault();
  document.body.classList.remove('dragging');
  if (['start', 'facts', 'profile', 'message'].includes(screen)) readResume(event.dataTransfer.files[0]).catch(sayError);
});

async function readResume(file) {
  $('#resume').value = '';
  if (!file) return;
  if (file.type && file.type !== 'application/pdf') { say('Vesper reads PDF files. Save your résumé as a PDF and try again.'); return; }
  message('Reading your résumé', `${file.name}. This takes about a minute.`);
  $('.inside').append(el('div', { className: 'reading', 'aria-hidden': 'true' }));
  sea.swell();
  try {
    const { notice, found } = await api('POST', '/api/resume', file);
    asked.clear();
    if (notice) say(notice);
    if (!found) { message('Vesper found nothing to use', 'The PDF may be a picture of a page. Try one with text you can select.', button('Choose another PDF', pick, 'main')); return; }
    go('#/resume');
  } catch (error) {
    message('That PDF did not work', error.message, button('Choose another PDF', pick, 'main'));
  }
}

const NEXT = {
  questions: ['#/questions', 'Continue setup'], facts: ['#/resume', 'Check your résumé'], ready: ['#/tonight', 'Set up tonight'],
  running: ['#/tonight', 'Watch the night'], report: ['#/morning', 'Open this morning'],
};

async function startScreen(_a, _b, isMine) {
  const [state, data] = await Promise.all([api('GET', '/api/state'), loadNight()]);
  if (!isMine()) return;
  const next = NEXT[state.next];
  hero.replaceChildren(
    el('div', {}, el('h1', {}, 'Apply in your sleep.'), el('p', {}, 'Vesper finds internships and drafts the applications overnight. In the morning, you press Apply.')),
    el('div', { className: 'actions' },
      next ? link(next[1], next[0], 'main') : button('Upload résumé', pick, 'main')));
  const inner = desk.view(data);
  inner.inert = true;
  show('start', inner, el('a', { className: 'cover', href: '#/morning', 'aria-label': data.isSample ? 'Look around a sample morning' : 'Open this morning' }));
}

// ---------- Questions, one at a time ----------

const asked = new Map(); // what was answered or skipped in this sitting, in order

async function questionScreen(runId, onlyId, isMine) {
  const [{ questions, core }, { answers }] = await Promise.all([
    runId && runId !== 'edit' ? api('GET', `/api/runs/${encodeURIComponent(runId)}/report`) : api('GET', '/api/questions'), api('GET', '/api/facts')]);
  if (!isMine()) return;
  if (runId === 'edit') { ask(core.find((one) => one.id === onlyId) ?? core[0], { answers, back: () => go('#/tonight'), done: () => go('#/tonight') }); return; }
  const left = questions.filter((one) => !asked.has(one.id));
  if (!left.length) { asked.clear(); go(runId ? `#/morning/${encodeURIComponent(runId)}` : '#/tonight'); return; }
  const again = () => questionScreen(runId, null, isMine);
  ask(left[0], {
    answers, isBlocking: Boolean(runId), done: again,
    count: runId && left.length === 1 && !asked.size ? '' : `${asked.size + 1} of ${asked.size + left.length}`,
    back: asked.size > 0 && (() => { const [id, question] = [...asked].at(-1); asked.delete(id); ask(question, { answers, done: again, isBlocking: Boolean(runId), count: `${asked.size + 1} of ${asked.size + left.length + 1}` }); }),
  });
}

const TYPES = { q_contact: { type: 'email', autocomplete: 'email', placeholder: 'you@example.com' }, q_hours: { inputMode: 'numeric', placeholder: '40' }, q_dates: { placeholder: 'June to August 2027' }, q_location: { placeholder: 'San Francisco, or anywhere in California' }, q_fields: { placeholder: 'Software engineering' } };
const LONG = new Set(['q_proud', 'q_never_mention', 'q_fields_refused']);

function ask(question, { answers, count = '', back = null, done, isBlocking = false }) {
  const isRequired = isBlocking || question.required;
  const known = answers.find((answer) => answer.questionId === question.id)?.value;
  const options = question.options?.length ? question.options : question.kind === 'yesno' ? ['Yes', 'No'] : [];
  const isMulti = question.kind === 'multi';
  const chosen = new Set([known].flat().filter((value) => value !== undefined).map((value) => ({ true: 'Yes', false: 'No' }[value] ?? value)));
  const save = async (value) => {
    await api('POST', '/api/answers', { questionId: question.id, value });
    asked.set(question.id, question);
    await done();
  };
  const problem = el('p', { className: 'problem', role: 'alert' });
  const tryTo = (work) => async (event) => { event?.preventDefault(); problem.textContent = ''; try { await work(); } catch (error) { problem.textContent = error.message; } };
  const buttons = options.map((value) => el('button', {
    type: 'button', className: 'choice', 'aria-pressed': String(chosen.has(value)),
    onclick: tryTo(async () => {
      if (!isMulti) { for (const one of buttons) one.setAttribute('aria-pressed', String(one.textContent === value)); await save(value); return; }
      if (chosen.has(value)) chosen.delete(value); else chosen.add(value);
      buttons[options.indexOf(value)].setAttribute('aria-pressed', String(chosen.has(value)));
      fill([...chosen]);
    }),
  }, value));
  const isLong = LONG.has(question.id) || question.from === 'resume';
  const field = options.length ? null : el(isLong ? 'textarea' : 'input', { id: 'answer', name: 'answer', maxLength: 1500, value: [known ?? ''].flat().join(', '), ...(isLong ? { rows: 4 } : { type: 'text', ...TYPES[question.id] }) });
  const submit = tryTo(async () => {
    const value = isMulti ? [...chosen] : field?.value.trim();
    if (value?.length) { await save(value); return; }
    if (isRequired) { field?.focus(); throw new Error('This one needs an answer.'); }
    asked.set(question.id, question);
    await done();
  });
  const others = answers.filter((answer) => answer.questionId !== question.id);
  const plan = (value) => searchWords(value?.length ? [...others, { questionId: question.id, value }] : others, question.id);
  const soFar = !isBlocking && el('div', { className: 'so-far' }, el('h2', {}, 'Your plan so far'), plan(isMulti || options.length ? [...chosen] : field.value.trim()));
  const fill = (value) => { if (soFar) $('.search', soFar).replaceWith(plan(value)); };
  field?.addEventListener('input', () => fill(field.value.trim()));
  show('question', el('form', { onsubmit: submit, noValidate: true },
    (back || count) && el('div', { className: 'question-top' }, back ? button('Back', back, 'text-link') : el('span'), el('span', { className: 'count' }, count)),
    el('h1', {}, field ? el('label', { htmlFor: 'answer' }, question.text) : question.text),
    question.why && el('p', { className: 'why' }, question.why),
    field ?? el('div', { className: 'choices', role: 'group', 'aria-label': question.text }, buttons), problem,
    (field || isMulti || !isRequired) && el('div', { className: 'actions' },
      !isRequired && button('Skip', tryTo(async () => { asked.set(question.id, question); await done(); }), 'quiet'),
      (field || isMulti) && el('button', { type: 'submit', className: 'main' }, 'Continue'))), soFar);
  if (isBlocking) light(1); // a question from the morning report stays in the morning
  field?.focus({ preventScroll: true });
}

// ---------- The resume next to what Vesper found ----------

const KINDS = [['contact', 'Contact'], ['education', 'School'], ['project', 'Projects'], ['experience', 'Work'], ['job', 'Work'], ['story', 'More about you'], ['skill', 'Skills'], ['award', 'Awards'], ['preference', 'What you want'], ['eligibility', 'For the forms'], ['link', 'Links']];
const quoteOf = (fact) => (fact.source?.type === 'resume' ? fact.source.quote : null);

/** The resume text with each used line marked. Line breaks in a PDF differ from the quotes, so spaces match loosely. */
function paper(text, facts, point) {
  const found = [];
  for (const fact of facts) {
    const quote = quoteOf(fact);
    if (!quote) continue;
    const words = quote.trim().split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
    const match = new RegExp(words, 'i').exec(text);
    if (match) found.push({ from: match.index, to: match.index + match[0].length, id: fact.id });
  }
  found.sort((a, b) => a.from - b.from || b.to - a.to);
  const parts = [];
  let at = 0;
  for (const { from, to, id } of found) {
    if (from < at) continue;
    parts.push(text.slice(at, from), el('mark', { 'data-fact': id, onmouseenter: () => point(id), onclick: () => point(id, true) }, text.slice(from, to)));
    at = to;
  }
  return el('div', { className: 'paper', tabIndex: 0, role: 'region', 'aria-label': 'Your résumé' }, parts, text.slice(at));
}

/** The person's own PDF, drawn as it looks, with a mark on each line Vesper used. Null when there is no PDF to draw. */
async function realPage(facts, point) {
  const reply = await fetch('/api/resume');
  if (!reply.ok) return null;
  const { getDocument } = await import('./pdf/pdfjs.mjs');
  const file = await getDocument({ data: new Uint8Array(await reply.arrayBuffer()), isEvalSupported: false, useSystemFonts: true }).promise;
  const quotes = facts.map((fact) => ({ id: fact.id, text: quoteOf(fact)?.replace(/\s+/g, '').toLowerCase() })).filter((one) => one.text);
  const sheets = [];
  for (let number = 1; number <= file.numPages; number++) {
    const page = await file.getPage(number);
    const [, , wide, tall] = page.view;
    const view = page.getViewport({ scale: 1 });
    // Every letter remembers its place, so a quote can be found even when the PDF breaks its lines elsewhere.
    const letters = [];
    for (const { str, transform, width, height } of (await page.getTextContent()).items) {
      const [x, y] = view.convertToViewportPoint(transform[4], transform[5]);
      const size = height || Math.hypot(transform[2], transform[3]);
      [...str].forEach((letter, i) => { if (letter.trim()) letters.push({ letter: letter.toLowerCase(), x: x + (width * i) / str.length, w: width / str.length, y: y - size, h: size * 1.25 }); });
    }
    if (!letters.length) continue;
    // Leave out most of the empty paper edge, so the words are large enough to read.
    const edge = 30;
    const left = Math.max(0, Math.min(...letters.map((one) => one.x)) - edge), right = Math.max(view.width - left, Math.min(view.width, Math.max(...letters.map((one) => one.x + one.w)) + edge));
    const top = Math.max(0, Math.min(...letters.map((one) => one.y)) - edge), bottom = view.height;
    const sharp = Math.min(3, 1240 / (right - left));
    const canvas = el('canvas', { width: Math.round((right - left) * sharp), height: Math.round((bottom - top) * sharp) });
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: page.getViewport({ scale: sharp, offsetX: -left * sharp, offsetY: -top * sharp }) }).promise;
    const all = letters.map((one) => one.letter).join('');
    const marks = quotes.flatMap(({ id, text }) => {
      const at = all.indexOf(text);
      if (at < 0) return [];
      const lines = [];
      for (const one of letters.slice(at, at + text.length)) {
        const line = lines.at(-1);
        if (line && Math.abs(line.y - one.y) < one.h / 2) { line.right = Math.max(line.right, one.x + one.w); line.x = Math.min(line.x, one.x); } else lines.push({ ...one, right: one.x + one.w });
      }
      const share = (value, whole) => `${(value / whole) * 100}%`;
      return lines.map((line) => {
        const mark = el('mark', { 'data-fact': id, onmouseenter: () => point(id), onclick: () => point(id, true) });
        Object.assign(mark.style, { left: share(line.x - left, right - left), top: share(line.y - top, bottom - top), width: share(line.right - line.x, right - left), height: share(line.h, bottom - top) });
        return mark;
      });
    });
    sheets.push(el('div', { className: 'sheet' }, canvas, marks));
  }
  return sheets.length ? el('div', { className: 'pages', tabIndex: 0, role: 'region', 'aria-label': 'Your résumé' }, sheets) : null;
}

/** Each line leaves the page and lands in the list, once, so the person sees where every fact came from. */
function liftFacts() {
  const frame = win.getBoundingClientRect();
  const list = $('.fact-list').getBoundingClientRect();
  let order = 0;
  for (const row of win.querySelectorAll('.fact')) {
    const mark = $(`.sheet mark[data-fact="${row.dataset.fact}"]`);
    if (!mark) continue;
    const from = mark.getBoundingClientRect(), to = $('.fact-text', row).getBoundingClientRect();
    if (to.top > list.bottom || from.top > frame.bottom || !from.width) continue;
    const canvas = $('canvas', mark.parentElement), sheet = canvas.getBoundingClientRect(), sharp = canvas.width / sheet.width;
    const strip = el('canvas', { className: 'strip', width: Math.ceil(from.width * sharp), height: Math.ceil(from.height * sharp) });
    strip.getContext('2d').drawImage(canvas, (from.left - sheet.left) * sharp, (from.top - sheet.top) * sharp, strip.width, strip.height, 0, 0, strip.width, strip.height);
    Object.assign(strip.style, { left: `${from.left - frame.left}px`, top: `${from.top - frame.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    win.append(strip);
    const delay = 350 + order++ * 130;
    const move = `translate(${to.left + 12 - from.left}px, ${to.top + 9 - from.top}px)`;
    strip.animate([{ transform: 'none', opacity: 0 }, { transform: 'translateY(-4px)', opacity: 1, offset: 0.2 }, { transform: move, opacity: 1, offset: 0.85 }, { transform: move, opacity: 0 }],
      { duration: 900, delay, easing: 'cubic-bezier(.77, 0, .175, 1)', fill: 'both' }).finished.then(() => strip.remove(), () => strip.remove());
    row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: delay + 740, fill: 'backwards' });
    mark.animate([{ transform: 'scaleX(0)' }, { transform: 'none' }], { duration: 260, delay: delay - 200, easing: 'cubic-bezier(.23, 1, .32, 1)', fill: 'backwards' });
  }
}

let lifted = null; // the list that already arrived, so a small fix does not play it again
async function factScreen(_a, _b, isMine) {
  const { facts, ready, resumeText } = await api('GET', '/api/facts');
  if (!isMine()) return;
  const kept = facts.filter((fact) => fact.status !== 'rejected');
  if (!kept.length) { message('Add your résumé', 'Vesper only writes what your résumé and your answers say.', button('Upload résumé', pick, 'main')); return; }
  const proposed = kept.filter((fact) => fact.status === 'proposed');
  const hasPaper = Boolean(resumeText) && kept.some(quoteOf);
  const point = (id, isPressed = false) => {
    for (const node of win.querySelectorAll('[data-fact]')) node.classList.toggle('lit', node.dataset.fact === id);
    const target = isPressed ? $(`.fact[data-fact="${id}"]`) : $(`mark[data-fact="${id}"]`);
    target?.scrollIntoView({ block: 'nearest', behavior: still.matches ? 'instant' : 'smooth' });
  };
  const confirmAll = doing(async () => {
    for (const fact of proposed) await api('PATCH', `/api/facts/${fact.id}`, { action: 'confirm' });
    sea.swell();
    go('#/questions');
  });
  const refresh = () => factScreen(null, null, isMine);
  const groups = KINDS.map(([kind, name]) => [name, kept.filter((fact) => fact.kind === kind)]);
  groups.push(['Other', kept.filter((fact) => !KINDS.some(([kind]) => kind === fact.kind))]);
  const place = $('.fact-list')?.scrollTop ?? 0;
  const drawn = $('.pages') ?? (hasPaper ? await realPage(kept, point).catch(() => null) : null); // the plain text is still there when a PDF will not draw
  if (!isMine()) return;
  show(hasPaper ? 'facts' : 'profile',
    hasPaper && el('section', { className: 'side' }, drawn ?? paper(resumeText, kept, point)),
    el('section', { className: 'found' },
      hasPaper && button('See your résumé', (event) => { const isOpen = $('.facts').toggleAttribute('data-paper'); event.currentTarget.textContent = isOpen ? 'See what Vesper found' : 'See your résumé'; }, 'text-link paper-toggle'),
      el('div', { className: 'found-top' }, el('h1', {}, proposed.length ? 'Is this right?' : 'What Vesper knows about you'),
        el('p', {}, proposed.length ? 'Applications can only say what is on this list. Click a line to fix it.' : 'Applications can only say what is on this list.')),
      el('div', { className: 'fact-list' }, groups.filter(([, list]) => list.length).map(([name, list]) => el('section', {}, el('h2', {}, name), list.map((fact) => factRow(fact, { point, refresh }))))),
      el('div', { className: 'found-foot actions' },
        button('Use a new résumé', pick, 'quiet'),
        proposed.length ? button('Yes, use these', confirmAll, 'main') : link(ready ? 'Set up tonight' : 'Answer the questions', ready ? '#/tonight' : '#/questions', 'main'))));
  $('.fact-list').scrollTop = place;
  const batch = proposed.map((fact) => fact.id).join();
  if (drawn && batch && lifted === null && !still.matches && !phone.matches) requestAnimationFrame(() => { if (isMine() && $('.fact-list')) liftFacts(); });
  if (batch) lifted = batch;
}

function factRow(fact, { point, refresh }) {
  const row = el('div', { className: 'fact', 'data-fact': fact.id, onmouseenter: () => point(fact.id), onfocusin: () => point(fact.id) });
  const change = (body) => doing(async () => { await api('PATCH', `/api/facts/${fact.id}`, body); await refresh(); });
  const read = () => row.replaceChildren(el('button', { type: 'button', className: 'fact-text', onclick: edit, 'aria-label': `Fix: ${fact.text}` }, fact.text));
  function edit() {
    const input = el('textarea', { rows: 2, value: fact.text, 'aria-label': 'Fix this line', maxLength: 1500, onkeydown: (event) => { if (event.key === 'Escape') { read(); $('button', row).focus(); } } });
    row.replaceChildren(input, el('div', { className: 'actions' },
      button('Never use this', change({ action: 'reject' }), 'text-link'), button('Cancel', () => { read(); $('button', row).focus(); }, 'quiet'),
      button('Save', (event) => change({ action: 'edit', text: input.value })(event), 'main')));
    input.focus();
  }
  read();
  return row;
}

// ---------- Tonight ----------

let live = null;
let clockTimer = null;
const stopLive = () => { live?.close(); live = null; clearInterval(clockTimer); };
const isWorking = (run) => ['running', 'stopping'].includes(run.status);
const timeOf = (date) => new Date(date).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const dayOf = (date) => new Date(date).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

/** The whole search as a few short sentences. On the plan each part can be pressed and changed. While asking, the open part is a gap. */
function searchWords(answers, asking = null) {
  const valueOf = (id) => { const value = answers.find((answer) => answer.questionId === id)?.value; return value === undefined ? null : [value].flat().join(', '); };
  const word = (id, text = valueOf(id)) => {
    if (id === asking) return el('span', { className: 'gap' }, valueOf(id) ? text : '\u00a0');
    return asking ? el('b', { className: 'word' }, text) : el('a', { className: 'word', href: `#/questions/edit/${id}`, title: 'Change this' }, text);
  };
  const inner = (text) => (/^[A-Z][a-z]/.test(text ?? '') ? text[0].toLowerCase() + text.slice(1) : text);
  const has = (id) => id === asking || Boolean(valueOf(id));
  const where = { 'Remote only': 'remote', 'On site only': 'on site', 'Either is fine': 'remote or on site' }[valueOf('q_remote')] ?? valueOf('q_remote');
  const given = valueOf('q_hours') ?? '';
  const unitAt = given.search(/hours|hrs/i);
  const hours = unitAt === -1 ? given : given.slice(0, unitAt).trimEnd();
  return el('p', { className: 'search' },
    'Find me ', has('q_paid') && [word('q_paid', valueOf('q_paid') === 'Paid only' ? 'paid' : 'paid or unpaid'), ' '], 'internships',
    has('q_fields') && [' in ', word('q_fields', inner(valueOf('q_fields')))], has('q_remote') && [', ', word('q_remote', where)],
    has('q_location') && [', near ', word('q_location')], has('q_country') && [/^united (states|kingdom)/i.test(valueOf('q_country')) ? ', in the ' : ', in ', word('q_country')], '. ',
    has('q_dates') && ['I am free ', word('q_dates')], has('q_hours') && [has('q_dates') ? ', ' : 'I can work ', word('q_hours', `${hours} hours`), ' a week'], (has('q_dates') || has('q_hours')) && '. ',
    has('q_fields_refused') && ['Skip ', word('q_fields_refused'), '.']);
}

async function tonightScreen(_a, _b, isMine) {
  const [{ runs }, { facts, answers, ready }, { questions }] = await Promise.all([api('GET', '/api/runs'), api('GET', '/api/facts'), api('GET', '/api/questions')]);
  if (!isMine()) return;
  const running = runs.find(isWorking);
  if (running) { nightScreen(running); return; }
  if (!facts.length) { message('Add your résumé first', 'Vesper needs to know you before it can look for you.', button('Upload résumé', pick, 'main')); return; }
  if (facts.some((fact) => fact.status === 'proposed')) { go('#/resume'); return; }
  if (!ready) {
    const left = questions.filter((question) => question.required).length;
    message(`${plural(left, 'question')} left`, 'After that, Vesper can start tonight.', link('Answer now', '#/questions', 'main'));
    return;
  }
  const wake = el('input', { type: 'time', id: 'wake', value: '07:00', required: true });
  const start = (isPractice) => doing(async () => {
    if (!isPractice && !wake.reportValidity()) return;
    const at = new Date();
    at.setHours(...wake.value.split(':').map(Number), 0, 0);
    if (at <= new Date()) at.setDate(at.getDate() + 1);
    const { run } = await api('POST', '/api/runs', isPractice ? { practice: true } : { stopAt: at.toISOString(), maxModelCalls: 400 });
    sea.swell();
    nightScreen(run);
  });
  show('plan', el('h1', {}, 'Here is what Vesper will look for'), searchWords(answers),
    el('div', { className: 'plan-foot' }, el('label', { htmlFor: 'wake' }, 'Wake me at', wake),
      el('div', { className: 'actions' }, button('Short practice', start(true), 'quiet'), button('Start the night', start(false), 'main'))));
}

const STAYS = 'It fits you. Getting it ready.';
/** The address of a run. Only a real run id gets one: the same rule as RUN_ID in src/web/api.mjs. */
function addressOf(runId) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(runId)) throw new Error('This night has a name Vesper does not know.');
  return `/api/runs/${encodeURIComponent(runId)}`;
}

function nightScreen(run) {
  const address = addressOf(run.id);
  const clock = el('time', { className: 'clock' });
  const until = run.practice ? 'Practice night' : run.stopAt ? `Until ${timeOf(run.stopAt)}` : '';
  const count = el('p', { className: 'night-count' }, until);
  const now = el('p', { className: 'now', 'aria-live': 'polite' }, 'Starting the night.');
  const water = el('ol', { className: 'water', 'aria-label': 'Jobs Vesper is reading' });
  const kept = el('ol', { className: 'kept', 'aria-label': 'Jobs that stay' });
  const keptTitle = el('h2', { hidden: true }, 'Still afloat');
  const seen = new Set(), waiting = [];
  const lanes = () => (phone.matches ? 2 : 3);
  let cases = [], isLoading = null, pump = null, lastWords = null;
  const told = new Set();
  /** A closing joke is funny once. After that only the reason stays. */
  const once = (reason) => {
    const parts = (reason ?? '').split(/(?<=[.!?])\s+/), last = parts.at(-1);
    if (parts.length > 1 && told.has(last)) return parts.slice(0, -1).join(' ');
    told.add(last);
    return reason;
  };

  show('night', el('header', { className: 'night-top' }, el('div', {}, clock, count), now), water,
    el('footer', { className: 'night-foot' }, el('div', {}, keptTitle, kept),
      el('div', { className: 'night-stop' }, el('span', { className: 'hint' }, 'You can close this page. Keep the computer awake.'),
        button('Stop for tonight', doing(async () => { await api('POST', `${address}/stop`, {}); say('Stopping. Finished work is kept.'); }), 'quiet'))));

  const isDecided = (item) => !['found', 'new'].includes(item.status);
  const isNo = (item) => item.status === 'turned_down';
  const load = () => (isLoading ??= api('GET', `${address}/cases`).then((reply) => { cases = reply.cases; }).finally(() => { isLoading = null; }));
  const tell = () => {
    const done = cases.filter(isDecided).length;
    count.textContent = [until, done && `${plural(done, 'job')} read`].filter(Boolean).join(', ');
  };
  const keep = (item) => {
    if ([...kept.children].some((one) => one.dataset.job === item.id)) return null;
    keptTitle.hidden = false;
    const one = el('li', { 'data-job': item.id, title: item.title }, logo(item.company, 44), el('span', {}, item.company));
    kept.append(one);
    return one;
  };
  /** A good job slides down to the ones that stay. A bad one sinks where it is. */
  const settle = (raft, item) => {
    if (!raft.isConnected) return;
    if (isNo(item)) raft.classList.add('sunk');
    else {
      const from = $('.logo', raft).getBoundingClientRect(), one = keep(item);
      raft.remove();
      const box = one && $('.logo', one), to = box?.getBoundingClientRect();
      if (box && !still.matches) box.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})` }, { transform: 'none' }], { duration: 760, easing: 'cubic-bezier(.77, 0, .175, 1)' });
      sea.swell();
      return;
    }
    setTimeout(() => raft.remove(), still.matches ? 0 : 1000);
  };
  const next = () => {
    if (!water.isConnected || !waiting.length || water.querySelectorAll('li:not(.sunk)').length >= lanes()) return;
    // A fast night may skip a few. The count above and the morning still have them all.
    while (waiting.length > 9 && isNo(waiting[0])) waiting.shift();
    const item = waiting.shift();
    const used = new Set([...water.children].map((one) => one.dataset.lane));
    const lane = ['0', '1', '2'].slice(0, lanes()).find((one) => !used.has(one));
    if (lane === undefined) { waiting.unshift(item); return; }
    const raft = el('li', { 'data-lane': lane }, logo(item.company, phone.matches ? 60 : 84), el('div', {}, el('b', {}, item.company, !isNo(item) && icon(CHECK)), el('p', {}, isNo(item) ? once(item.reason) : STAYS)));
    water.append(raft);
    setTimeout(() => settle(raft, item), waiting.length > 4 ? 2300 : 4200);
  };
  const tick = () => {
    clock.textContent = timeOf(Date.now());
    const from = Date.parse(run.startedAt), to = Date.parse(run.stopAt);
    const share = run.practice ? cases.filter(isDecided).length / (cases.length || 40) : (Date.now() - from) / (to - from);
    sea.set({ day: Math.max(0, Math.min(1, share || 0)) * 0.46 });
  };
  stopLive();
  tick();
  clockTimer = setInterval(tick, 1000);
  pump = setInterval(() => { if (water.isConnected) next(); else clearInterval(pump); }, 320);
  // Jobs from before this page was open are not played again. The good ones are already there.
  const first = load().then(() => { for (const item of cases.filter(isDecided)) { seen.add(item.id); if (!isNo(item)) keep(item); } tell(); }).catch(() => {});
  live = new EventSource(`${address}/live`);
  const decided = async (caseId) => {
    await first;
    if (seen.has(caseId)) return;
    await load();
    if (!isDecided(cases.find((one) => one.id === caseId) ?? { status: 'new' })) await load(); // a reload already on its way may be older than this decision
    const item = cases.find((one) => one.id === caseId);
    if (!item || !isDecided(item) || seen.has(caseId)) return;
    seen.add(caseId);
    tell();
    // Several jobs at one company with one reason are one thing to read.
    const words = isNo(item) && item.company + item.reason;
    if (words && words === lastWords) return;
    lastWords = words;
    waiting.push(item);
  };
  live.addEventListener('step', (event) => {
    const step = JSON.parse(event.data);
    now.textContent = step.text;
    if (/^Decided on/.test(step.text)) decided(step.caseId).catch(() => {}); // the line above still moves on without the reason
  });
  live.addEventListener('error', () => { if (water.isConnected) now.textContent = 'Reconnecting to the night.'; });
  live.addEventListener('end', () => { stopLive(); if (screen === 'night') { sea.swell(); go(`#/morning/${encodeURIComponent(run.id)}`); } });
}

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

async function loadNight(id) {
  const [{ runs }, facts, state] = await Promise.all([api('GET', '/api/runs'), api('GET', '/api/facts'), api('GET', '/api/state')]);
  const done = runs.filter((run) => !isWorking(run));
  const run = id ? runs.find((one) => one.id === id) : done[0];
  if (!run) return { ...await (await fetch('sample.json')).json(), isSample: true, runs: [], sending: 'compose' };
  return { report: await api('GET', `/api/runs/${encodeURIComponent(run.id)}/report`), runs, facts, sending: state.sending, isSample: false };
}

async function morningScreen(runId, caseId, isMine) {
  const data = await loadNight(runId);
  if (!isMine()) return;
  if (isWorking(data.report.run)) { nightScreen(data.report.run); return; }
  show('morning', desk.view(data, caseId));
  desk.settle();
  desk.reveal();
  desk.land();
}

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
  let data, openId, claimAt, isEditing, showsCode, showsNo, isAsking, poll, saveTimer, unsaved, shore, list, detail, root, sunkId;
  const key = () => encodeURIComponent(data.report.run.id);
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

  const stop = () => { clearTimeout(poll); flush().catch((error) => say(`Your last edit is not saved yet. ${error.message}`)); };
  async function reload() {
    const fresh = await api('GET', `/api/runs/${key()}/report`);
    data.report = fresh;
    draw();
  }

  function view(next, caseId) {
    data = next;
    if (unsaved && !items().some((item) => item.id === unsaved.id)) unsaved = null;
    openId = caseId || null;
    sunkId = null;
    claimAt = null; isEditing = false; showsCode = false; isAsking = false;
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
    watch();
  }

  async function choose(id) {
    try { await flush(); } catch (error) {
      say(`Your edit is not saved yet. ${error.message}`, button('Leave without it', () => { unsaved = null; hush(); choose(id).catch(sayError); }));
      return;
    }
    const before = open() ?? items().find((item) => item.id === id);
    const isTurning = Boolean(openId) !== Boolean(id);
    const from = isTurning && logoOf(before)?.getBoundingClientRect();
    openId = id; claimAt = null; isEditing = false; showsCode = false; isAsking = false;
    if (id && groupOf(open() ?? {}) === 'no') showsNo = true;
    root.dataset.view = id ? 'detail' : 'shore';
    if (!data.isSample) history.replaceState(null, '', `#/morning/${key()}${id ? `/${encodeURIComponent(id)}` : ''}`);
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
    const state = stateOf(item);
    const keep = (node, name) => { node.dataset.keep = `${name} ${item.id}`; return node; };
    if (state === 'waiting') return [el('span', { className: 'going', 'data-going': item.id }, 'Leaving in a moment'), keep(undo(item), 'act')];
    if (state === 'sending' || item.status === 'sent') return [el('span', { className: 'sent' }, item.status === 'sent' ? [icon(CHECK), subOf(item)] : 'Sending now'), keep(button('Read the letter', () => choose(item.id)), 'read')];
    const main = data.isSample ? button('Apply', () => say('This is a sample morning. Add your résumé to get your own.', button('Upload résumé', pick)), 'main')
      : item.status === 'needs_answer' || item.status === 'ready' || [null, 'stopped', 'failed'].includes(state) ? [decisions(item)].flat().filter(Boolean).at(-1) : null;
    if (main && item.status === 'needs_answer' && askedOf(item).length) main.textContent = 'Answer'; // the headline already says who needs you
    return [main && keep(main, 'act'), keep(button(item.email ? 'Read the letter' : 'See why', () => choose(item.id).then(land), main ? 'quiet' : 'main'), 'read')];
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
          : el('div', { className: 'nothing' }, el('p', {}, totals.jobs ? 'Vesper would rather send nothing than send a bad one. You can widen the search and try again.' : 'You can start again tonight.'), link('Set up tonight', '#/tonight', 'main'))),
      no.length > 0 && el('div', { className: 'deep' },
        el('div', { className: 'deep-top' }, el('h2', {}, `${plural(totals.turnedDown ?? no.length, 'job')} at ${no.length === 1 ? '1 company' : `${no.length} companies`} did not float`), !firstOpen() && good.length > 0 && link('Set up tonight', '#/tonight', 'quiet')),
        el('div', { className: 'sunk', role: 'group', 'aria-label': 'Companies Vesper turned down' }, no.map((item) => el('button', { type: 'button', 'data-logo': item.id, 'data-keep': `sunk ${item.id}`, 'aria-pressed': String(item === chosen), 'aria-label': item.job.company, title: item.job.company, onclick: () => { sunkId = item.id; draw(); } }, logo(item.job.company, 44)))),
        chosen && el('p', { className: 'sunk-why', 'aria-live': 'polite' }, el('b', {}, chosen.job.company), el('span', {}, chosen.reason ?? 'It did not match what you asked for.'), button(siblings(chosen).length === 1 ? 'See the job' : `See all ${siblings(chosen).length} jobs`, () => choose(chosen.id).then(land), 'text-link', { 'data-keep': 'post' })))].filter(Boolean));
    $('.sunk', shore)?.scrollTo(at, 0);
    tickGoing();
  }

  /** The letter leaves the button and flies out over the water. */
  function flyOff(item, from) {
    if (!from || still.matches) return;
    const sheet = el('div', { className: 'flying', 'aria-hidden': 'true' }, el('b', {}, item.email?.subject), (item.email?.body ?? '').slice(0, 420));
    document.body.append(sheet);
    const x = from.left + from.width / 2 - 90, y = from.top + from.height / 2 - 116;
    sheet.animate([
      { transform: `translate(${x}px, ${y + 30}px) scale(.3)`, opacity: 0 },
      { transform: `translate(${x}px, ${y - 60}px) rotate(-3deg)`, opacity: 1, offset: 0.32, easing: 'cubic-bezier(.77, 0, .175, 1)' },
      { transform: `translate(${innerWidth - 60}px, -240px) rotate(16deg) scale(.7)`, opacity: 1 },
    ], { duration: 1150, easing: 'cubic-bezier(.23, 1, .32, 1)', fill: 'both' }).finished.then(() => sheet.remove(), () => sheet.remove());
    setTimeout(() => sea.swell(), 620);
  }

  // ----- The list -----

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
    if (data.runs.length < 2) return el(tag, {}, when);
    const menu = el('div', { id: 'nights', popover: 'auto', className: 'menu' }, data.runs.map((one) => el('a', { href: `#/morning/${encodeURIComponent(one.id)}`, 'aria-current': one.id === run.id ? 'true' : null, onclick: () => menu.hidePopover() },
      el('b', {}, dayOf(one.endedAt ?? one.startedAt ?? Date.now())), el('span', {}, isWorking(one) ? 'Running now' : [timeOf(one.endedAt ?? one.startedAt ?? Date.now()), one.practice && 'practice'].filter(Boolean).join(', ')))));
    return el(tag, {}, el('button', { type: 'button', className: 'night-pick', popoverTargetElement: menu, 'aria-label': `${when}. Choose another night` }, when, icon(DOWN)), menu);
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
      el('div', { className: 'list-foot' }, link('Set up tonight', '#/tonight', 'text-link')));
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
        el('div', { className: 'decide' }, decisions(item))),
      el('div', { className: 'reading-area', tabIndex: -1 }, notice(item) ?? '', application(item) ?? ''));
    line();
  }

  function decisions(item) {
    if (data.isSample) return button('Upload résumé', pick, 'main');
    const state = stateOf(item);
    const act = (name, body = {}) => doing(async () => { await flush(); await post(item, name, body); });
    if (item.status === 'turned_down' || item.status === 'failed') return null;
    if (item.status === 'sent') return el('span', { className: 'sent' }, icon(CHECK), `Applied ${timeOf(item.delivery?.at ?? Date.now())}`);
    if (item.status === 'rejected_by_person') return button('Put it back', act('undo'), 'quiet');
    if (state === 'waiting') return button('Undo', act('undo'), 'quiet');
    if (state === 'sending') return el('span', { className: 'sent' }, 'Sending');
    if (state === 'opened') return [button('Not yet', act('settle', { sent: false }), 'quiet'), button('I sent it', act('settle', { sent: true }), 'main')];
    if (state === 'unsure') return [button('It was not sent', act('settle', { sent: false }), 'quiet'), button('It was sent', act('settle', { sent: true }), 'main')];
    if (item.status === 'needs_answer') {
      return [button('Skip', skip(item), 'quiet'), askedOf(item).length
        ? link(`Answer ${plural(askedOf(item).length, 'question')}`, `#/questions/${key()}`, 'main')
        : button('Looks right', doing(async () => { await flush(); await save(item, {}); await reload(); settle(); }), 'main')];
    }
    return [button('Skip', skip(item), 'quiet'), button(item.problems.length ? 'Apply anyway' : state === 'failed' ? 'Try again' : 'Apply', apply(item), 'main')];
  }

  const post = async (item, name, body) => {
    const version = items().find((one) => one.id === item.id)?.version ?? item.version;
    await api('POST', `/api/cases/${encodeURIComponent(item.id)}/${name}`, { runId: data.report.run.id, version, ...body });
    if (name === 'undo') { hush(); drop(item.id); }
    await reload();
    settle();
  };

  /** On a letter, the next one opens. On the shore, everything stays where it is. */
  const next = async () => { if (openId) await choose(firstOpen()); else draw(); land(); };
  /** Undo works from any screen, and brings the person back to that application. */
  const undo = (item, runId = data.report.run.id) => button('Undo', doing(async () => {
    if (screen === 'morning' && data.report.run.id === runId) { await post(item, 'undo', {}); if (openId) await choose(item.id); else draw(); land(); return; }
    await api('POST', `/api/cases/${encodeURIComponent(item.id)}/undo`, { runId, version: item.version });
    drop(item.id);
    go(`#/morning/${encodeURIComponent(runId)}/${encodeURIComponent(item.id)}`);
  }));
  const apply = (item) => doing(async (event) => {
    const from = event.currentTarget?.getBoundingClientRect();
    await flush();
    const fresh = items().find((one) => one.id === item.id);
    await post(fresh, 'apply', { acceptProblems: fresh.problems.length > 0 });
    flyOff(fresh, from);
    countDown(items().find((one) => one.id === item.id));
    await next();
  });
  const skip = (item) => doing(async () => {
    await post(item, 'reject', {});
    say(`Skipped ${item.job.company}.`, undo(item));
    await next();
  });

  /** Each application that is leaving keeps its own line and its own Undo until it goes. */
  function countDown(item) {
    const end = Date.now() + (item.delivery?.waitMs ?? 10_000);
    ends.set(item.id, end);
    const left = () => Math.max(1, Math.ceil((end - Date.now()) / 1000));
    const text = () => `Applying to ${item.job.company} in ${left()}`;
    const line = note(item.id, text(), undo(item));
    line.classList.add('leaving'); // the shore shows this on the job itself
    const tick = setInterval(() => {
      if (!line.isConnected || Date.now() >= end) { clearInterval(tick); line.remove(); return; }
      line.firstChild.textContent = text();
      tickGoing();
    }, 250);
  }
  const ends = new Map();
  function tickGoing() {
    for (const node of shore?.querySelectorAll('[data-going]') ?? []) {
      const end = ends.get(node.dataset.going);
      node.textContent = end > Date.now() ? `Leaving in ${Math.ceil((end - Date.now()) / 1000)}` : 'Leaving in a moment';
    }
  }

  /** Follow what is leaving until each one has an answer. */
  function watch() {
    clearTimeout(poll);
    const leaving = items().filter((item) => ['waiting', 'sending'].includes(stateOf(item)));
    if (!leaving.length || data.isSample) return;
    poll = setTimeout(async () => {
      try {
        const { finalists } = await api('GET', `/api/runs/${key()}/report`);
        const news = leaving.map(({ id }) => finalists.find((item) => item.id === id)).filter((item) => item && !['waiting', 'sending'].includes(stateOf(item)));
        const isChanged = finalists.some((item) => stateOf(item) !== stateOf(items().find((one) => one.id === item.id) ?? {}));
        if (isChanged && !isEditing) await reload();
        for (const item of news) tell(item);
      } catch { /* the next look tries again */ }
      if (screen === 'morning') settle();
    }, 500);
  }
  const told = new Set();
  function tell(item) {
    const { company } = item.job;
    const news = `${data.report.run.id} ${item.id} ${item.delivery?.at} ${stateOf(item)}`;
    if (told.has(news)) return;
    told.add(news);
    drop(item.id);
    if (item.status === 'sent') { sea.swell(); say(data.sending === 'test' ? `Sent to the test inbox. ${company} got nothing.` : `Applied to ${company}.`); } else if (stateOf(item)) say(`${company} needs you.`, button('Open', () => choose(item.id)));
  }

  // ----- What it says -----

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
      isEditing ? editor(item) : [el('div', { className: 'pair' }, letter(item), el('aside', { className: 'proof', 'aria-live': 'polite' })), answersOf(item)],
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
    const canEdit = !data.isSample && ['ready', 'needs_answer'].includes(item.status);
    return el('article', { className: 'letter' }, el('div', { className: 'letter-top' }, el('span', {}, whereTo(item)), canEdit && button('Edit', () => { isEditing = true; draw(); $('#f-body')?.focus({ preventScroll: true }); }, 'text-link', { 'data-keep': 'edit' })),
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

  // ----- Editing -----

  const grow = (field) => { field.style.height = 'auto'; field.style.height = `${field.scrollHeight + 2}px`; };
  function editor(item) {
    const area = (label, id, value, onsave, props = {}) => {
      const field = el(props.isLine ? 'input' : 'textarea', { id, value: value ?? '', rows: 1, type: props.type, oninput: () => { if (!props.isLine) grow(field); later(() => onsave(field.value)); } });
      if (!props.isLine) requestAnimationFrame(() => grow(field));
      return el('label', { htmlFor: id }, el('span', {}, label), field);
    };
    const change = (email) => ({ email });
    return el('form', { className: 'editor', onsubmit: (event) => { event.preventDefault(); done().catch(sayError); } },
      item.email.to && area('To', 'f-to', item.email.to, (to) => change({ to }), { isLine: true, type: 'email' }),
      area('Subject', 'f-subject', item.email.subject, (subject) => change({ subject }), { isLine: true, type: 'text' }),
      area('Letter', 'f-body', item.email.body, (body) => change({ body })),
      item.answers.map((answer, index) => area(answer.label, `f-answer-${index}`, answer.value, (value) => ({ answers: [{ field: answer.field, value }] }))),
      el('div', { className: 'actions' }, el('span', { className: 'hint', id: 'saved' }, 'Changes save by themselves.'), el('button', { type: 'submit', className: 'main' }, 'Done')));
  }
  const done = doing(async () => { await flush(); isEditing = false; claimAt = null; draw(); $('[data-keep="edit"]', detail)?.focus({ preventScroll: true }); });

  const merged = (old, next) => ({
    email: { ...old?.email, ...next.email },
    answers: [...(old?.answers ?? []).filter((one) => !next.answers?.some(({ field }) => field === one.field)), ...(next.answers ?? [])],
  });
  function later(change) {
    unsaved = { id: openId, body: merged(unsaved?.body, change()) };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => flush().catch((error) => { const hint = $('#saved'); if (hint) hint.textContent = `Not saved yet. ${error.message}`; }), 700);
  }
  async function save(item, body) {
    const { case: saved } = await api('PATCH', `/api/cases/${encodeURIComponent(item.id)}/draft`, { runId: data.report.run.id, version: item.version, ...body });
    data.report.finalists = data.report.finalists.map((one) => (one.id === saved.id ? saved : one));
  }
  let saving = Promise.resolve();
  /** Save what is waiting. If that fails, the edit waits again under anything typed since. */
  function flush() {
    clearTimeout(saveTimer);
    saving = saving.catch(() => {}).then(async () => {
      if (!unsaved) return;
      const { id, body } = unsaved;
      unsaved = null;
      try { await save(items().find((item) => item.id === id), body); } catch (error) {
        unsaved = { id, body: merged(body, unsaved?.body ?? {}) };
        throw error;
      }
      hush(); // an older "not saved yet" is no longer true
      const hint = $('#saved');
      if (hint) hint.textContent = 'Saved.';
    });
    return saving;
  }

  addEventListener('pagehide', () => { if (unsaved) flush().catch(() => {}); });
  return { view, settle, reveal, land, stop };
})();

openPage();
