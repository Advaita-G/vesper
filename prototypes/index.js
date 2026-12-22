import { createTide } from './tide.js';

const $ = (selector, root = document) => root.querySelector(selector);
const main = $('#main');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const phone = matchMedia('(max-width: 820px)');

/** Build elements without innerHTML, so text from a job post can never become code. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

// ---------- The tide ----------

const sea = { line: -0.4, from: -0.4, to: -0.4, dawn: 0, dawnFrom: 0, dawnTo: 0, movedAt: -9999, sparks: [], base: 40 };
const NIGHT = [0.043, 0.035, 0.125];
const MORNING = [0.98, 0.972, 0.953];
const ease = (t) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 4;

/** place: "full", "column" (right of the reading column), "edge" (a thin band at the far side). */
function lineFor(place) {
  const w = innerWidth;
  const h = innerHeight;
  if (place === 'full') return -0.26;
  if (place === 'above') return h / w + 0.45;
  if (phone.matches) return (h - 200) / w + 0.17;
  if (place === 'edge') return w / h + 0.07;
  return Math.min(w / h - 0.2, (64 + 620 + 40) / h + 0.27 + answered() * 0.3);
}

/** Every saved answer pulls the water back a little (0 to 1). */
const answered = () => (document.body.dataset.screen === 'questions' && questionScreen.total ? 1 - questionScreen.left / questionScreen.total : 0.25);

function moveSea(place, morning) {
  const now = performance.now();
  Object.assign(sea, { from: sea.line, to: lineFor(place), dawnFrom: sea.dawn, dawnTo: morning ? 1 : 0, movedAt: now, place, morning });
  document.body.dataset.light = morning ? 'morning' : 'night';
  document.documentElement.dataset.light = document.body.dataset.light;
}

/** One saved agent step lights the water, at the height of its own sentence. */
function lightWater(strength = 1, words = $('h1', main)) {
  const now = performance.now();
  if (sea.sparks[0] && now - sea.sparks[0][2] < 1400) return;
  const wide = innerWidth / innerHeight;
  const x = phone.matches ? sea.to + 0.12 : sea.to + 0.12 + Math.random() * Math.min(0.25, Math.max(0.1, wide - sea.to - 0.2));
  const box = words?.getBoundingClientRect() ?? { left: 0, top: 0, width: innerWidth, height: innerHeight };
  const y = phone.matches ? (box.left + box.width / 2) / innerWidth : 1 - (box.top + box.height / 2) / innerHeight;
  sea.sparks = [[x, Math.min(0.95, Math.max(0.05, y)), now, strength * 0.6], ...sea.sparks].slice(0, 6);
}

function startSea() {
  const canvas = $('#tide');
  let draw = null;
  try { draw = createTide(canvas); } catch { draw = null; } // the page works without the picture
  if (!draw) return;
  let last = 0;
  const size = () => {
    const scale = Math.min(devicePixelRatio, phone.matches ? 1.5 : 1.25);
    canvas.width = Math.round(innerWidth * scale);
    canvas.height = Math.round(innerHeight * scale);
    if (sea.place) { sea.to = lineFor(sea.place); sea.line = sea.to; sea.from = sea.to; }
    last = 0;
  };
  const frame = (now) => {
    requestAnimationFrame(frame);
    if (document.hidden || now - last < 30) return;
    if (still.matches && last && now - sea.movedAt > 200) return;
    last = now;
    const t = still.matches ? 1 : ease((now - sea.movedAt) / 2600);
    sea.line = sea.from + (sea.to - sea.from) * t;
    sea.dawn = sea.dawnFrom + (sea.dawnTo - sea.dawnFrom) * t;
    const sand = NIGHT.map((value, i) => value + (MORNING[i] - value) * sea.dawn);
    const sparks = sea.sparks.map(([x, y, at, s]) => [x, y, (now - at) / 1000, s]).filter((spark) => spark[2] < 9);
    draw({ time: sea.base + (still.matches ? 0 : now / 1000), line: sea.line, dawn: sea.dawn, tall: phone.matches, sparks, sand });
  };
  addEventListener('resize', size);
  size();
  requestAnimationFrame(frame);
}

// ---------- Talking to Vesper ----------

async function api(method, address, body, options = {}) {
  const isFile = body instanceof Blob;
  const headers = body ? { 'content-type': isFile ? 'application/pdf' : 'application/json' } : {};
  const reply = await fetch(address, { ...options, method, headers, body: isFile ? body : body && JSON.stringify(body) });
  const data = await reply.json().catch(() => ({}));
  if (!reply.ok) throw Object.assign(new Error(data.error?.message ?? 'Vesper did not answer. Try again.'), { code: data.error?.code });
  return data;
}

let noticeTimer;
function say(text) {
  const notice = $('#notice');
  notice.textContent = text;
  notice.classList.add('show');
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice.classList.remove('show'), 4200);
}

/** Run a button's work once, and show any problem in plain words. */
const doing = (work) => async (event) => {
  const button = event?.currentTarget;
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try { await work(event); } catch (error) { say(error.message); } finally { if (button) button.disabled = false; }
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const go = (address) => { if (location.hash === address) route(); else location.hash = address; };

function show(screen, { sea: place, morning = false }, ...children) {
  document.body.dataset.screen = screen;
  document.body.classList.remove('sea-stays');
  moveSea(place, morning);
  main.replaceChildren(...children);
  scrollTo(0, 0);
}

// ---------- Start ----------

async function readResume(file) {
  if (!file) return;
  const lead = $('.start .lead');
  const button = $('.start .main-action');
  if (button) button.disabled = true;
  if (lead) lead.textContent = `Reading ${file.name}. This takes about a minute.`;
  const pulse = setInterval(() => lightWater(0.8), 1500);
  try {
    const { notice } = await api('POST', '/api/resume', file);
    if (notice) say(notice);
    go('#/questions');
  } catch (error) {
    if (lead) lead.textContent = error.message;
    if (button) button.disabled = false;
  } finally {
    clearInterval(pulse);
    $('#resume').value = '';
  }
}

async function startScreen() {
  const state = await api('GET', '/api/state');
  const next = { questions: ['#/questions', 'Keep answering'], facts: ['#/facts', 'Check your facts'], ready: ['#/tonight', 'Start tonight'], running: ['#/tonight', 'Watch the night'], report: ['#/morning', "Read this morning's report"] }[state.next];
  const page = el('div', { className: 'start enter' },
    el('h1', {}, 'Apply in', el('br'), 'your sleep.'),
    el('p', { className: 'lead' }, 'Give Vesper your resume tonight. Wake up to internship applications that are ready for you to read.'),
    el('div', { className: 'actions' },
      el('button', { className: 'main-action', type: 'button', onclick: () => $('#resume').click() }, 'Upload resume'),
      next && el('a', { className: 'quiet', href: next[0], style: 'display:inline-flex;align-items:center' }, next[1])));
  page.addEventListener('dragover', (event) => { event.preventDefault(); page.classList.add('dragging'); });
  page.addEventListener('dragleave', () => page.classList.remove('dragging'));
  page.addEventListener('drop', (event) => { event.preventDefault(); page.classList.remove('dragging'); readResume(event.dataTransfer.files[0]); });
  show('start', { sea: 'full' }, page);
}

// ---------- Questions ----------

async function questionScreen() {
  const { questions } = await api('GET', '/api/questions');
  const skipped = questionScreen.skipped ??= new Set();
  const open = questions.filter((question) => !skipped.has(question.id));
  const question = open[0];
  if (!question) { skipped.clear(); questionScreen.total = 0; go('#/facts'); return; }
  questionScreen.total = Math.max(questionScreen.total ?? 0, open.length + 1);
  questionScreen.left = open.length;
  const answer = async (value) => { await api('POST', '/api/answers', { questionId: question.id, value }); lightWater(); await questionScreen(); };
  const options = question.options?.length ? question.options : question.kind === 'yesno' && ['Yes', 'No'];
  let input = null;
  const form = el('form', { onsubmit: (event) => { event.preventDefault(); const value = input?.value.trim(); if (value) doing(() => answer(value))(); else input?.focus(); } });
  if (options) form.append(el('div', { className: 'options' }, options.map((option) => el('button', { className: 'option', type: 'button', onclick: doing(() => answer(option)) }, option))));
  else { input = el('input', { className: 'field', type: 'text', autocomplete: 'off', maxLength: 1500, 'aria-label': question.text }); form.append(input); }
  form.append(el('div', { className: 'actions' },
    input && el('button', { className: 'main-action', type: 'submit' }, 'Next'),
    !question.required && el('button', { className: 'quiet', type: 'button', onclick: () => { skipped.add(question.id); questionScreen(); } }, 'Skip this one'),
    el('span', {}, open.length === 1 ? 'Last question' : `${open.length} questions left`)));
  show('questions', { sea: 'column' }, el('div', { className: 'page question enter' }, el('h1', {}, question.text), el('p', { className: 'lead' }, question.why), form));
  input?.focus({ preventScroll: true });
}

// ---------- Facts ----------

function factRow(fact) {
  const row = el('li', { className: 'fact' });
  const change = (body) => doing(async () => { const { fact: next } = await api('PATCH', `/api/facts/${fact.id}`, body); if (next.status === 'rejected') row.remove(); else row.replaceWith(factRow(next)); lightWater(0.6); });
  const read = () => row.replaceChildren(...[
    el('p', {}, fact.text),
    fact.source?.type === 'resume' && !fact.text.includes(fact.source.quote) && el('p', { className: 'source' }, `From your resume: “${fact.source.quote}”`),
    el('div', { className: 'actions' },
      el('button', { className: 'quiet', type: 'button', onclick: edit, 'aria-label': `Change: ${fact.text}` }, 'Change'))].filter(Boolean));
  function edit() {
    const input = el('textarea', { className: 'letter-field', rows: 2, value: fact.text, 'aria-label': 'Change this fact' });
    row.replaceChildren(input, el('div', { className: 'actions' }, el('button', { className: 'quiet', type: 'button', onclick: (event) => change({ action: 'edit', text: input.value })(event) }, 'Save'), el('button', { className: 'quiet', type: 'button', onclick: change({ action: 'reject' }) }, 'Never use this'), el('button', { className: 'quiet', type: 'button', onclick: () => { read(); $('button', row).focus(); } }, 'Cancel')));
    input.focus();
  }
  read();
  return row;
}

async function factScreen() {
  const { facts, ready } = await api('GET', '/api/facts');
  const kept = facts.filter((fact) => fact.status !== 'rejected');
  const proposed = kept.filter((fact) => fact.status === 'proposed');
  const confirmAll = doing(async () => { for (const fact of proposed) await api('PATCH', `/api/facts/${fact.id}`, { action: 'confirm' }); lightWater(); await factScreen(); });
  const title = proposed.length ? `Are these ${proposed.length === 1 ? 'words' : `${proposed.length} things`} true?` : 'What Vesper may say about you';
  show('facts', { sea: 'column' }, el('div', { className: 'page enter' },
    el('h1', {}, kept.length ? title : 'Vesper knows nothing about you yet'),
    el('p', { className: 'lead' }, kept.length ? proposed.length ? 'Fix anything that is wrong. Applications can only use what is on this list.' : 'Applications can only use what is on this list.' : 'Upload a resume and it will list what it found here.'),
    el('div', { className: 'actions' },
      proposed.length > 0 && el('button', { className: 'main-action', type: 'button', onclick: confirmAll }, 'All of this is true'),
      !proposed.length && ready && el('a', { className: 'main-action', href: '#/tonight' }, 'Go to tonight'),
      !kept.length && el('a', { className: 'main-action', href: '#/' }, 'Upload resume'),
      !proposed.length && kept.length > 0 && !ready && el('a', { className: 'main-action', href: '#/questions' }, 'Answer the last questions')),
    el('ul', { className: 'facts' }, [...proposed, ...kept.filter((fact) => fact.status !== 'proposed')].map(factRow))));
}

// ---------- Tonight ----------

let live = null;
const stopLive = () => { live?.close(); live = null; };

function nextSeven() {
  const at = new Date();
  at.setHours(7, 0, 0, 0);
  if (at <= new Date()) at.setDate(at.getDate() + 1);
  return at;
}

async function tonightScreen() {
  const [{ runs }, facts] = await Promise.all([api('GET', '/api/runs'), api('GET', '/api/facts')]);
  const running = runs.find((run) => ['running', 'stopping', 'starting'].includes(run.status));
  if (running) { watchNight(running); return; }
  const wake = el('input', { type: 'time', value: '07:00', required: true });
  const start = (practice) => doing(async () => {
    const [hour, minute] = wake.value.split(':').map(Number);
    const at = nextSeven();
    at.setHours(hour, minute);
    if (at <= new Date()) at.setDate(at.getDate() + 1);
    const { run } = await api('POST', '/api/runs', practice ? { practice } : { stopAt: at.toISOString(), maxModelCalls: 400 });
    watchNight(run);
  });
  const ready = facts.ready;
  show('tonight', { sea: 'column' }, el('div', { className: 'page enter' },
    el('h1', {}, ready ? 'You can go to bed now.' : 'Almost ready for tonight.'),
    el('p', { className: 'lead' }, ready ? 'Five agents find jobs, fix a real bug, write the applications and check every claim. Nothing is sent until you say yes.' : 'Vesper still needs a few answers from you.'),
    ready && el('div', { className: 'pair' }, el('label', {}, 'I wake up at', wake)),
    el('div', { className: 'actions' },
      ready ? el('button', { className: 'main-action', type: 'button', onclick: start(false) }, 'Start the night') : el('a', { className: 'main-action', href: '#/questions' }, 'Answer them'),
      ready && el('button', { className: 'quiet', type: 'button', onclick: start(true) }, 'Do a short practice first'))));
}

function watchNight(run) {
  const now = el('h1', {}, 'The night has started.');
  const count = el('p', { className: 'lead' }, 'You can close this page. The work goes on.');
  const list = el('ol', { className: 'done-list' });
  const read = new Set();
  show('tonight', { sea: 'column' }, el('div', { className: 'page' },
    el('div', { className: 'now', 'aria-live': 'polite' }, now), count,
    el('div', { className: 'actions' }, el('button', { className: 'quiet', type: 'button', onclick: doing(async () => { await api('POST', `/api/runs/${run.id}/stop`, {}); say('Vesper is stopping. Finished work is kept.'); }) }, 'Stop for tonight')), list));
  stopLive();
  live = new EventSource(`/api/runs/${run.id}/live`);
  /** A finished decision joins the list with its reason, in Vesper's own words. */
  const decided = async (caseId) => {
    if (read.has(caseId)) return;
    read.add(caseId);
    count.textContent = `${plural(read.size, 'job post')} read so far.${run.practice ? ' This is a practice night.' : ''}`;
    const { cases } = await api('GET', `/api/runs/${encodeURIComponent(run.id)}/cases`);
    const item = cases.find((one) => one.id === caseId);
    if (!item || !list.isConnected) return;
    const isNo = item.status === 'turned_down' || (item.reason && item.status !== 'picked');
    const words = isNo ? item.reason : 'This one fits. Vesper is getting it ready.';
    if (isNo && list.firstChild?.dataset.said === `${item.company} ${words}`) return;
    list.prepend(el('li', {}, el('b', {}, item.company), el('span', { className: isNo ? '' : 'yes' }, words)));
    list.firstChild.dataset.said = `${item.company} ${words}`;
    if (list.children.length > 6) list.lastChild.remove();
  };
  live.addEventListener('step', (event) => {
    const step = JSON.parse(event.data);
    now.textContent = step.text;
    if (/^Decided on/.test(step.text)) decided(step.caseId).catch(() => {}); // the headline still moves on without the reason
    lightWater(/pass|fix|ready|Checked/.test(step.text) ? 1 : 0.6);
  });
  live.addEventListener('end', () => { stopLive(); if (document.body.dataset.screen === 'tonight') go('#/morning'); });
}

// ---------- Morning ----------

const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
const inWords = (n) => NUMBERS[n] ?? String(n);
const DECIDED = { approved: 'Approved', rejected_by_person: 'You said no', sent: 'Sent' };

function finalistRow(item, runId) {
  return el('li', {}, el('a', { className: 'finalist', href: `#/application/${encodeURIComponent(runId)}/${encodeURIComponent(item.id)}` },
    el('span', { className: 'top' }, el('strong', {}, item.job.company), el('span', { className: 'go' }, DECIDED[item.status] ?? (item.status === 'needs_answer' ? 'Needs your answer' : 'Read it'))),
    el('p', {}, el('b', {}, item.job.title), item.job.location ? `, ${item.job.location}` : ''),
    el('p', {}, `${item.decision?.reasons?.[0]?.text ?? ''}.`.replace(/\.\.$/, '.')),
    item.proof?.status === 'fixed' && el('p', { className: 'fix' }, 'Vesper fixed a bug in their code')));
}

function turnedDownRow(item) {
  return el('details', { className: 'no' },
    el('summary', {}, el('b', {}, item.job.company), el('span', {}, item.reason)),
    el('div', { className: 'post' }, item.quote && el('q', {}, item.quote), item.job.url && el('a', { href: item.job.url, target: '_blank', rel: 'noreferrer' }, `${item.job.title}, the real post`)));
}

function headline({ companiesTurnedDown: no, finalists }) {
  if (no === 0) return finalists ? `${inWords(finalists)} ${finalists === 1 ? 'company' : 'companies'} made it.` : 'A quiet night.';
  return `You turned down ${plural(no, 'company', 'companies')}.`;
}

function afterwards({ finalists }) {
  if (finalists === 0) return 'Nothing was good enough for you. Nothing has been sent.';
  return `${inWords(finalists)} ${finalists === 1 ? 'is' : 'are'} worth your time. Nothing has been sent.`;
}

async function morningScreen() {
  const { runs } = await api('GET', '/api/runs');
  const run = runs.find((one) => !['running', 'stopping', 'starting'].includes(one.status)) ?? null;
  if (!run) {
    show('morning', { sea: 'column' }, el('div', { className: 'page enter' }, el('h1', {}, 'No morning yet.'), el('p', { className: 'lead' }, 'Your first report appears here after a night of work.'), el('div', { className: 'actions' }, el('a', { className: 'main-action', href: '#/tonight' }, 'Go to tonight'))));
    return;
  }
  const report = await api('GET', `/api/runs/${encodeURIComponent(run.id)}/report`);
  const unique = [...new Map(report.turnedDown.map((item) => [`${item.job.company} ${item.reason}`, item])).values()];
  const same = report.turnedDown.length - unique.length;
  const trouble = [...report.failures, ...report.withoutFix];
  const again = el('section', { className: 'again' }, el('h2', {}, 'Same time', el('br'), 'tonight?'), el('div', { className: 'actions' }, el('a', { className: 'main-action', href: '#/tonight' }, 'Set up tonight')));
  show('morning', { sea: 'column', morning: true },
    el('div', { className: 'page morning enter' },
      el('h1', {}, headline(report.totals)),
      el('p', { className: 'lead' }, afterwards(report.totals), run.practice && !run.note ? ' This was a practice night.' : ''),
      run.note && el('p', { className: 'lead' }, run.note),
      report.questions.length > 0 && el('div', { className: 'actions' }, el('a', { className: 'main-action', href: '#/questions' }, `Answer ${plural(report.questions.length, 'question')}`)),
      el('ul', { className: 'finalists' }, report.finalists.map((item) => finalistRow(item, run.id))),
      unique.length > 0 && el('section', { className: 'section' }, el('h2', {}, 'The ones you let down gently'), el('p', { className: 'lead' }, `Open one to see the line in their post that did it.${same > 0 ? ` ${plural(same, 'more post')} had the same problem.` : ''}`), el('div', { className: 'noes' }, unique.map(turnedDownRow))),
      trouble.length > 0 && el('section', { className: 'section' }, el('h2', {}, 'What Vesper got wrong'), el('ul', { className: 'trouble' }, trouble.map((item) => el('li', {}, el('b', {}, `${item.company}. `), item.reason))))),
    again);
  // The tide comes back in when the reader reaches the end of the morning.
  let isIn = false;
  new IntersectionObserver(([entry]) => {
    if (!again.isConnected || entry.isIntersecting === isIn) return;
    isIn = entry.isIntersecting;
    if (phone.matches) {
      // On a phone the sea scrolled away with the top of the page. It comes back from above.
      document.body.classList.toggle('sea-stays', isIn);
      sea.line = lineFor(isIn ? 'above' : 'column');
    }
    moveSea(isIn ? 'full' : 'column', !isIn);
  }, { threshold: 0.45 }).observe(again);
}

// ---------- One application ----------

const grow = (area) => { area.style.height = 'auto'; area.style.height = `${area.scrollHeight + 4}px`; };

function writing({ label, value, name, long = false }) {
  const field = el(long ? 'textarea' : 'input', { className: 'letter-field', value: value ?? '', name, id: `f-${name}`, rows: long ? 2 : null });
  if (long) { field.addEventListener('input', () => grow(field)); requestAnimationFrame(() => grow(field)); }
  return [el('label', { className: 'words', htmlFor: `f-${name}` }, label), field];
}

function codeView(diff) {
  const pre = el('pre', { tabIndex: 0 });
  for (const row of diff.split('\n')) pre.append(el('span', { className: row.startsWith('+') ? 'plus' : row.startsWith('-') ? 'minus' : '' }, `${row}\n`));
  return el('details', { className: 'code' }, el('summary', {}, 'See the exact change'), pre);
}

function proofView(proof) {
  if (!proof) return null;
  if (proof.status !== 'fixed') return el('section', {}, el('h2', {}, 'No bug fix this time'), el('p', {}, proof.reason));
  return el('section', { className: 'proof' }, el('h2', {}, 'The bug Vesper fixed'), el('p', {}, el('b', {}, `${proof.title}. `), proof.impact), el('ol', {}, proof.checks.map((check) => el('li', {}, check.detail))), proof.diff && codeView(proof.diff));
}

async function applicationScreen(runId, id) {
  let { case: item } = await api('GET', `/api/runs/${encodeURIComponent(runId)}/cases/${encodeURIComponent(id)}`);
  const page = el('div', { className: 'page application enter' });
  const send = (action, body = {}) => api('POST', `/api/cases/${encodeURIComponent(id)}/${action}`, { runId, ...body });
  const isDecided = () => ['approved', 'rejected_by_person'].includes(item.status);
  const bar = el('div', { className: 'decide' });
  const warning = el('section', { className: 'check-first', hidden: true });
  const form = el('form', { onsubmit: (event) => event.preventDefault() });
  const values = () => { const data = new FormData(form); return { email: { to: data.get('to').trim() || null, subject: data.get('subject'), body: data.get('body').replace(/\r\n/g, '\n') }, answers: item.answers.map(({ field }) => ({ field, value: data.get(`a-${field}`) })) }; };
  const isEdited = () => { const now = values(); return (now.email.to ?? '') !== (item.email.to ?? '') || now.email.subject !== item.email.subject || now.email.body !== item.email.body || now.answers.some(({ value }, i) => value !== item.answers[i].value); };
  let saving = Promise.resolve();
  /** Saves run one after another, because each one needs the version the last one made. */
  const save = ({ isTyping = false } = {}) => {
    const work = async () => {
      if (isDecided() || !isEdited()) return;
      const next = values();
      if (isTyping && !$('#f-to', form).checkValidity()) next.email.to = item.email.to; // half an address is not a mistake yet
      ({ case: item } = await api('PATCH', `/api/cases/${encodeURIComponent(id)}/draft`, { runId, version: item.version, ...next }, { keepalive: true }));
      if (isTyping && !isEdited() && page.isConnected) { drawBar(); $('p', bar).textContent = 'Your changes are saved.'; }
    };
    saving = saving.catch(() => {}).then(work);
    return saving;
  };
  let typing;
  form.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => save({ isTyping: true }).catch((error) => say(error.message)), 600); });
  leaving = () => { clearTimeout(typing); return save({ isTyping: true }); };
  /** The pressed button is replaced, so the keyboard moves to the next useful one. */
  const decide = async (work) => { await work(); drawBar(); $('button:last-of-type', bar).focus({ preventScroll: true }); };
  /** Problems name single words and whole sentences. A person needs each sentence once. */
  const linesToCheck = () => {
    const texts = [...new Set(item.problems.map(({ text, why }) => text || why))];
    return texts.filter((text) => !texts.some((other) => other !== text && other.includes(text)));
  };
  function drawProblems() {
    warning.hidden = item.problems.length === 0;
    warning.replaceChildren(el('h2', {}, 'Check these first'), el('p', {}, 'Vesper could not find these in your facts. Change them, or approve only if they are true.'), el('ul', { style: 'margin-top:16px' }, linesToCheck().map((text) => el('li', {}, el('q', {}, text)))));
  }
  function drawBar() {
    for (const field of form.elements) field.readOnly = isDecided();
    if (isDecided()) {
      bar.replaceChildren(el('p', { role: 'status' }, item.status === 'approved' ? 'Approved. It has not been sent yet.' : `You said no to ${item.job.company}.`),
        el('button', { className: 'quiet', type: 'button', onclick: doing(() => decide(async () => { ({ case: item } = await send('undo')); })) }, 'Undo'),
        el('a', { className: 'main-action', href: '#/morning' }, 'Back to the report'));
      return;
    }
    drawProblems();
    bar.replaceChildren(el('p', { className: item.problems.length ? '' : 'hint' }, item.problems.length ? `${plural(linesToCheck().length, 'line')} to check first.` : 'Read it first. You can change any word.'),
      el('button', { className: 'quiet', type: 'button', onclick: doing(() => decide(async () => { await save({ isTyping: true }); ({ case: item } = await send('reject')); })) }, 'Not this one'),
      el('button', { className: 'main-action', type: 'button', onclick: doing(async () => { await save(); if (item.problems.length && !bar.dataset.warned) { bar.dataset.warned = '1'; await decide(async () => {}); warning.scrollIntoView({ block: 'center', behavior: still.matches ? 'auto' : 'smooth' }); return; } ({ case: item } = await send('approve', { version: item.version, acceptProblems: item.problems.length > 0 })); lightWater(1.4, bar); await decide(async () => {}); }) }, bar.dataset.warned ? 'Approve anyway' : 'Approve'));
  }
  if (item.email) form.append(
    ...writing({ label: 'To', value: item.email.to, name: 'to' }), ...writing({ label: 'Subject', value: item.email.subject, name: 'subject' }), ...writing({ label: 'Email', value: item.email.body, name: 'body', long: true }),
    el('h2', { style: 'margin-top:56px' }, 'Answers for their form'), ...item.answers.flatMap(({ field, label, value }) => writing({ label, value, name: `a-${field}`, long: true })));
  const to = $('#f-to', form);
  if (to) {
    to.type = 'email';
    if (!item.email.to) to.after(el('p', { className: 'under' }, 'They do not publish an email address, so this one goes through their form. ', item.job.applyUrl && el('a', { href: item.job.applyUrl, target: '_blank', rel: 'noreferrer' }, 'Open their form')));
  }
  page.append(el('h1', {}, item.job.company), el('p', { className: 'lead' }, `${item.job.title}, ${item.job.location}. `, item.job.url && el('a', { href: item.job.url, target: '_blank', rel: 'noreferrer' }, 'See the post')),
    el('div', { className: 'halves' }, el('div', {}, warning, el('h2', {}, 'The email'), form),
      el('aside', {}, proofView(item.proof), el('section', { className: 'why' }, el('h2', {}, 'Why it fits'), el('ul', {}, (item.decision?.reasons ?? []).map((reason) => el('li', {}, reason.text, reason.quote && el('q', {}, reason.quote))))))), bar);
  show('application', { sea: 'edge', morning: true }, page);
  drawBar();
}

// ---------- Moving between screens ----------

const SCREENS = { '': startScreen, questions: questionScreen, facts: factScreen, tonight: tonightScreen, morning: morningScreen, application: applicationScreen };

/** Work the open screen must finish before it closes, such as saving a letter. */
let leaving = null;

async function route() {
  stopLive();
  const finish = leaving;
  leaving = null;
  try { await finish?.(); } catch (error) { say(`Your last change was not saved. ${error.message}`); }
  const [name = '', ...rest] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  for (const link of document.querySelectorAll('nav a')) { if (link.hash === `#/${name === 'application' ? 'morning' : name}`) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); }
  try {
    await (SCREENS[name] ?? startScreen)(...rest);
  } catch (error) {
    show('problem', { sea: 'column' }, el('div', { className: 'page' }, el('h1', {}, 'That did not work.'), el('p', { className: 'lead' }, error.message), el('div', { className: 'actions' }, el('button', { className: 'main-action', type: 'button', onclick: route }, 'Try again'))));
  }
}

$('#resume').addEventListener('change', (event) => readResume(event.target.files[0]));
addEventListener('pagehide', () => { leaving?.(); });
addEventListener('hashchange', () => { route().then(() => main.focus({ preventScroll: true })); });
startSea();
route();
