// Film frames: the black borders a negative gets when it's scanned whole. Each one is drawn from a seed rather than
// picked from a set of images, so no two cards match and it's sharp at any size. The editor and the exporter call the
// same code with the same seed, so the frame you see is the frame you get.

import type { LayoutOpts, Rect } from './layout';

/** strip: the pale film strip shows around the black, with slivers of sprocket holes. black: just the black line, on white. */
export type FilmBorder = 'strip' | 'black';

export const FILM_BORDERS: { id: FilmBorder; label: string }[] = [
  { id: 'strip', label: 'Strip' },
  { id: 'black', label: 'Black' },
];

/** What the frames lie on: it shows between the cards and around them. */
export const PAPER = '#fdfdfc';
/**
 * Paper between the cards and around the stack, base px. Wider around than between, so the stack holds together as
 * one piece. Both borders leave a little pale room of their own around the black.
 */
const PAPER_ROOM: Record<FilmBorder, { gap: number; margin: number }> = {
  black: { gap: 5, margin: 16 },
  strip: { gap: 3, margin: 13 },
};

export const filmLayout = (o: LayoutOpts, border: FilmBorder): LayoutOpts => ({ ...o, ...PAPER_ROOM[border], radius: 0 });

export interface FilmFrame {
  /** Where the picture goes (base px). The frame overlaps its edges, so the picture always reaches under them. */
  opening: Rect;
  /**
   * Draw the frame for the whole card: solid outside the picture, clear inside. `ctx` must be in base px and clear;
   * the picture's hole is cut out of whatever is there.
   */
  paint(ctx: CanvasRenderingContext2D): void;
}

type Rng = () => number;

/** Small seeded generator (mulberry32): the same seed always draws the same frame. */
function rngFrom(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A card's seed. It comes from the photo or clip, so its frame follows it when cards are reordered. */
export function filmSeed(id: string, roll: number): number {
  let h = 2166136261 ^ roll;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

const between = (r: Rng, a: number, b: number) => a + (b - a) * r();
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Smooth noise along a line, -1…1, with bumps about `size` px long. */
function noise(r: Rng, size: number) {
  const v = Array.from({ length: 64 }, () => r() * 2 - 1);
  return (x: number) => {
    const p = x / size + 1000;
    const i = Math.floor(p);
    const a = v[i & 63];
    return a + (v[(i + 1) & 63] - a) * smooth(p - i);
  };
}

type Side = 0 | 1 | 2 | 3; // top, right, bottom, left

interface EdgeOpts {
  /** Corner radius range. Each corner gets its own. */
  radius: [number, number];
  /** How far each corner may sit from square. */
  skew: number;
  /** Slow drift and fine roughness of the edges. */
  drift: number;
  rough: number;
  /** Extra push outwards along a side, `at` px from its start (clockwise). */
  push?: (side: Side, at: number) => number;
}

/** A rounded rectangle cut by hand: corners a little off, edges not quite straight. */
function roughRect(r: Rng, b: Rect, o: EdgeOpts): Path2D {
  const j = () => between(r, -o.skew, o.skew);
  const c = [
    [b.x + j(), b.y + j()],
    [b.x + b.w + j(), b.y + j()],
    [b.x + b.w + j(), b.y + b.h + j()],
    [b.x + j(), b.y + b.h + j()],
  ];
  const rad = c.map(() => between(r, ...o.radius));
  const slow = noise(r, 170);
  const fine = noise(r, 9);
  const path = new Path2D();
  let along = 0;
  let first = true;
  const to = (x: number, y: number) => {
    if (first) path.moveTo(x, y);
    else path.lineTo(x, y);
    first = false;
  };
  for (let s = 0; s < 4; s++) {
    const [ax, ay] = c[s];
    const [bx, by] = c[(s + 1) % 4];
    const len = Math.hypot(bx - ax, by - ay);
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    const r0 = rad[s];
    const r1 = rad[(s + 1) % 4];
    const n = Math.max(2, Math.ceil((len - r0 - r1) / 3));
    for (let i = 0; i <= n; i++) {
      const at = r0 + ((len - r0 - r1) * i) / n;
      // Fades out towards the corners, so the edge meets their curves.
      const ease = Math.min(1, Math.min(at - r0, len - r1 - at) / 14);
      const out = ease * (o.drift * slow(along + at) + o.rough * fine(along + at) + (o.push?.(s as Side, at) ?? 0));
      to(ax + ux * at + uy * out, ay + uy * at - ux * out);
    }
    // Round the next corner, from this side's end to the next side's start.
    const [dx, dy] = c[(s + 2) % 4];
    const l2 = Math.hypot(dx - bx, dy - by);
    path.quadraticCurveTo(bx, by, bx + ((dx - bx) / l2) * r1, by + ((dy - by) / l2) * r1);
    along += len + 500;
  }
  path.closePath();
  return path;
}

/** Cut the picture's hole, with an edge that's very slightly soft, as light bleeds round the camera's gate. */
function cutHole(ctx: CanvasRenderingContext2D, hole: Path2D, soft: number) {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  ctx.fill(hole);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
  for (const w of [soft * 2, soft]) {
    ctx.lineWidth = w;
    ctx.stroke(hole);
  }
  ctx.restore();
}

/**
 * How far the picture reaches under the frame on every side: more than any edge can wander (under 3), but well short
 * of the frame's outer edge, so it can't show there.
 */
const TUCK = 3;

const inset = (b: Rect, [t, r, bt, l]: number[]): Rect => ({ x: b.x + l, y: b.y + t, w: b.w - l - r, h: b.h - t - bt });
/** Whole base px, so the opening lands on whole output pixels at 1× and 2×. */
const whole = (b: Rect): Rect => {
  const x = Math.floor(b.x);
  const y = Math.floor(b.y);
  return { x, y, w: Math.ceil(b.x + b.w) - x, h: Math.ceil(b.y + b.h) - y };
};
const openingFor = (hole: Rect) => whole(inset(hole, [-TUCK, -TUCK, -TUCK, -TUCK]));

/** Between `a` at the thinnest black and `b` at the heaviest. */
const mix = (a: number, b: number, weight: number) => a + (b - a) * weight;

/**
 * How wide the black is on each side. The heavier it is, the more the sides differ. The same seed gives the same
 * character at any weight, so changing the weight only thickens or thins the frame.
 */
const blackBand = (r: Rng, weight: number) =>
  [0, 1, 2, 3].map(() => mix(5, 10, weight) + r() * mix(1.5, 6, weight));

/** The cut round the picture: it wanders more in a heavier frame. */
const holeEdge = (weight: number): EdgeOpts => ({
  radius: [1, 4],
  skew: mix(0.6, 1.4, weight),
  drift: mix(0.4, 0.9, weight),
  rough: 0.1,
});

const maskRadius = (weight: number): [number, number] => [mix(8, 13, weight), mix(14, 21, weight)];

/** `weight`, 0…1: how heavy the black is. It grows inwards, so the room between cards stays as it is. */
export function filmFrame(border: FilmBorder, card: Rect, seed: number, weight: number): FilmFrame {
  if (border !== 'strip') return blackFrame(card, seed, weight);
  return card.h > card.w ? uprightStrip(card, seed, weight) : stripFrame(card, seed, weight);
}

/** A vertical shot: the camera was turned, so the strip runs down the card with its sprocket holes at the sides. */
function uprightStrip(card: Rect, seed: number, weight: number): FilmFrame {
  // Drawn lying down from its own corner, then turned a quarter clockwise into place.
  const lying = stripFrame({ x: 0, y: 0, w: card.h, h: card.w }, seed, weight);
  const o = lying.opening;
  const right = card.x + card.w;
  return {
    opening: { x: right - o.y - o.h, y: card.y + o.x, w: o.h, h: o.w },
    paint(ctx) {
      ctx.save();
      ctx.transform(0, 1, -1, 0, right, card.y);
      lying.paint(ctx);
      ctx.restore();
    },
  };
}

/**
 * The negative in a film holder: a rounded black mask on the pale film base. The holder's teeth leave small steps
 * in the left and right edges, and the scan's crop just catches the sprocket holes above and below.
 */
function stripFrame(card: Rect, seed: number, weight: number): FilmFrame {
  const r = rngFrom(seed);
  // The film never sits dead centre in the holder.
  const dx = between(r, -1.5, 1.5);
  const dy = between(r, -1, 1);
  const mask = inset(card, [7.5 + dy, 6.5 - dx, 7.5 - dy, 6.5 + dx]);
  const hole = inset(mask, blackBand(r, weight));
  const rest = Math.floor(r() * 2 ** 32);
  return {
    opening: openingFor(hole),
    paint(ctx) {
      const r = rngFrom(rest);
      ctx.save();
      ctx.beginPath();
      ctx.rect(card.x, card.y, card.w, card.h);
      ctx.clip();

      // Film base: near white, each strip a slightly different tint, a little uneven from end to end.
      const warm = between(r, -3, 3);
      const base = ctx.createLinearGradient(card.x, card.y, card.x + card.w, card.y + card.h * 0.2);
      for (const at of [0, 0.5, 1]) {
        const l = between(r, 224, 236);
        base.addColorStop(at, `rgb(${l + warm}, ${l}, ${l - warm})`);
      }
      ctx.fillStyle = base;
      ctx.fillRect(card.x, card.y, card.w, card.h);

      // Sprocket holes: eight to a 35mm frame. Only their inner edges are in shot.
      const pitch = card.w / between(r, 8.4, 9);
      const width = pitch * 0.42;
      const phase = between(r, 0, pitch);
      const depth = [between(r, 2.6, 4.6), between(r, 2.6, 4.6)];
      const lean = between(r, -0.8, 0.8); // the strip lies slightly tilted
      for (const end of [0, 1]) {
        const y = end ? card.y + card.h : card.y;
        for (let x = card.x + phase - pitch; x < card.x + card.w; x += pitch) {
          const tilt = lean * ((x - card.x) / card.w - 0.5) * 2;
          const d = depth[end] + (end ? -tilt : tilt);
          if (d < 1) continue;
          const sliver = new Path2D();
          sliver.roundRect(x, end ? y - d : y - 24, width, d + 24, 6);
          // Light fringes round the punched edge: a thin dark rim, then a yellow or orange bleed inside the hole.
          ctx.strokeStyle = 'rgba(92, 70, 30, 0.55)';
          ctx.lineWidth = 1.6;
          ctx.stroke(sliver);
          ctx.fillStyle = '#fffffb';
          ctx.fill(sliver);
          ctx.save();
          ctx.clip(sliver);
          const bleed = r() < 0.75 ? '222, 200, 90' : '226, 150, 84';
          for (const [w, a] of [[5, 0.22], [2.4, 0.6]]) {
            ctx.strokeStyle = `rgba(${bleed}, ${a})`;
            ctx.lineWidth = w;
            ctx.stroke(sliver);
          }
          ctx.restore();
        }
      }

      // The holder's teeth: one or two spans on each short side where the black sits further out or in.
      const teeth = [1, 3].map((side) => {
        const n = r() < 0.45 ? 2 : 1;
        return Array.from({ length: n }, (_, i) => {
          const from = mask.h * between(r, 0.12 + i * 0.45, 0.4 + i * 0.4);
          return { side, from, to: from + mask.h * between(r, 0.12, 0.3), by: between(r, 1, 1.8) * mix(1, 1.9, weight) * (r() < 0.65 ? 1 : -0.6) };
        });
      }).flat();
      const push = (side: Side, at: number) =>
        teeth.reduce((sum, t) => {
          if (t.side !== side) return sum;
          const edge = Math.min(at - t.from, t.to - at) / 5;
          return sum + t.by * smooth(Math.max(0, Math.min(1, edge)));
        }, 0);
      const black = roughRect(r, mask, { radius: maskRadius(weight), skew: 0.5, drift: 0.5, rough: 0.16, push });
      paintMask(ctx, r, black);
      ctx.restore();

      cutHole(ctx, roughRect(r, hole, holeEdge(weight)), 0.9);
    },
  };
}

/** The black itself, with a thin warm glow where the light creeps round it. */
function paintMask(ctx: CanvasRenderingContext2D, r: Rng, black: Path2D) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = `rgba(${Math.round(between(r, 120, 200))}, 60, 50, 0.22)`;
  ctx.lineWidth = 4;
  ctx.stroke(black);
  ctx.strokeStyle = 'rgba(40, 14, 12, 0.5)';
  ctx.lineWidth = 1.6;
  ctx.stroke(black);
  ctx.fillStyle = '#060507';
  ctx.fill(black);
}

/** Soft, irregular bumps along all four sides, for roughRect's `push`: mostly outwards, now and then a dip. */
function bumps(r: Rng, b: Rect) {
  const sides = [b.w, b.h, b.w, b.h].map((len) => {
    const n = Math.max(1, Math.round(len / between(r, 260, 420)));
    // One to each stretch of the side, so they never pile up.
    return Array.from({ length: n }, (_, i) => {
      const size = Math.min(between(r, 60, 220), (len / n) * 0.8);
      const from = (len / n) * i + between(r, 0, len / n - size);
      const by = r() < 0.72 ? between(r, 1.2, 2.4) : -between(r, 0.6, 1.1);
      return { from, to: from + size, by, ramp: between(r, 8, 24) };
    });
  });
  return (side: Side, at: number) =>
    sides[side].reduce((sum, t) => {
      const edge = Math.min(at - t.from, t.to - at) / t.ramp;
      return sum + t.by * smooth(Math.max(0, Math.min(1, edge)));
    }, 0);
}

/** Just the black: a thin rounded line on white paper, swelling and dipping a little on every side. */
function blackFrame(card: Rect, seed: number, weight: number): FilmFrame {
  const r = rngFrom(seed);
  const mask = inset(card, [3.5, 3.5, 3.5, 3.5]); // room for the bumps
  const hole = inset(mask, blackBand(r, weight));
  const rest = Math.floor(r() * 2 ** 32);
  return {
    opening: openingFor(hole),
    paint(ctx) {
      const r = rngFrom(rest);
      ctx.save();
      ctx.beginPath();
      ctx.rect(card.x, card.y, card.w, card.h);
      ctx.clip();
      ctx.fillStyle = PAPER;
      ctx.fillRect(card.x, card.y, card.w, card.h);
      paintMask(ctx, r, roughRect(r, mask, { radius: maskRadius(weight), skew: 0.5, drift: 0.5, rough: 0.16, push: bumps(r, mask) }));
      ctx.restore();

      cutHole(ctx, roughRect(r, hole, holeEdge(weight)), 0.9);
    },
  };
}

/** The frame on a canvas of its own, `k` output px to a base px, covering whole output pixels from `x`, `y`. */
export function filmOverlay(frame: FilmFrame, card: Rect, k: number) {
  const x = Math.floor(card.x * k);
  const y = Math.floor(card.y * k);
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil((card.x + card.w) * k) - x;
  canvas.height = Math.ceil((card.y + card.h) * k) - y;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(k, 0, 0, k, -x, -y);
  frame.paint(ctx);
  return { canvas, x, y };
}
