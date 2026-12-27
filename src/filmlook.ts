// The film look: what colour negative film and its scan do to a picture, in the order it happens. One GPU shader does
// it for the editor's preview and for the export, so both show the same picture, grain included.
//
//   1. What's in focus stays crisp. Grain is what the picture's drawn with, so it roughens edges very slightly.
//   2. Halation: bright light passes through the film, bounces off the back and exposes the red layer again, so
//      lamps glow red-orange into the dark around them. Light and shade, evened out by the phone, part again.
//   3. The dye layers overlap a little: blues lean cyan, greens lean yellow. Grain is uneven exposure in each layer.
//   4. Each layer has its own S-shaped response to light. They cross: shadows go olive, highlights cream, and white
//      rolls off gently instead of clipping.
//   5. Dyes darken as they saturate, where a screen gets brighter. Golds are the exception: they glow, as on Kodak.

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
uniform float texel;   // source px per output px
uniform float amount;
uniform vec3 roll;     // this picture's own exposure, warmth and tint, as from one frame to the next on a roll
uniform uint seed;
out vec4 color;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }

// pcg3d: a good hash that gives the same numbers on every GPU.
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 rnd(ivec2 c, uint layer) { return vec3(pcg(uvec3(uvec2(c + 32768), seed * 7u + layer)) >> 8u) / 16777215.0 - 0.5; }

// Smooth noise, one value per dye layer.
vec3 clumps(vec2 p, uint layer) {
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(rnd(i, layer), rnd(i + ivec2(1, 0), layer), f.x),
             mix(rnd(i + ivec2(0, 1), layer), rnd(i + ivec2(1, 1), layer), f.x), f.y);
}

// How much more or less light each spot of film caught, from its clumps of grain: about -1…1 per layer.
vec3 grainAt(vec2 p) {
  // Clumps of several sizes, each turned so their grids never line up. The big ones are the mottling of flat areas.
  vec3 g = clumps(mat2(0.80, 0.60, -0.60, 0.80) * p / 1.25, 0u) * 0.95
         + clumps(mat2(0.36, 0.93, -0.93, 0.36) * p / 2.1, 1u) * 1.0
         + clumps(mat2(0.97, -0.26, 0.26, 0.97) * p / 3.9, 2u) * 0.34
         + clumps(mat2(0.62, -0.78, 0.78, 0.62) * p / 9.0, 3u) * 0.10;
  // Mostly the layers' shared density, with some colour of their own.
  float all = dot(g, vec3(0.34, 0.42, 0.24));
  return mix(vec3(all) * 1.6, g, 0.30);
}

vec3 light(vec2 uv, float lod) { return toLinear(textureLod(src, uv, lod).rgb); }

// The picture as a good lens and film draw it. What's in focus stays crisp, its edges a touch stronger as they come
// out of the developer. What isn't has only noise and a phone's smoothing for detail, so that's left to the grain.
vec3 resolved(vec2 uv) {
  vec2 r = 1.3 * unit / size;
  float lod = max(0.0, log2(unit * texel));
  vec3 here = light(uv, max(0.0, log2(texel)));
  vec3 soft = here;
  for (int i = 0; i < 6; i++) {
    float a = float(i) * 1.047198;
    soft += light(uv + r * vec2(cos(a), sin(a)), lod);
  }
  soft /= 7.0;
  float edge = log2((dot(here, LUMA) + 0.01) / (dot(soft, LUMA) + 0.01));
  float focus = smoothstep(0.02, 0.14, abs(edge));
  return mix(mix(here, soft, 0.45), here * exp2(0.10 * clamp(edge, -0.35, 0.35)), focus);
}

// Samples round a point, radius in base px. rgb: light bright enough to bounce. a: brightness.
vec4 around(vec2 uv, float radius) {
  float lod = max(0.0, log2(radius * unit * texel * 0.6));
  vec2 r = radius * unit / size;
  vec4 sum = vec4(0.0);
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.399963; // golden angle: no visible pattern
    vec3 c = light(uv + r * sqrt((float(i) + 0.5) / 12.0) * vec2(cos(a), sin(a)), lod);
    sum += vec4(c * smoothstep(0.30, 0.90, max(c.r, max(c.g, c.b))), dot(c, LUMA));
  }
  return sum / 12.0;
}

// Light to print brightness: a soft toe, a straight middle and a long shoulder. White lands at 1.
vec3 curve(vec3 lin, vec3 slope) {
  vec3 at = slope * log2(max(lin, 1e-5) / 0.18) - 0.30;
  return min((1.0 + exp(-(slope * 2.5 - 0.30))) / (1.0 + exp(-at)), 1.05);
}

void main() {
  vec2 px = gl_FragCoord.xy - origin;
  px.y = size.y - px.y;
  vec2 uv = px / size;
  vec3 plain = textureLod(src, uv, 0.0).rgb;

  // 1. Grain is what the picture's made of, so it also moves edges: detail breaks up along the clumps.
  vec3 grain = grainAt(px / unit);
  vec3 lin = resolved(uv + grain.rg * 0.12 * unit / size);
  float y = dot(lin, LUMA);

  // 2. Halation. A lamp in a dark room flares; a sunlit wall, in a scene that's bright all over, barely does.
  float scene = dot(light(vec2(0.5), 20.0), LUMA);
  float dark = 1.0 - smoothstep(0.03, 0.22, scene);
  vec4 near = around(uv, 13.0);
  vec4 wide = around(uv, 58.0);
  float spill = max(dot(near.rgb, vec3(0.5, 0.4, 0.1)) - y * 0.8, 0.0);
  float bloom = max(dot(wide.rgb, vec3(0.4, 0.4, 0.2)) - y * 0.8, 0.0);
  // Phones hold back bright light: give a light source its heat back before the film rolls it off.
  lin *= 1.0 + 0.55 * dark * smoothstep(0.35, 0.95, max(lin.r, max(lin.g, lin.b)));
  lin += mix(0.32, 1.0, dark) * (vec3(0.62, 0.060, 0.004) * spill + vec3(0.21, 0.060, 0.014) * bloom);
  // They also even out light and shade: push broad areas apart again.
  lin *= clamp(pow((wide.a + 0.01) / 0.20, 0.14), 0.92, 1.14);

  // 3. Exposure, a touch warm, and the dye layers' overlap
  vec2 v = (uv - 0.5) * vec2(1.0, size.y / size.x);
  // The warmth is for everything but blue, which would go green. A dim scene gets a little more light, as a lab would.
  float sky = smoothstep(0.05, 0.45, (lin.b - lin.r) / (lin.b + lin.r + 0.01));
  float lift = 0.16 + 0.20 * (1.0 - smoothstep(0.06, 0.24, scene));
  lin *= mix(vec3(1.05, 1.0, 0.885), vec3(1.08, 0.955, 1.02), sky) * exp2(lift + roll.x - 0.30 * dot(v, v)) * vec3(1.0 + roll.y, 1.0 + roll.z, 1.0 - roll.y);
  lin = max(mat3(0.930, 0.030, 0.004,
                 0.085, 0.915, 0.050,
                -0.015, 0.055, 0.946) * lin, 0.0);
  // Grain as uneven exposure: the curve below makes it strongest in the midtones and quiet in black and white.
  lin *= exp2(grain * 0.20);

  // 4. Each layer's S-curve, over stops from mid grey. A little stray light keeps detail in the deepest blacks.
  // Layers alone would turn orange to mustard as red tops out before green; real dyes hold their hue better, so
  // part of the result is one curve for brightness that keeps the colour as it was.
  lin = lin * 0.994 + 0.0055 * (1.0 + grain * 0.6);
  y = dot(lin, LUMA);
  vec3 low = vec3(0.034, 0.040, 0.026);
  vec3 high = vec3(0.955, 0.932, 0.900);
  vec3 layers = curve(lin, vec3(0.80, 0.76, 0.71));
  vec3 hue = curve(vec3(y), vec3(0.78)) * pow(lin / y, vec3(0.50));
  vec3 c = low + (high - low) * mix(layers, min(hue, 1.12), 0.48);

  // 5. Colour: rich and dense, except the golds. Yellow, orange and sunlit skin come out brighter and richer still.
  float sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  float most = max(c.r, max(c.g, c.b));
  float gold = smoothstep(0.12, 0.72, (min(c.r, c.g * 1.3) - c.b) / max(most, 0.01)) * smoothstep(0.08, 0.35, most);
  c = mix(vec3(dot(c, LUMA)), c, 1.07 + 0.07 * gold);
  c *= 1.0 - 0.09 * smoothstep(0.25, 0.9, sat) * (1.0 - gold);
  // Brighter only as far as red has room, and leaning to amber: once red is full, more light would turn it lemon.
  float top = max(c.r, c.g);
  c *= mix(1.0, min(1.12, max(0.975 / max(top, 0.01), 0.9)), gold);
  // Only strong yellows, not skin, sand or fur. In shade they'd go brown instead, so there green gets a little back.
  c.g *= 1.0 + mix(0.07, -0.055, smoothstep(0.45, 0.80, top)) * gold * smoothstep(0.62, 0.90, sat / max(most, 0.01));

  color = vec4(clamp(mix(plain, c, amount), 0.0, 1.0), 1.0);
}`;

export interface LookOpts {
  /** Output size, px. */
  w: number;
  h: number;
  /** Output px per base px: keeps grain and glow the same size in the picture at every resolution. */
  unit: number;
  /** 0…1. */
  amount: number;
  /** The picture's own seed: its grain, and small shifts in exposure and tint. */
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
  gl.useProgram(prog);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return { canvas, gl, at: (name) => gl.getUniformLocation(prog, name) };
}

/** -1…1 from a seed. */
const spread = (seed: number, n: number) => {
  const x = Math.sin((seed % 100_003) * 12.9898 + n * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
};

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
      gl.viewport(0, canvas.height - o.h, o.w, o.h);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.uniform2f(at('size'), o.w, o.h);
      gl.uniform2f(at('origin'), 0, canvas.height - o.h);
      gl.uniform1f(at('unit'), o.unit);
      gl.uniform1f(at('texel'), src.width / o.w);
      gl.uniform1f(at('amount'), o.amount);
      gl.uniform3f(at('roll'), spread(o.seed, 1) * 0.07, spread(o.seed, 2) * 0.014, spread(o.seed, 3) * 0.008);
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
