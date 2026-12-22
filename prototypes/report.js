// Sample data for the picture. The real page reads the saved run.
const R = [
  ['Company A', 'You would like an intern who is finishing a degree. Our candidate is finishing Algebra 2.'],
  ['Company B', 'You asked for two earlier internships. So internships now need internships.'],
  ['Company C', 'You need someone in the office on weekdays. So does fourth period.'],
  ['Company D', 'Your start date is in London. Our bedtime is not.'],
  ['Company E', 'Your post says fast paced four times. We got tired reading it.'],
  ['Company F', 'It is a lovely commute from Cupertino. Fourteen hours, one way.'],
  ['Company G', 'You want published research. We have a very good lab report.'],
  ['Company H', 'The role closed while we were reading it. We wish you had told us sooner.'],
  ['Company I', 'A PhD is preferred. We preferred not to.'],
];
const hero = document.getElementById('hero');
const pile = document.getElementById('pile');
const variant = new URLSearchParams(location.search).get('v') || 'b';
let seed = 11;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

function grain() {
  const c = document.createElement('canvas'); c.width = c.height = 220;
  const g = c.getContext('2d'); const d = g.createImageData(220, 220);
  for (let i = 0; i < d.data.length; i += 4) { const v = 240 + rnd() * 15; d.data[i] = v; d.data[i + 1] = v - 1; d.data[i + 2] = v - 3; d.data[i + 3] = 255; }
  g.putImageData(d, 0, 0);
  document.documentElement.style.setProperty('--grain', `url(${c.toDataURL()})`);
}

const spots = {
  a: (W) => ({ w: Math.max(190, W * 0.185), cx: 0.74, cy: 0.36, sx: 0.36, sy: 0.52, lit: [[0.46, 0.06, -7], [0.635, 0.2, 4], [0.81, 0.05, -3]] }),
  b: (W) => ({ w: Math.max(200, W * 0.2), cx: 0.84, cy: 0.5, sx: 0.24, sy: 0.62, lit: [[0.515, 0.13, -9], [0.655, 0.38, 5], [0.765, 0.07, -2]] }),
  c: (W) => ({ w: Math.max(210, W * 0.235), cx: 0.72, cy: 0.52, sx: 0.42, sy: 0.7, lit: [[0.6, 0.2, 3]] }),
};
const FINAL = [
  ['Steel', 'Software Engineer Intern, Summer 2027', 'Your application is ready to read.'],
  ['Exa', 'Software Engineer, Intern', 'We found a bug in your CSV import. The fix and its test are attached.'],
  ['Modal', 'ML Research Intern', 'Your application is ready to read.'],
];

function make(lines, s, x, y, r, final) {
  const b = document.createElement(final ? 'button' : 'div'), sheet = document.createElement('span');
  b.className = final ? 'letter final' : 'letter'; sheet.className = 'sheet'; b.append(sheet);
  b.style.cssText = `--w:${s.w}px;--x:${x}px;--y:${y}px;--r:${r}deg`;
  lines.forEach((t, i) => { const e = document.createElement(i ? 'span' : 'b'); e.textContent = t; sheet.append(e); });
  pile.append(b);
}

function lay() {
  pile.replaceChildren(); seed = 11;
  const W = hero.clientWidth, H = hero.clientHeight, phone = W < 700;
  const s = phone ? { w: W * 0.46, cx: 0.55, cy: 0.16, sx: 0.62, sy: 0.36, lit: [[0.04, 0.1, -7], [0.33, 0.2, 4], [0.58, 0.07, -4]] } : spots[variant](W);
  for (let i = 0; i < 41; i += 1) {
    const a = i * 2.39996, q = Math.sqrt((i + 0.5) / 41), [name, joke] = R[i % R.length];
    make([`Dear ${name},`, 'Thank you for your interest in our candidate.', joke, 'We wish you well in your search.'], s,
      (s.cx + Math.cos(a) * q * s.sx) * W - s.w / 2, (s.cy + Math.sin(a) * q * s.sy) * H - s.w * 0.62, rnd() * 64 - 32);
  }
  const lit = s.lit.length === 1 ? [FINAL[1]] : FINAL;
  lit.forEach((f, i) => make(f, s, s.lit[i][0] * W, s.lit[i][1] * H, s.lit[i][2], true));
  paint(W, H, phone);
}

function desk(W, H, k) {
  const c = document.getElementById('desk'); c.width = W * k; c.height = H * k;
  const d = c.getContext('2d'); d.scale(k, k); d.fillStyle = '#12243d'; d.fillRect(0, 0, W, H);
  for (let y = 0; y < H; y += 1.5) {
    d.strokeStyle = `rgba(${rnd() > 0.5 ? '120,160,210' : '2,8,20'},${rnd() * 0.055})`;
    d.beginPath(); d.moveTo(0, y); d.bezierCurveTo(W * 0.3, y + Math.sin(y * 0.012) * 9, W * 0.7, y - Math.sin(y * 0.009) * 8, W, y + rnd() * 2); d.stroke();
  }
}

/** White where the window light lands: four slanted panes, with leaf shadows in them. */
function panes(W, H, phone) {
  const m = document.createElement('canvas'); m.width = W; m.height = H; const n = m.getContext('2d');
  const left = { a: 0.4, b: 0.47, c: 0.5 }[variant];
  const ox = W * (phone ? -0.08 : left), pw = W * (phone ? 0.5 : 0.235), ph = H * (phone ? 0.28 : 0.43);
  n.filter = `blur(${Math.round(W * 0.0065) + 2}px)`; n.fillStyle = '#fff';
  for (let i = 0; i < 2; i += 1) for (let j = 0; j < 2; j += 1) {
    const x = ox + i * (pw + W * 0.016), y = H * -0.12 + j * (ph + H * 0.03) + i * 14, t = y * 0.32, u = (y + ph) * 0.32;
    n.beginPath(); n.moveTo(x + t, y); n.lineTo(x + pw + t, y + 34); n.lineTo(x + pw + u, y + ph + 34); n.lineTo(x + u, y + ph); n.fill();
  }
  return { m, ox, pw };
}

function paint(W, H, phone) {
  const k = Math.min(2, devicePixelRatio || 1); desk(W, H, k);
  const c = document.getElementById('light'); c.width = W * k; c.height = H * k;
  const g = c.getContext('2d'), { m, ox, pw } = panes(W, H, phone); g.scale(k, k);
  g.fillStyle = 'rgba(10,27,60,.76)'; g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'destination-out'; g.drawImage(m, 0, 0, W, H);
  const q = document.createElement('canvas'); q.width = W; q.height = H; const w = q.getContext('2d');
  w.drawImage(m, 0, 0); w.globalCompositeOperation = 'source-in';
  const l = w.createLinearGradient(ox, 0, ox + pw * 2.6, H); l.addColorStop(0, 'rgba(255,205,140,.16)'); l.addColorStop(1, 'rgba(255,170,95,.24)');
  w.fillStyle = l; w.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'source-over'; g.drawImage(q, 0, 0, W, H);
  const e = phone ? g.createLinearGradient(0, H * 0.42, 0, H * 0.72) : g.createRadialGradient(W * 0.1, H * 1.02, 40, W * 0.1, H * 1.02, W * 0.62);
  e.addColorStop(0, phone ? 'rgba(8,18,36,0)' : 'rgba(8,18,36,.97)');
  if (!phone) e.addColorStop(0.6, 'rgba(8,18,36,.82)');
  e.addColorStop(1, phone ? 'rgba(8,18,36,.95)' : 'rgba(8,18,36,0)');
  g.fillStyle = e; g.fillRect(0, 0, W, H);
  if (phone) { const t = g.createLinearGradient(0, 0, 0, 110); t.addColorStop(0, 'rgba(8,18,36,.92)'); t.addColorStop(1, 'rgba(8,18,36,0)'); g.fillStyle = t; g.fillRect(0, 0, W, 110); }
}
grain(); lay(); addEventListener('resize', lay);
