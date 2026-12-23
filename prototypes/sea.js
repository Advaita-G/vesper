// The sea behind the window. The texture comes from scripts/sea.mjs; this file moves it, lights it
// by the hour and lets the window float in it: shadow, bent waves, foam at the edge and one swell.

const VERTEX = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';

const FRAGMENT = `
precision highp float;
uniform sampler2D sea;
uniform vec2 size;      // css pixels
uniform float scale;    // canvas pixels per css pixel
uniform float time;
uniform float day;      // 0 night, .5 dawn, 1 morning
uniform float rough;    // 1 decisions wait, 0 nothing left
uniform vec4 box;       // window centre and half size
uniform float hush;     // 1 softens the brightest foam while white words float on the open water
uniform float swell;    // seconds since the last swell

float hash(vec2 v) { return fract(sin(dot(v, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 v) {
  vec2 i = floor(v), f = fract(v);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float edge(vec2 at, vec2 shift, float radius) {
  vec2 q = abs(at - box.xy - shift) - box.zw + radius;
  return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - radius;
}
vec3 water(vec2 uv) { return texture2D(sea, uv).rgb; }
float light(vec3 c) { return dot(c, vec3(.25, .55, .2)); }

void main() {
  vec2 at = vec2(gl_FragCoord.x, size.y * scale - gl_FragCoord.y) / scale;
  float d = edge(at, vec2(0.), 16.);
  vec2 away = normalize(at - box.xy + .001);

  // Cover the screen with the picture, a little larger so the current has room.
  float cover = max(size.x / 2800., size.y / 1800.) * 1.12;
  vec2 uv = (at - size * .5) / (vec2(2800., 1800.) * cover) + vec2(.5, .5);
  uv += vec2(sin(time * .11) * .012, cos(time * .09) * .01);

  // Waves crowd along the sides of the window and part around it.
  float near = exp(-max(d, 0.) / 46.);
  uv += away * near * (.007 * sin(d * .16 - time * 1.5) - .006) * step(0., d);

  // One swell leaves the window when something is really done.
  float ring = d - swell * 430.;
  float push = exp(-ring * ring / 2600.) * exp(-swell * 1.15) * step(0., d);
  uv -= away * push * .02;

  // Two copies of the current take turns, so it flows without ever sliding as one sheet.
  vec2 cell = at / 190.;
  vec2 flow = vec2(noise(cell + 3.7) - .5, noise(cell + 19.1) - .5) * vec2(1.5, .8) + vec2(-.28, .1);
  float a = fract(time * .07), b = fract(time * .07 + .5);
  float strength = .02 * (.45 + .55 * rough);
  vec3 c = mix(water(uv + flow * strength * (a - .5)), water(uv + flow * strength * (b - .5) + .003), abs(1. - 2. * a));
  float l = light(c);

  // The same water at three hours.
  vec3 night = c * vec3(.82, .86, .98);
  vec3 dawn = mix(mix(vec3(.05, .15, .31), vec3(.17, .44, .62), smoothstep(.02, .38, l)), vec3(.97, .83, .72), smoothstep(.42, .95, l));
  vec3 noon = mix(mix(vec3(.03, .56, .66), vec3(.1, .73, .79), smoothstep(.02, .3, l)), vec3(.88, .995, .975), smoothstep(.3, .95, l));
  vec3 color = day < .5 ? mix(night, dawn, smoothstep(0., .5, day)) : mix(dawn, noon, smoothstep(.5, 1., day));

  // Low light from the top right, the way it falls on the crest.
  color *= mix(.8, 1.1, smoothstep(1.25, .1, distance(at / size, vec2(.86, .1))));

  // The window's shadow lies in the water, so the waves bend its rim.
  float wobble = (l - .25) * 34. + (noise(at / 30. + time * .35) - .5) * 20.;
  float shade = 1. - smoothstep(-26., 58., edge(at, vec2(0., 24.), 22.) + wobble);
  shade *= smoothstep(-3., 1., d); // light still reaches the water behind the see-through side
  color *= mix(vec3(1.), mix(vec3(.3, .36, .5), vec3(.24, .6, .7), day), shade * mix(.82, .66, day));

  // Broken foam where the lower edge meets the water.
  float low = smoothstep(.93, 1.02, (at.y - box.y) / box.w);
  float broken = noise(at / vec2(46., 9.) + vec2(time * .2, 0.)) * .55 + noise(at / vec2(17., 4.) - vec2(time * .16, 0.)) * .3 + noise(at / 2.6) * .15;
  float reach = 4. + 20. * noise(vec2(at.x / 120., time * .13));
  float foam = smoothstep(.46, .8, broken) * (1. - smoothstep(reach * .2, reach, d)) * step(0., d) * low;
  color = mix(color, mix(vec3(.42, .82, .86), vec3(.93, 1., .99), day), foam * .55);
  color += push * mix(vec3(.06, .2, .24), vec3(.16, .17, .15), day);

  float bright = light(color);
  color *= mix(1., min(1., (.45 + .5 * (bright - .45)) / max(bright, .001)), hush);

  gl_FragColor = vec4(color, 1.);
}`;

const ease = (now, goal, seconds, step) => now + (goal - now) * (1 - Math.exp(-step / seconds));

export function createSea(canvas, still) {
  const goal = { day: 0, rough: 1, hush: 0 };
  const now = { ...goal };
  const controls = {
    set(change) { Object.assign(goal, change); wake(); },
    swell() { if (!still.matches) swellAt = clock; },
    follow(element) { followed = element; wake(); },
  };
  let clock = 0, swellAt = -100, last = 0, followed = null, isReady = false, isAsleep = true;
  let drawn = '';
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
  let at = {}; // where the shader keeps each value

  const shader = (type, source) => {
    const made = gl.createShader(type);
    gl.shaderSource(made, source);
    gl.compileShader(made);
    if (!gl.getShaderParameter(made, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(made));
    return made;
  };
  function prepare() {
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(gl.getAttribLocation(program, 'p'), 2, gl.FLOAT, false, 0, 0);
    at = Object.fromEntries(['size', 'scale', 'time', 'day', 'rough', 'box', 'hush', 'swell'].map((name) => [name, gl.getUniformLocation(program, name)]));
  }

  function resize() {
    const scale = Math.min(1.5, devicePixelRatio, 1900 / innerWidth);
    canvas.width = Math.round(innerWidth * scale);
    canvas.height = Math.round(innerHeight * scale);
    drawn = '';
    wake();
  }

  function draw() {
    const box = followed?.getBoundingClientRect() ?? { x: 0, y: innerHeight * 2, width: 10, height: 10 };
    const state = [box.x, box.y, box.width, box.height, now.day, now.rough, now.hush, canvas.width].join();
    if (still.matches && state === drawn) return;
    drawn = state;
    const width = canvas.width / innerWidth;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(at.size, innerWidth, innerHeight);
    gl.uniform1f(at.scale, width);
    gl.uniform1f(at.time, clock + 12);
    gl.uniform1f(at.day, now.day);
    gl.uniform1f(at.rough, now.rough);
    gl.uniform1f(at.hush, now.hush);
    gl.uniform4f(at.box, box.x + box.width / 2, box.y + box.height / 2, box.width / 2, box.height / 2);
    gl.uniform1f(at.swell, clock - swellAt);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function frame(time) {
    if (document.hidden || !isReady) { isAsleep = true; return; }
    requestAnimationFrame(frame);
    const step = Math.min(.05, (time - last) / 1000);
    if (step < .014) return;
    last = time;
    if (still.matches) Object.assign(now, goal);
    else {
      clock += step;
      now.day = ease(now.day, goal.day, .55, step);
      now.rough = ease(now.rough, goal.rough, 1.2, step);
      now.hush = ease(now.hush, goal.hush, .7, step);
    }
    draw();
  }
  function wake() {
    if (!isAsleep || !isReady) return;
    isAsleep = false;
    requestAnimationFrame(frame);
  }

  function start() {
    const picture = new Image();
    picture.onload = () => {
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, picture);
      for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      isReady = true;
      Object.assign(now, goal);
      resize();
      canvas.classList.add('ready');
    };
    picture.src = 'sea.webp';
    addEventListener('resize', resize);
    document.addEventListener('visibilitychange', wake);
  }

  if (gl) {
    prepare();
    start();
  } else canvas.remove(); // the page keeps its plain sea color
  return controls;
}
