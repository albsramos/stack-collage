// Draws a recipe (recipes.ts) onto a picture. One GPU shader does it for the editor's preview and for the export, so
// both show the same picture. It works in the order a camera does:
//
//   1. White balance shift and exposure, on the light itself.
//   2. Tone: the simulation's contrast, then the highlight and shadow settings. Black and white stay where they are,
//      so nothing clips that wasn't clipped already.
//   3. Colour: each family of hues is turned, muted or deepened the way the simulation does it.
//   4. A little tint in the shadows and highlights, and grain if the recipe asks for it.

import { recipe, simulation, type RecipeId } from './recipes';

const VERT = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D src;
uniform vec2 size;     // output px
uniform vec2 origin;   // where the output starts on the canvas (GL counts from the bottom)
uniform float unit;    // output px per base px (the canvas is 1080 base px wide)
uniform float amount;
uniform uint seed;
uniform vec3 gain;         // white balance and exposure
uniform vec3 tone;         // contrast, highlight, shadow
uniform float saturation;
uniform vec3 shadowTint;
uniform vec3 highlightTint;
uniform vec3 bands[6];     // red, yellow, green, cyan, blue, magenta: hue turn (radians), colour, brightness
uniform float grain;
out vec4 color;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

// Oklab: hue, colour and brightness can each change here without dragging the others along.
vec3 toLab(vec3 c) {
  vec3 lms = mat3(0.4122214708, 0.2119034982, 0.0883024619,
                  0.5363325363, 0.6806995451, 0.2817188376,
                  0.0514459929, 0.1073969566, 0.6299787005) * c;
  return mat3(0.2104542553, 1.9779984951, 0.0259040371,
              0.7936177850, -2.4285922050, 0.7827717662,
              -0.0040720468, 0.4505937099, -0.8086757660) * pow(max(lms, 0.0), vec3(1.0 / 3.0));
}
vec3 fromLab(vec3 c) {
  vec3 lms = mat3(1.0, 1.0, 1.0,
                  0.3963377774, -0.1055613458, -0.0894841775,
                  0.2158037573, -0.0638541728, -1.2914855480) * c;
  return mat3(4.0767416621, -1.2684380046, -0.0041960863,
              -3.3077115913, 2.6097574011, -0.7034186147,
              0.2309699292, -0.3413193965, 1.7076147010) * (lms * lms * lms);
}

// The settings for a colour's hue, blended between the two families it sits between.
vec3 bandAt(vec3 c) {
  float hi = max(c.r, max(c.g, c.b));
  float d = hi - min(c.r, min(c.g, c.b));
  if (d < 1e-5) return vec3(0.0, 1.0, 1.0);
  float h = hi == c.r ? (c.g - c.b) / d : hi == c.g ? (c.b - c.r) / d + 2.0 : (c.r - c.g) / d + 4.0;
  h = mod(h + 6.0, 6.0);
  int i = int(h) % 6;
  return mix(bands[i], bands[(i + 1) % 6], smoothstep(0.0, 1.0, fract(h)));
}

// 0…1 in, 0…1 out, and always rising: both ends hold still, so shadows don't block up and highlights don't clip.
vec3 curve(vec3 x) {
  const float mid = 0.46; // mid grey on screen
  vec3 lo = mid * pow(x / mid, vec3(tone.x));
  vec3 hi = 1.0 - (1.0 - mid) * pow((1.0 - x) / (1.0 - mid), vec3(tone.x));
  x = mix(lo, hi, step(mid, x));
  vec3 up = x * x * (1.0 - x); // widest at two thirds of the way up
  vec3 down = x * (1.0 - x) * (1.0 - x); // and at one third
  return x + tone.y * up - tone.z * down;
}

// pcg3d: a good hash that gives the same numbers on every GPU.
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
float rnd(ivec2 c) { return float(pcg(uvec3(uvec2(c + 32768), seed)).x >> 8u) / 16777215.0 - 0.5; }
float noise(vec2 p) {
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(rnd(i), rnd(i + ivec2(1, 0)), f.x), mix(rnd(i + ivec2(0, 1)), rnd(i + ivec2(1, 1)), f.x), f.y);
}

void main() {
  vec2 px = gl_FragCoord.xy - origin;
  px.y = size.y - px.y;
  vec3 plain = texture(src, px / size).rgb;

  // 1. Light. What's pushed past white bends over towards it instead of clipping, and white itself stays put.
  vec3 lin = toLinear(plain) * gain;
  vec3 over = max(gain, 1.0);
  lin = lin / (1.0 + (over - 1.0) * pow(lin / over, vec3(2.0)));

  // 2. Tone
  vec3 c = curve(clamp(toScreen(lin), 0.0, 1.0));

  // 3. Colour
  vec3 band = bandAt(c);
  vec3 lab = toLab(toLinear(c));
  float chroma = length(lab.yz);
  float co = cos(band.x), si = sin(band.x);
  lab.yz = mat2(co, si, -si, co) * lab.yz * band.y * saturation;
  lab.x *= mix(1.0, band.z, smoothstep(0.02, 0.16, chroma));
  lin = fromLab(lab);
  // Too much colour for the screen: dim it, then ease it towards grey, until it fits. Cutting it off would shift its hue.
  lin /= max(1.0, max(lin.r, max(lin.g, lin.b)));
  float y = max(dot(lin, LUMA), 0.0);
  float low = min(lin.r, min(lin.g, lin.b));
  if (low < 0.0) lin = mix(vec3(y), lin, y / max(y - low, 1e-5));
  c = toScreen(max(lin, 0.0));

  // 4. Tint and grain. Both fade out at black and white, so those stay clean.
  float l = dot(c, LUMA);
  float room = 4.0 * l * (1.0 - l);
  c += room * mix(shadowTint, highlightTint, smoothstep(0.2, 0.8, l));
  if (grain > 0.0) c += grain * 0.05 * room * (noise(px / unit / 1.6) + 0.5 * noise(px / unit / 3.1 + 17.0));

  color = vec4(clamp(mix(plain, c, amount), 0.0, 1.0), 1.0);
}`;

export interface LookOpts {
  recipe: RecipeId;
  /** Output size, px. */
  w: number;
  h: number;
  /** Output px per base px: keeps grain the same size in the picture at every resolution. */
  unit: number;
  /** 0…1. */
  amount: number;
  /** The picture's own seed, for its grain. */
  seed: number;
  /** Video frame number: new grain for each. */
  frame: number;
}

export interface FilmLab {
  /**
   * Develop a picture. `src` holds exactly what's to be shown (already cropped); it's stretched to w×h. The result is
   * the top left w×h of the returned canvas, good until the next call. Null if the GPU was lost and won't come back.
   */
  develop(src: HTMLCanvasElement, o: LookOpts): HTMLCanvasElement | null;
  dispose(): void;
}

interface Gpu {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  at: (name: string) => WebGLUniformLocation | null;
}

function openGpu(): Gpu | null {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  const prog = gl.createProgram();
  for (const [type, code] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, code);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) console.error('Film look:', gl.getShaderInfoLog(s));
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  // The only program and the only texture: bound once, for good.
  gl.useProgram(prog);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, side, gl.LINEAR);
  for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
  return { canvas, gl, at: (name) => gl.getUniformLocation(prog, name) };
}

/** The recipe's settings, from the camera's scales to the shader's. */
function setRecipe({ gl, at }: Gpu, id: RecipeId) {
  const r = recipe(id);
  const sim = simulation(r);
  // Shifting the balance shouldn't change how bright the picture is.
  const wb = [2 ** (r.wb.red * 0.035), 1, 2 ** (r.wb.blue * 0.035)];
  const level = 2 ** r.exposure / (wb[0] * 0.2126 + wb[1] * 0.7152 + wb[2] * 0.0722);
  gl.uniform3f(at('gain'), wb[0] * level, wb[1] * level, wb[2] * level);
  gl.uniform3f(at('tone'), sim.contrast, r.highlight * 0.12, r.shadow * 0.12);
  gl.uniform1f(at('saturation'), 1 + r.color * 0.05);
  gl.uniform3fv(at('shadowTint'), sim.shadowTint);
  gl.uniform3fv(at('highlightTint'), sim.highlightTint);
  const { red, yellow, green, cyan, blue, magenta } = sim.bands;
  gl.uniform3fv(at('bands'), [red, yellow, green, cyan, blue, magenta].flatMap((b) => [(b.hue * Math.PI) / 180, b.sat, b.lum]));
  gl.uniform1f(at('grain'), r.grain);
}

export function openFilmLab(): FilmLab {
  let gpu: Gpu | null = null;
  return {
    develop(src, o) {
      // Phones take the GPU away from pages in the background: start again with a new one.
      if (!gpu || gpu.gl.isContextLost()) gpu = openGpu();
      if (!gpu) return null;
      const { canvas, gl, at } = gpu;
      // Only ever grows: resizing for every card on every frame would be slow.
      if (canvas.width < o.w) canvas.width = o.w;
      if (canvas.height < o.h) canvas.height = o.h;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.viewport(0, canvas.height - o.h, o.w, o.h);
      setRecipe(gpu, o.recipe);
      gl.uniform2f(at('size'), o.w, o.h);
      gl.uniform2f(at('origin'), 0, canvas.height - o.h);
      gl.uniform1f(at('unit'), o.unit);
      gl.uniform1f(at('amount'), o.amount);
      gl.uniform1ui(at('seed'), (Math.imul(o.seed, 31) + o.frame * 101) >>> 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return gl.isContextLost() ? null : canvas;
    },
    dispose() {
      gpu?.gl.getExtension('WEBGL_lose_context')?.loseContext();
      gpu = null;
    },
  };
}
