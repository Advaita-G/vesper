import { createTide } from './tide.js';

const $ = (selector, root = document) => root.querySelector(selector);
const main = $('#main');
const still = matchMedia('(prefers-reduced-motion: reduce)');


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

const lightWater = createTide($('#tide'), still);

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

function show(screen, { morning = false }, ...children) {
  document.body.dataset.screen = screen;
  document.documentElement.dataset.light = document.body.dataset.light = morning ? 'morning' : 'night';
  main.replaceChildren(...children);
  scrollTo(0, 0);
}

// ---------- Start ----------

async function readResume(file) {
  if (!file) return;
  const lead = $('.start .lead');
  const button = $('.start .upload, [data-screen=facts] .main-action');
  if (button) button.disabled = true;
  if (lead) lead.textContent = `Reading ${file.name}. This takes about a minute.`;
  if (button) button.textContent = 'Reading PDF…';
  try {
    const { notice } = await api('POST', '/api/resume', file);
    factScreen.notice = notice;
    questionScreen.skipped?.clear();
    go('#/facts');
  } catch (error) {
    if (lead?.isConnected) lead.textContent = error.message; else say(error.message);
    if (button) { button.disabled = false; button.textContent = 'Choose another PDF'; }
  } finally {
    $('#resume').value = '';
  }
}

async function startScreen() {
  const state = await api('GET', '/api/state');
  const actions = {
    questions: ['#/questions', 'Continue setup'], facts: ['#/facts', 'Check your facts'],
    ready: ['#/tonight', 'Set up tonight'], running: ['#/tonight', 'Watch the night'],
    report: ['#/morning', 'Morning report'],
  };
  const next = actions[state.counts.facts.proposed && state.next === 'questions' ? 'facts' : state.next];
  const upload = el('button', { className: next ? 'quiet upload' : 'main-action upload', type: 'button', onclick: () => $('#resume').click() },
    el('span', { className: 'upload-icon', 'aria-hidden': 'true' }, '↑'), next ? 'Update résumé' : 'Upload résumé');
  const page = el('section', { className: 'start enter' },
    el('h1', {}, 'Apply in', el('br'), 'your sleep.'),
    el('p', { className: 'lead', role: 'status' }, 'Vesper finds internships and drafts applications overnight. You decide what goes out.'),
    el('div', { className: 'actions' },
      next && el('a', { className: 'main-action', href: next[0] }, next[1] + ' →'),
      state.next !== 'running' && upload),
    el('a', { className: 'down', href: '#/morning', 'aria-label': 'Scroll to morning report',
      onclick: e => { e.preventDefault(); $('.day').focus({ preventScroll: true }); $('.day').scrollIntoView({ behavior: still.matches ? 'instant' : 'smooth' }); } }, '↓'));
  if (state.next !== 'running') {
    page.addEventListener('dragover', (e) => { e.preventDefault(); page.classList.add('dragging'); });
    page.addEventListener('dragleave', () => page.classList.remove('dragging'));
    page.addEventListener('drop', (e) => { e.preventDefault(); page.classList.remove('dragging'); if (!upload.disabled) readResume(e.dataTransfer.files[0]); });
  }
  const day = el('div', { className: 'day', 'data-light': 'morning', tabIndex: -1 });
  show('start', {}, page, day);
  try { day.append(await inbox()); }
  catch (error) { day.append(el('a', { className: 'next-night', href: '#/morning' }, error.message + ' Open reports →')); }
}

// ---------- Questions ----------

const steps = [
  ['Your background', ['q_contact','q_grade','q_age','q_country','q_sponsorship']],
  ['Where and when?', ['q_location','q_remote','q_dates','q_hours']],
  ['Your ideal internship', ['q_fields','q_paid','q_proud']],
  ['Anything else?', ['q_fields_refused','q_links','q_never_mention']],
];

async function questionScreen(runId) {
  const { questions } = await api('GET', runId ? '/api/runs/' + encodeURIComponent(runId) + '/report' : '/api/questions');
  const skipped = questionScreen.skipped ??= new Set();
  const open = questions.filter(q => runId || !skipped.has(q.id));
  if (!open.length) {
    skipped.clear();
    go(runId ? reportLink(runId) : '#/facts');
    return;
  }
  const step = steps.findIndex(([, ids]) => open.some(q => ids.includes(q.id)));
  const group = step < 0 ? open.slice(0, 4) : open.filter(q => steps[step][1].includes(q.id));
  const heading = step < 0 ? runId ? 'Questions from the night' : 'A few details' : steps[step][0];
  const form = el('form', { className: 'preferences' });
  const fields = group.map(q => {
    const options = q.options?.length ? q.options : q.kind === 'yesno' ? ['Yes','No'] : [];
    const required = !!runId || q.required;
    const props = { id: q.id, name: q.id, required };
    const input = options.length
      ? el('select', { ...props, multiple: q.kind === 'multi' },
          q.kind !== 'multi' && el('option', { value: '' }, 'Choose an answer'),
          options.map(value => el('option', { value }, value)))
      : el('input', { ...props, type: q.id === 'q_contact' ? 'email' : 'text', maxLength: 1500 });
    form.append(el('label', { htmlFor: q.id }, q.text, !required && el('span', {}, ' (optional)')),
      q.why && q.from !== 'core' ? el('p', { className: 'under' }, q.why) : '', input);
    return input;
  });
  const more = open.length > group.length;
  const submit = el('button', { className:'main-action', type:'submit' }, more ? 'Continue →' : runId ? 'Back to report' : 'Review profile');
  form.append(el('div', { className: 'actions' }, submit,
    step >= 0 && el('span', {}, 'Step ' + (step + 1) + ' of ' + steps.length)));
  form.addEventListener('submit', e => {
    e.preventDefault();
    if (submit.disabled) return;
    doing(async () => {
      for (const field of fields) {
        const value = field.multiple ? [...field.selectedOptions].map(o => o.value) : field.value.trim();
        if (value.length) await api('POST', '/api/answers', { questionId: field.name, value });
        else if (!field.required) skipped.add(field.name);
        else { field.focus(); throw new Error('Enter an answer to continue.'); }
      }
      lightWater();
      await questionScreen(runId);
    })({ currentTarget: submit });
  });
  show('questions', {}, el('div', { className: 'page question' }, el('h1', {}, heading), form));
  main.focus({preventScroll:true});
}

// ---------- Facts ----------

function factRow(fact) {
  const row = el('li', { className: 'fact' });
  const change = (body) => doing(async () => { await api('PATCH', `/api/facts/${fact.id}`, body); lightWater(); await factScreen(); });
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
  const confirmAll = doing(async () => { for (const fact of proposed) await api('PATCH', `/api/facts/${fact.id}`, { action: 'confirm' }); factScreen.notice = null; lightWater(); go('#/questions'); });
  const title = proposed.length ? 'Check your résumé' : 'Your profile';
  show('facts', {}, el('div', { className: 'page enter' },
    el('h1', {}, kept.length ? title : 'Add your résumé'),
    factScreen.notice && el('p', { className:'under', role:'status' }, factScreen.notice),
    el('p', { className: 'lead' }, kept.length ? proposed.length ? 'Fix anything that is wrong. Applications can only use what is on this list.' : 'Applications can only use what is on this list.' : 'Upload a resume and it will list what it found here.'),
    el('div', { className: 'actions' },
      proposed.length > 0 && el('button', { className: 'main-action', type: 'button', onclick: confirmAll }, 'Confirm and continue'),
      !proposed.length && ready && el('a', { className: 'main-action', href: '#/tonight' }, 'Go to tonight'),
      !kept.length && el('button', { className: 'main-action', type:'button', onclick: () => $('#resume').click() }, 'Upload résumé'),
      !proposed.length && kept.length > 0 && !ready && el('a', { className: 'main-action', href: '#/questions' }, 'Set internship preferences')),
    el('ul', { className: 'facts' }, [...proposed, ...kept.filter((fact) => fact.status !== 'proposed')].map(factRow))));
}

// ---------- Tonight ----------

let live = null;
const stopLive = () => { live?.close(); live = null; };

async function tonightScreen() {
  const [{ runs }, facts] = await Promise.all([api('GET', '/api/runs'), api('GET', '/api/facts')]);
  const running = runs.find(working);
  if (running) { watchNight(running); return; }
  if (facts.facts.some(f => f.status === 'proposed')) { go('#/facts'); return; }
  if (!facts.ready) {
    const state = await api('GET','/api/state');
    if (state.next === 'resume') { go('#/'); return; }
  }
  const wake = el('input', { type: 'time', value: '07:00', required: true });
  const start = (practice) => doing(async () => {
    if (!practice && !wake.reportValidity()) return;
    const [hour, minute] = wake.value.split(':').map(Number);
    const at = new Date();
    at.setHours(hour, minute, 0, 0);
    if (at <= new Date()) at.setDate(at.getDate() + 1);
    const { run } = await api('POST', '/api/runs', practice ? { practice } : { stopAt: at.toISOString(), maxModelCalls: 400 });
    watchNight(run);
  });
  const ready = facts.ready;
  show('tonight', {}, el('div', { className: 'page enter' },
    el('h1', {}, ready ? 'Ready for tonight?' : 'Almost ready for tonight.'),
    el('p', { className: 'lead' }, ready ? 'Vesper will look for internships, test fixes and draft your applications until you wake up. Nothing is sent.' : 'Vesper still needs a few answers from you.'),
    ready && el('div', { className: 'pair' }, el('label', {}, 'I wake up at', wake)),
    el('div', { className: 'actions' },
      ready ? el('button', { className: 'main-action', type: 'button', onclick: start(false) }, 'Start the night') : el('a', { className: 'main-action', href: '#/questions' }, 'Answer them'),
      ready && el('button', { className: 'quiet', type: 'button', onclick: start(true) }, 'Do a short practice first'))));
}

function watchNight(run) {
  const now = el('h1', {}, 'The night has started.');
  const count = el('p', { className: 'lead' }, run.practice ? 'Practice night. You can leave this page open or come back later.' : 'You can close this page. Keep this computer awake.');
  const list = el('ol', { className: 'done-list' });
  const read = new Set();
  show('tonight', {}, el('div', { className: 'page' },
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
    lightWater();
  });
  live.addEventListener('error', () => {
    if (list.isConnected) count.textContent = 'Reconnecting to the night shift…';
  });
  live.addEventListener('end', () => { stopLive(); if (document.body.dataset.screen === 'tonight') go(reportLink(run.id)); });
}

// ---------- Morning ----------

const working = (run) => ['starting', 'running', 'stopping'].includes(run.status);
const reportLink = (id) => '#/morning/' + encodeURIComponent(id);
const caseLink = (run, item) => '#/application/' + encodeURIComponent(run.id) + '/' + encodeURIComponent(item.id);
const dateOf = (run) => {
  const when = new Date(run.endedAt ?? run.startedAt ?? '');
  if (isNaN(when)) return run.id;
  return when.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const runKind = (run) => /sample night/i.test(run.note ?? '') ? 'Sample' : run.practice ? 'Practice' : '';
const statuses = { ready: 'Review', approved: 'Approved', sent: 'Sent', rejected_by_person: 'Declined', needs_answer: 'Check answers', failed: 'Failed' };

function historyView(runs, selected) {
  const picker = el('select', { 'aria-label': 'Choose a morning report', onchange: (e) => go(e.target.value) });
  const list = el('div', { className: 'dates' }, el('h2', {}, 'Past nights'));
  for (const run of runs) {
    const active = selected.id === run.id;
    const date = dateOf(run);
    const kind = [runKind(run), run.status !== 'finished' && run.status].filter(Boolean).join(' · ');
    const href = reportLink(run.id);
    const label = [date, kind].filter(Boolean).join(' · ');
    const split = date.lastIndexOf(',');
    picker.append(el('option', { value: href, selected: active }, label));
    list.append(el('a', { href, 'aria-current': active ? 'page' : null, title: label },
      el('b', {}, split < 0 ? date : date.slice(0, split)),
      el('span', {}, [split < 0 ? '' : date.slice(split+1).trim(), kind].filter(Boolean).join(' · '))));
  }
  return el('aside', { className: 'archive' }, picker, list);
}

function fixView(run, item) {
  const { proof, job } = item;
  const csv = proof.repo === 'exa-labs/exa-js' && /2 companies.*4 records/.test(proof.impact);
  const tests = proof.checks?.find(check => check.name === 'full_suite' && check.ok);
  const rows = (count) => el('span', {}, Array.from({ length: count }, () => el('i')), count + ' rows');
  return el('a', { className: 'repair', href: caseLink(run, item)+'/proof' },
    el('div', {}, el('strong', {}, job.company + ' · Bug fixed'),
      el('p', {}, csv ? 'Two companies went into a spreadsheet. Four came out. We fixed the growth strategy.' : proof.title || proof.impact || 'View the change and its checks.'),
      el('b', {}, tests ? tests.detail + '  ·  See proof ↗' : 'See the fix ↗')),
    csv && el('div', { className: 'records', 'aria-label': 'CSV row count corrected from four to two' }, rows(4), '→', rows(2)));
}

function readReport(report) {
  const { run, totals, finalists, questions, failures, turnedDown, withoutFix } = report;
  const fixes = finalists.filter(item => item.proof?.status === 'fixed');
  const trouble = [...failures, ...withoutFix];
  const ready = finalists.filter(item => item.status === 'ready').length;
  const drafts = finalists.filter(item => item.email).length;
  const sent = totals.byStatus.sent ?? 0;
  const summary = el('div', { className: 'summary' },
    el('h1', {}, 'Morning report'),
    el('p', {}, 'Found ' + plural(totals.jobs, 'opening') + '. Ruled out ' + plural(totals.companiesTurnedDown, 'company', 'companies') +
      '. Prepared ' + plural(drafts, 'draft') + '. ' + (sent ? plural(sent,'application')+' sent.' : 'Nothing sent.')));
  const details = el('div', { className: 'report' }, summary,
    run.note && el('p', { className: 'caption' }, run.note),
    totals.damagedLogLines > 0 && el('p', { className: 'caution' }, 'Part of the night log was unreadable. Some work may be missing.'),
    run.status !== 'finished' && el('p', { className: 'caution' }, 'Night ' + run.status + '. These are partial results.'),
    questions.length > 0 && el('a', { className: 'main-action', href: '#/questions/'+encodeURIComponent(run.id) }, 'Answer ' + plural(questions.length, 'question') + ' →'),
    fixes.map(item => fixView(run,item)),
    !fixes.length && el('p', { className: 'no-fix' }, 'No verified fix this time.' + (totals.companiesTurnedDown ? ' The companies will have to settle for “we’ll keep your résumé on file.”' : '')),
    trouble.length > 0 && el('details', { className: 'results' },
      el('summary', {}, [failures.length && plural(failures.length, 'failed task'), withoutFix.length && plural(withoutFix.length, 'application')+' without a fix'].filter(Boolean).join(' · ')),
      trouble.map(item => el('p', {}, el('b', {}, (item.company || item.title || 'Application') + ' · '), item.reason))),
    el('h2', {}, ready ? plural(ready, 'draft') + ' to review' : finalists.length ? 'Applications' : totals.jobs ? 'No matches this time' : 'No openings to review'),
    finalists.map(item => el('a', { className: 'candidate', href: caseLink(run,item) },
      el('div', {}, el('strong', {}, item.job.company), el('span', {}, item.job.title)),
      el('b', {}, (statuses[item.status] ?? 'View details') + ' →'))),
    turnedDown.length > 0 && el('details', { className: 'results rejected' },
      el('summary', {}, 'Why we passed on ' + plural(turnedDown.length, 'opening')),
      turnedDown.map(item => el('details', {}, el('summary', {}, el('b', {}, item.job.company + ' · '), item.job.title),
        el('p', {}, item.reason || 'No reason recorded.'), item.quote && el('q', {}, item.quote),
        item.job.url && el('a', { href: item.job.url, target: '_blank', rel: 'noreferrer' }, 'Read the posting ↗')))),
    el('details', { className: 'results' }, el('summary', {}, 'Night details'),
      el('p', {}, 'Started ' + dateOf({ ...run, endedAt: null }) + (run.endedAt ? '. Finished ' + dateOf(run) : '') + '.'),
      run.endReason && el('p', {}, 'Reason for stopping · ' + run.endReason),
      el('p', {}, [plural(totals.restarts, 'restart'), totals.modelCalls != null && plural(totals.modelCalls, 'AI call')].filter(Boolean).join(' · '))),
    el('a', { className: 'next-night', href: '#/tonight' }, 'Set up tonight →'));
  return details;
}

async function inbox(id) {
  const { runs } = await api('GET', '/api/runs');
  const active = runs.find(working);
  const history = runs.filter(run => !working(run));
  if (active && !id && !live) {
    live = new EventSource('/api/runs/' + encodeURIComponent(active.id) + '/live');
    live.addEventListener('end', () => {
      stopLive();
      if (document.body.dataset.screen === 'morning') go(reportLink(active.id));
      else if (document.body.dataset.screen === 'start') route();
    });
  }
  const selected = id ? history.find(run => run.id === id) : history[0];
  if (!selected) {
    const state = await api('GET','/api/state');
    const fresh = state.next === 'resume';
    return el('section', { className: 'inbox empty' }, el('h1', {}, 'Morning report'),
      el('p', {}, active ? 'Vesper is still working. Your report will appear when the night ends.' : id ? 'This report is unavailable.' : 'Your first report will appear here after your first night.'),
      el('a', { className: 'main-action', href: active ? '#/tonight' : id ? '#/morning' : fresh ? '#/' : '#/tonight' },
        active ? 'Watch the night' : id ? 'All reports' : fresh ? 'Add your résumé' : 'Set up tonight'));
  }
  const report = await api('GET', '/api/runs/' + encodeURIComponent(selected.id) + '/report');
  return el('section', { className: 'inbox' }, historyView(history, selected),
    el('div', {}, active && el('a', { className: 'watch', href: '#/tonight' }, 'Another night is running. Watch progress →'), readReport(report)));
}

async function morningScreen(id) {
  show('morning', { morning: true }, await inbox(id));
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
  return el('section', { className: 'proof' }, el('h2', {}, 'The bug Vesper fixed'), el('p', {}, el('b', {}, `${proof.title}. `), proof.impact), el('ol', {}, (proof.checks ?? []).map((check) => el('li', {}, check.detail))), proof.diff && codeView(proof.diff));
}

async function applicationScreen(runId, id, section) {
  let { case: item } = await api('GET', `/api/runs/${encodeURIComponent(runId)}/cases/${encodeURIComponent(id)}`);
  const page = el('div', { className: 'page application enter' });
  const send = (action, body = {}) => api('POST', `/api/cases/${encodeURIComponent(id)}/${action}`, { runId, ...body });
  const editable = () => item.email && ['ready', 'needs_answer'].includes(item.status);
  const back = reportLink(runId);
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
      if (!editable() || (!isEdited() && (isTyping || item.status !== 'needs_answer'))) return;
      const next = values();
      if (isTyping && !$('#f-to', form).checkValidity()) next.email.to = item.email.to; // half an address is not a mistake yet
      ({ case: item } = await api('PATCH', `/api/cases/${encodeURIComponent(id)}/draft`, { runId, version: item.version, ...next }, { keepalive: true }));
      if (isTyping && !isEdited() && page.isConnected) { drawBar(); $('p', bar).textContent = 'Your changes are saved.'; }
    };
    saving = saving.catch(() => {}).then(work);
    return saving;
  };
  let typing;
  form.addEventListener('input', () => { if (bar.dataset.warned) { delete bar.dataset.warned; drawBar(); } clearTimeout(typing); typing = setTimeout(() => save({ isTyping: true }).catch((error) => say(error.message)), 600); });
  leaving = () => { clearTimeout(typing); return save({ isTyping: true }); };
  /** The pressed button is replaced, so the keyboard moves to the next useful one. */
  const decide = async (work) => { await work(); drawBar(); $('button:last-of-type', bar)?.focus({ preventScroll: true }); };
  /** Problems name single words and whole sentences. A person needs each sentence once. */
  const linesToCheck = () => {
    const texts = [...new Set(item.problems.map(({ text, why }) => text || why))];
    return texts.filter((text) => !texts.some((other) => other !== text && other.includes(text)));
  };
  function drawProblems() {
    warning.hidden = item.problems.length === 0;
    warning.replaceChildren(el('h2', {}, 'Check these first'), el('p', {}, 'Vesper could not find these in your facts. Change them, or approve only if they are true.'), el('ul', { style: 'margin-top:16px' }, linesToCheck().map((text) => el('li', {}, el('q', {}, text)))));
  }
  async function review(checkOnly) {
    clearTimeout(typing);
    await save();
    if (item.status === 'needs_answer') { go('#/questions/'+encodeURIComponent(runId)); return; }
    if (checkOnly) {
      drawBar();
      $('p', bar).textContent = 'Answers checked. Review the draft before approving.';
      return;
    }
    if (item.problems.length && bar.dataset.warned !== item.version) {
      bar.dataset.warned = item.version;
      drawBar();
      warning.scrollIntoView({ block: 'center', behavior: still.matches ? 'instant' : 'smooth' });
      return;
    }
    await decide(async () => {
      ({ case: item } = await send('approve', { version:item.version, acceptProblems:item.problems.length > 0 }));
      lightWater();
    });
  }

  function drawBar() {
    for (const field of form.elements) field.readOnly = !editable();
    if (isDecided()) {
      bar.replaceChildren(el('p', { role: 'status' }, item.status === 'approved' ? 'Approved. It has not been sent yet.' : `You said no to ${item.job.company}.`),
        el('button', { className: 'quiet', type: 'button', onclick: doing(() => decide(async () => { ({ case: item } = await send('undo')); })) }, 'Undo'),
        el('a', { className: 'main-action', href: back }, 'Back to the report'));
      return;
    }
    if (!editable()) {
      bar.replaceChildren(el('p', {}, item.reason || 'No draft is available for review.'),
        el('a', { className: 'main-action', href: item.status === 'needs_answer' ? '#/questions/'+encodeURIComponent(runId) : back }, item.status === 'needs_answer' ? 'Check answers' : 'Back to report'));
      return;
    }
    const checkOnly = item.status === 'needs_answer';
    drawProblems();
    bar.replaceChildren(el('p', { className: item.problems.length ? '' : 'hint' }, item.problems.length ? `${plural(linesToCheck().length, 'line')} to check first.` : 'Read it first. You can change any word.'),
      el('button', { className: 'quiet', type: 'button', onclick: doing(() => decide(async () => { await save({ isTyping: true }); ({ case: item } = await send('reject')); })) }, 'Not this one'),
      el('button', { className: 'main-action', type: 'button', onclick: doing(() => review(checkOnly)) },
        checkOnly ? 'Check answers' : bar.dataset.warned === item.version ? 'Approve anyway' : 'Approve'));
  }
  if (item.email) form.append(
    ...writing({ label: 'To', value: item.email.to, name: 'to' }), ...writing({ label: 'Subject', value: item.email.subject, name: 'subject' }), ...writing({ label: 'Email', value: item.email.body, name: 'body', long: true }),
    item.answers.length ? el('h2', { className: 'form-heading' }, 'Answers for their form') : '', ...item.answers.flatMap(({ field, label, value }) => writing({ label, value, name: `a-${field}`, long: true })));
  const to = $('#f-to', form);
  if (to) {
    to.type = 'email';
    const hint = el('p', { className: 'under' }, 'No recipient saved. ', item.job.applyUrl && el('a', { href: item.job.applyUrl, target: '_blank', rel: 'noreferrer' }, 'Open their form'));
    const update = () => { hint.hidden = !!to.value.trim(); };
    to.after(hint);
    to.addEventListener('input', update);
    update();
  }
  const extra = item.form?.filled?.filter(entry => !item.answers.some(answer => answer.field === entry.field)) ?? [];
  if (extra.length) form.append(el('h2', { className: 'form-heading' }, 'Other form fields'), ...extra.map(entry => el('p', {}, el('b', {}, (entry.label || entry.field) + ' · '), String(entry.value))));
  page.append(el('a', { className: 'back', href: back }, '← Morning report'), el('h1', { className: item.job.company?.length > 26 ? 'long-company' : '' }, item.job.company), el('p', { className: 'lead' }, [item.job.title,item.job.location].filter(Boolean).join(', ') + ' ', item.job.url && el('a', { href: item.job.url, target: '_blank', rel: 'noreferrer' }, 'See the post')),
    el('div', { className: 'halves' }, el('div', {}, warning, item.email && el('h2', {}, 'Email draft'), form),
      el('aside', {}, proofView(item.proof), el('section', { className: 'why' }, el('h2', {}, 'Why it fits'), el('ul', {}, (item.decision?.reasons ?? []).map((reason) => el('li', {}, reason.text, reason.quote && el('q', {}, reason.quote))))))), bar);
  show('application', { morning: true }, page);
  drawBar();
  if (section === 'proof') {
    const proof = $('.proof', page);
    if (proof) { proof.tabIndex = -1; proof.focus({ preventScroll:true }); proof.scrollIntoView({ block: 'center' }); }
  }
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
  const [name = '', ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  for (const link of document.querySelectorAll('nav a')) { if (link.hash === `#/${name === 'application' ? 'morning' : name}`) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); }
  try {
    const screen = Object.hasOwn(SCREENS, name) ? SCREENS[name] : startScreen;
    await screen(...rest.map(decodeURIComponent));
  } catch (error) {
    show('problem', {}, el('div', { className: 'page' }, el('h1', {}, 'That did not work.'), el('p', { className: 'lead' }, error.message), el('div', { className: 'actions' }, el('button', { className: 'main-action', type: 'button', onclick: route }, 'Try again'))));
  }
}

$('#resume').addEventListener('change', (event) => readResume(event.target.files[0]));
addEventListener('pagehide', () => { leaving?.(); });
addEventListener('hashchange', () => { route().then(() => main.focus({ preventScroll: true })); });
route();
