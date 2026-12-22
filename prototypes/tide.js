// The tide: a living shoreline seen from above, made by a shader. No image files.
// line: where the waterline is, in screen heights from the left (on a phone: in screen widths from the bottom). dawn: 0 night, 1 morning. sparks: real agent events as [x, y, age, strength].
export const FRAGMENT = `
precision highp float;
uniform vec2 size; uniform float time, line, dawn, tall; uniform vec4 sparks[8]; uniform vec3 sand;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6. - 15.) + 10.); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
mat2 turn = mat2(.8, -.6, .6, .8);
float fbm(vec2 p) { float s = 0., a = .5; for (int i = 0; i < 5; i++) { s += a * noise(p); p = turn * p * 2.03 + 7.1; a *= .5; } return s; }
// Thin bright cell walls, the lace that sea foam makes as it breaks apart.
float lace(vec2 p) { vec2 c = floor(p), f = fract(p); float a = 9., b = 9.; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(x, y); vec2 o = vec2(hash(c + g), hash(c + g + 19.7)); o = .5 + .42 * sin(time * .35 + 6.28 * o); float d = length(g + o - f); if (d < a) { b = a; a = d; } else if (d < b) b = d; } return b - a; }
// Distance out to sea from the waterline. Below zero is dry sand.
float shore(vec2 p, float t) {
  float swell = .115 * sin(p.y * 2.3 + t * .16) + .05 * sin(p.y * 5.1 - t * .23 + 1.7);
  float rough = (fbm(vec2(p.y * 2.6, t * .07 + p.x * .5)) - .5) * .2;
  return p.x - line - swell - rough - (p.y - .5) * .28 - .022 * sin(t * .42);
}
void main() {
  vec2 p = tall > .5 ? gl_FragCoord.yx / size.x : gl_FragCoord.xy / size.y; float t = time; float d = shore(p, t);
  vec2 q = p * 2.1 + vec2(-t * .035, t * .018); vec2 warp = vec2(fbm(q), fbm(q + 5.2)); float body = fbm(q * 1.3 + warp * 1.9);
  float ripple = fbm(vec2(d * 9. + warp.x * 2.2 + t * .22, p.y * 3.4 + warp.y * 1.6)); float ridge = pow(1. - abs(ripple * 2. - 1.), 5.);
  float deep = smoothstep(0., .95, d);
  vec3 shallowN = vec3(.055, .56, .56), midN = vec3(.045, .2, .44), deepN = vec3(.052, .05, .2);
  vec3 shallowD = vec3(.5, .84, .78), midD = vec3(.13, .58, .68), deepD = vec3(.1, .33, .6);
  vec3 a = mix(shallowN, shallowD, dawn), b = mix(midN, midD, dawn), c = mix(deepN, deepD, dawn);
  vec3 water = mix(a, b, smoothstep(0., .3, d + (body - .5) * .24)); water = mix(water, c, smoothstep(.22, .95, d + (body - .5) * .5));
  water *= .72 + .62 * body; water += ridge * mix(vec3(.1, .3, .42), vec3(.36, .3, .2), dawn) * (.75 - .45 * deep);
  // Violet and coral light carried by the big slow folds.
  float fold = pow(smoothstep(.42, .86, fbm(q * .62 - warp * .9 + 3.)), 1.4); water = mix(water, mix(vec3(.45, .16, .58), vec3(1., .5, .42), dawn), clamp(fold * mix(.7, 1.25, dawn), 0., .85) * smoothstep(.04, .5, d));
  // Three breaking lines, each with torn lace behind it.
  float foam = 0., glow = 0.;
  for (int i = 0; i < 3; i++) { float k = float(i); float at = .02 + k * .2 + .03 * sin(t * .3 + k * 2.1) + (fbm(vec2(p.y * 3.2 + k * 9., t * .06)) - .5) * .13; float e = d - at; float front = smoothstep(-.006, .004, e) * exp(-max(e, 0.) * (24. + k * 8.)); float trail = smoothstep(0., .02, e) * exp(-max(e, 0.) * (9.5 + k * 3.)); vec2 bend = vec2(fbm(p * 7. + k), fbm(p * 7. + k + 31.)) - .5; vec2 w = vec2(e * 1.5, p.y) * (11. + k * 4.) + bend * 3.4; float thin = .05 + .2 * noise(p * 5. + k * 7.); float big = 1. - smoothstep(0., thin, lace(w)); float small = 1. - smoothstep(0., .16, lace(w * 2.7 + 4.)); float gaps = smoothstep(.34, .7, fbm(p * 5. + k * 3. + t * .03)); float net = max(big, small * .55) * (.45 + .55 * noise(p * 90.)); foam += (front * (.8 + .3 * noise(p * 60.)) + trail * net * gaps * .85) * (1. - k * .26); glow += exp(-abs(e) * 13.) * (1. - k * .28); }
  float bright = 0.; float threads = pow(1. - abs(fbm(p * 7. + warp * 5.) * 2. - 1.), 7.); 
  for (int i = 0; i < 8; i++) { vec4 s = sparks[i]; vec2 v = p - s.xy; v += (vec2(fbm(p * 3.4 + 2.), fbm(p * 3.4 + 9.)) - .5) * .34; v.y *= .72; float r = length(v); float ring = .03 + s.z * .1; float x = (r - ring) * 8.; float wave = exp(-x * x) + .5 * exp(-r * r * 26.) * exp(-s.z * .5); bright += s.w * wave * exp(-s.z * .36) * (.07 + 1.15 * threads + .55 * ridge + .16 * body); }
  vec3 living = mix(vec3(.16, .95, .9), vec3(1., .93, .74), dawn); water += living * glow * mix(.24, .1, dawn) * (.4 + ripple); bright = 1. - exp(-bright * 1.1); water += living * bright * .8 + vec3(.5, .42, .36) * bright * bright * .55;
  vec3 foamColor = mix(vec3(.66, .98, .98), vec3(1.), dawn); water = mix(water, foamColor, clamp(foam, 0., 1.) * mix(.86, .95, dawn));
  // Wet sand keeps a thin film of color, then dries to the page color.
  float dry0 = min(d, 0.); float wet = exp(dry0 * 34.); float grain = (hash(gl_FragCoord.xy) - .5) * .018; vec3 dry = sand + grain; vec3 film = mix(vec3(.2, .3, .5), vec3(.86, .74, .66), dawn); vec3 beach = mix(dry, film, wet * .62); beach *= 1. - .12 * exp(dry0 * 90.);
  vec3 color = mix(beach, water, smoothstep(-.0025, .0025, d)); color += grain * .7; gl_FragColor = vec4(color, 1.);
}`;

export function createTide(canvas) {
  const gl = canvas.getContext('webgl', { antialias: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const build = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const program = gl.createProgram(); gl.attachShader(program, build(gl.VERTEX_SHADER, 'attribute vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }')); gl.attachShader(program, build(gl.FRAGMENT_SHADER, FRAGMENT)); gl.linkProgram(program); gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.bindAttribLocation(program, 0, 'a'); gl.vertexAttribPointer(gl.getAttribLocation(program, 'a'), 2, gl.FLOAT, false, 0, 0);
  const places = new Map();
  const at = (name) => { if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name)); return places.get(name); };
  return ({ time, line, dawn, tall = false, sparks = [], sand }) => {
    gl.viewport(0, 0, canvas.width, canvas.height); gl.uniform2f(at('size'), canvas.width, canvas.height); gl.uniform1f(at('tall'), tall ? 1 : 0); gl.uniform1f(at('time'), time); gl.uniform1f(at('line'), line); gl.uniform1f(at('dawn'), dawn); gl.uniform3fv(at('sand'), sand);
    const list = new Float32Array(32); sparks.slice(0, 8).forEach((s, i) => list.set(s, i * 4)); gl.uniform4fv(at('sparks'), list); gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}
