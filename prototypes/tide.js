// The texture comes from scripts/sea.mjs. Offset the currents at different depths.
export function createTide(canvas, still) {
  const ctx = canvas.getContext('2d');
  const sea = new Image();
  let last = 0, burst = -10000, clock = 0;
  const resize = () => {
    const scale = Math.min(1.6, devicePixelRatio);
    canvas.width = Math.round(canvas.clientWidth * scale);
    canvas.height = Math.round(canvas.clientHeight * scale);
    last = 0;
  };
  const frame = now => {
    requestAnimationFrame(frame);
    if (document.hidden || !sea.naturalWidth || (last && (still.matches || now - last < 32))) return;
    if (!canvas.width || canvas.getBoundingClientRect().bottom < 0) return;
    if (last) clock += Math.min(60, now-last) * .001;
    last = now;
    const t = still.matches ? 0 : clock;
    const w = canvas.width, h = canvas.height;
    const portrait = h > w;
    const band = h < w * .42;
    const swell = Math.sin(t*.62);
    const sourceWidth = portrait ? 1940 : 2660;
    const sourceHeight = band ? Math.min(1480, 3000*h/w + 410) : 1680;
    const x = (portrait ? 380 : 70) + 36*swell;
    const y = (band ? 940-sourceHeight*.44 : 60) + 21*Math.sin(t*.49);
    const flash = still.matches ? 0 : Math.exp(-(now-burst)/1150);
    for (let row = 0; row < h; row += 3) {
      const f = row/h;
      const drift = 11*Math.sin(10*f+t*.79) + 6*Math.sin(16*f-t*.93) + 2*Math.sin(39*f+t*1.36);
      const offset = 4*Math.sin(f*14-t*.67) + 2*Math.sin(f*18+t*.89);
      const width = sourceWidth + 20*Math.sin(4*f+t*.42);
      ctx.drawImage(sea, x+drift, y+sourceHeight*f+offset, width, sourceHeight*3/h, 0,row,w,3);
    }
    ctx.globalCompositeOperation = 'screen';
    const light = ctx.createRadialGradient(w*.74,h*.51,0,w*.74,h*.51,w*.42);
    light.addColorStop(0, 'rgba(0,210,216,'+(.07+.035*swell+flash*.3)+')');
    light.addColorStop(1,'rgba(0,92,220,0)');
    ctx.fillStyle = light;
    ctx.fillRect(0,0,w,h);
    ctx.globalCompositeOperation = 'source-over';
  };
  new ResizeObserver(resize).observe(canvas);
  still.addEventListener('change',resize);
  sea.onload = () => { resize(); requestAnimationFrame(frame); };
  sea.src = 'sea.webp';
  return () => { burst = performance.now(); };
}
