// The film look: what colour negative film and its scan do to a picture, in the order it happens. One GPU shader does
// it for the editor's preview and for the export, so both show the same picture, grain included.
//
//   1. Lens and film soften the phone's hard sharpening.
//   2. Halation: bright light passes through the film, bounces off the back and exposes the red layer again, so
//      highlights glow red-orange into the dark around them.
//   3. The dye layers overlap a little: blues lean cyan, greens lean yellow.
//   4. Each layer has its own S-shaped response to light. They cross: shadows go olive, highlights cream, and white
//      rolls off gently instead of clipping.
//   5. Dyes darken as they saturate, where a screen gets brighter.
//   6. Grain: clumps in each layer, strongest in the midtones, new on every frame of a video.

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

vec3 grainAt(vec2 p) {
  // Three clump sizes, each turned so their grids never line up.
  vec3 g = clumps(mat2(0.80, 0.60, -0.60, 0.80) * p / 1.35, 0u) * 1.0
         + clumps(mat2(0.36, 0.93, -0.93, 0.36) * p / 2.3, 1u) * 0.85
         + clumps(mat2(0.97, -0.26, 0.26, 0.97) * p / 4.6, 2u) * 0.35;
  // Mostly the layers' shared density, with some colour of their own.
  float all = dot(g, vec3(0.34, 0.42, 0.24));
  return mix(vec3(all) * 1.7, g, 0.38);
}

// Light that's bright enough to bounce, averaged over a patch.
vec3 bright(vec2 uv, float lod) {
  vec3 c = toLinear(textureLod(src, uv, lod).rgb);
  return c * smoothstep(0.35, 0.95, max(c.r, max(c.g, c.b)));
}
vec3 glow(vec2 uv, float radius) {
  float lod = max(0.0, log2(radius * unit * texel * 0.75));
  vec2 r = radius * unit / size;
  vec3 sum = bright(uv, lod) * 2.0;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.785398 + 0.3;
    sum += bright(uv + r * vec2(cos(a), sin(a)), lod);
  }
  return sum / 10.0;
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

  // 1. Softness
  float soft = max(0.0, log2(unit * texel * 1.6));
  vec3 lin = toLinear(mix(plain, textureLod(src, uv, max(soft, 0.8)).rgb, 0.45));

  // 2. Halation, tight and red, over a wide faint bloom
  float y = dot(lin, LUMA);
  vec3 near = max(glow(uv, 7.0) - y * 0.9, 0.0);
  vec3 wide = max(glow(uv, 30.0) - y * 0.9, 0.0);
  lin += vec3(0.300, 0.055, 0.008) * dot(near, vec3(0.5, 0.4, 0.1)) + vec3(0.110, 0.040, 0.014) * dot(wide, vec3(0.4, 0.4, 0.2));

  // 3. Exposure, a touch warm, and the dye layers' overlap
  vec2 v = (uv - 0.5) * vec2(1.0, size.y / size.x);
  lin *= vec3(1.03, 1.0, 0.92) * exp2(0.10 + roll.x - 0.30 * dot(v, v)) * vec3(1.0 + roll.y, 1.0 + roll.z, 1.0 - roll.y);
  lin = max(mat3(0.930, 0.030, 0.004,
                 0.085, 0.915, 0.050,
                -0.015, 0.055, 0.946) * lin, 0.0);

  // 4. Each layer's S-curve, over stops from mid grey. A little stray light keeps detail in the deepest blacks.
  // Layers alone would turn orange to mustard as red tops out before green; real dyes hold their hue better, so
  // part of the result is one curve for brightness that keeps the colour as it was.
  lin = lin * 0.994 + 0.0045;
  y = dot(lin, LUMA);
  vec3 low = vec3(0.034, 0.040, 0.026);
  vec3 high = vec3(0.955, 0.932, 0.900);
  vec3 layers = curve(lin, vec3(0.74, 0.70, 0.66));
  vec3 hue = curve(vec3(y), vec3(0.72)) * pow(lin / y, vec3(0.50));
  vec3 c = low + (high - low) * mix(layers, min(hue, 1.12), 0.48);

  // 5. Dense colour
  float sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  c *= 1.0 - 0.09 * smoothstep(0.25, 0.9, sat);

  // 6. Grain
  y = clamp(dot(c, LUMA), 0.0, 1.0);
  c += grainAt(px / unit) * 0.078 * (0.25 + 0.78 * pow(4.0 * y * (1.0 - y), 0.8)) * mix(1.0, 0.72, smoothstep(0.5, 1.0, y));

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
