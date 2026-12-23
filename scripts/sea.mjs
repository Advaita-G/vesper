// Build the high-resolution surf once. The site only needs to animate its currents.
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

function paint() {
  const canvas = document.createElement('canvas');
  const w = canvas.width = 2800, h = canvas.height = 1800;
  const ctx = canvas.getContext('2d');
  const frame = ctx.createImageData(w, h);
  let seed = 1127;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const field = Float32Array.from({ length: 65536 }, () => random() * 2 - 1);
  const at = (x, y) => field[(x & 255) + ((y & 255) << 8)];
  const mix = (a,b,t) => a + t*(b-a);
  const clamp = x => Math.max(0, Math.min(1,x));
  const smooth = x => x*x*(3-2*x);
  function noise(x, y) {
    const i = Math.floor(x), j = Math.floor(y);
    const u = smooth(x-i), v = smooth(y-j);
    return mix(mix(at(i,j),at(i+1,j),u),mix(at(i,j+1),at(i+1,j+1),u),v);
  }
  function sea(x, y, n) {
    let z = 0, amp = .55;
    for (let i = 0; i < n; i++) {
      z += noise(x, y) * amp;
      const prev = x;
      x = 1.77*x + 1.08*y + 2.4;
      y = 1.77*y - 1.08*prev + 1.6;
      amp *= .55;
    }
    return z;
  }
  const { abs, sin, exp, pow } = Math;
  for (let row = 0; row < h; row++) {
    const y = row/h;
    const front = .965 - .19*y - .61*y*y*y + .035*sin(10*y+1) + .03*sin(17*y-2);
    for (let col = 0; col < w; col++) {
      const x = col/w, i = (row*w+col)*4;
      const a = sea(x*5,y*4,7), b = sea(x*6+3,y*5-1,7);
      const u = x + a*.095, v = y + b*.09;
      const current = sea(u*11, v*8,7);
      const edge = x-front + .095*a + .056*current;
      const swell = sea(u*29+current*1.6,v*17+a,6);
      const fine = sea(x*140+swell*4,y*92+current*4,5);
      const d = edge + swell*.018 + fine*.009;
      const water = sea(x*41+a*4+b, y*72+b*4,6);
      const light = .7+.4*b+.36*current+.24*water;
      const bands = exp(-abs(d+.08)*5.2) * light;
      const lip = exp(-abs(d)*15) * (1.25+current*.7);
      // Joined drops, not random dots: single bright pixels look like grain when the water moves.
      const spray = .5+.5*sea(x*430+fine*3,y*280+swell*3,4), grains = .5+.5*sea(x*610+7,y*400+fine*2,3);
      const foam = clamp(.94-abs(d)*31+fine*.91+swell*.65+(spray-.5)*.6);
      const veins = pow(1-abs(swell+.19*fine),12);
      const froth = clamp(.34+swell+.26*current+fine*.54) * exp(-abs(d-.046)*9);
      const fizz = (veins*.85+pow(spray,8)*1.7+grains*.6)*froth;
      const glint = pow(clamp((water+fine*.44)*1.54),5);
      const white = clamp(foam + fizz + glint*(.07+bands) + pow(grains,38)*lip*.46);
      const turquoise = bands*(.48+.27*swell+.22*water)+lip*.41+froth*.38;
      const blue = exp(-abs(d+.22)*3.1)*(.74+a*.4+current*.26+water*.23) + .19 * (a+b+water);
      const violet = exp(-abs(x-.34)*4-abs(y-1)*3)*(.8+current*.8);
      const grain = (random()-.5)*2;
      frame.data[i] = 7 + 7*blue + 24*violet + 10*turquoise + 177*white + grain;
      frame.data[i+1] = 11 + 51*blue + 157*turquoise + 164*white + grain;
      frame.data[i+2] = 34 + 108*blue + 65*violet + 117*turquoise + 145*white + grain;
      frame.data[i+3] = 255;
    }
  }
  ctx.putImageData(frame,0,0);
  return canvas.toDataURL('image/webp', .94).split(',')[1];
}
const browser = await chromium.launch({headless:true});
try {
  const page = await browser.newPage();
  writeFileSync(new URL('../prototypes/sea.webp',import.meta.url), Buffer.from(await page.evaluate(paint),'base64'));
} finally { await browser.close(); }
