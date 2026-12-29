import { useEffect, useRef } from 'react';
import { BAYER } from './orb';
import { ditherTo } from './dither';
import { computeSlots, mediaRect, type Format, type LayoutOpts, type Rect, type Transform } from './layout';
import type { SlotState } from './exporter';
import { openFilmLab, type FilmLab } from './filmlook';
import type { Effect } from './looks';
import type { Media } from './media';
import { PAPER, filmOverlay, filmSeed, type FilmFrame } from './film';

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A still of the collage as it looks in the editor, drawn from the preview's own <img>/<video> elements. */
export function snapshot(format: Format, layout: LayoutOpts, slots: SlotState[], film: FilmFrame[] | null, w: number): HTMLCanvasElement {
  const k = w / format.w;
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(format.h * k);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = film ? PAPER : '#000';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';
  const rects = computeSlots(format, layout);
  slots.forEach((s, i) => {
    const el = document.querySelector(`[data-slot="${i}"]`)?.parentElement?.querySelector<HTMLImageElement | HTMLVideoElement>('img, video');
    if (!s.media || !el) return;
    const at = film ? film[i].opening : rects[i];
    const r = { x: at.x * k, y: at.y * k, w: at.w * k, h: at.h * k };
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, layout.radius * k);
    ctx.clip();
    const d = mediaRect(r, s.media.w, s.media.h, s.t);
    try {
      // A card with an effect: its developed picture is already on a canvas over the photo.
      const fx = s.effect && el.parentElement?.querySelector<HTMLCanvasElement>('.effect-view[data-ready]');
      if (fx) ctx.drawImage(fx, r.x, r.y, r.w, r.h);
      else ctx.drawImage(el, d.x, d.y, d.w, d.h);
    } catch {
      // a video that hasn't decoded a frame yet: leave the slot black
    }
    ctx.restore();
    if (film) {
      const o = filmOverlay(film[i], rects[i], k);
      ctx.drawImage(o.canvas, o.x, o.y);
    }
  });
  return c;
}

/**
 * A thumbnail of the collage. `reveal` < 1 assembles it dot by dot, in its own colours, in the orb's ordered
 * pattern (the export screen); at 1 it's the picture itself.
 */
export function LookPreview(p: { source: HTMLCanvasElement; width: number; reveal?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const height = (p.width * p.source.height) / p.source.width;
  const reveal = p.reveal ?? 1;
  useEffect(() => {
    const c = ref.current!;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    c.width = Math.round(p.width * dpr);
    c.height = Math.round(height * dpr);
    const ctx = c.getContext('2d')!;
    if (reveal >= 1) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(p.source, 0, 0, c.width, c.height);
    } else {
      ditherTo(ctx, p.source, c.width, c.height, 'dots', c.width / 44, reveal);
    }
  }, [p.source, p.width, height, reveal]);
  return <canvas ref={ref} className="look-preview" style={{ width: p.width, height }} aria-hidden="true" />;
}

/** The empty-slot texture: a faint field of the orb's dots, drifting slowly like light over a surface. */
export function DitherField() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    const CELL = 9; // css px between dots
    let cols = 0;
    let rows = 0;
    let dpr = 1;
    let color = '';
    const ro = new ResizeObserver(([e]) => {
      dpr = Math.min(3, window.devicePixelRatio || 1);
      const { width, height } = e.contentRect;
      c.width = Math.round(width * dpr);
      c.height = Math.round(height * dpr);
      cols = Math.ceil(width / CELL);
      rows = Math.ceil(height / CELL);
      color = getComputedStyle(c).color;
      draw(performance.now());
    });
    ro.observe(c);
    const seed = Math.random() * 100;
    const draw = (now: number) => {
      const t = now / 1000 + seed;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.fillStyle = color;
      const s = CELL * dpr;
      const d = Math.max(1, Math.round(1.6 * dpr));
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          // two slow waves crossing: soft bright patches that wander
          const v = 0.5 + 0.5 * Math.sin(i * 0.33 + t * 0.7) * Math.cos(j * 0.27 - t * 0.5);
          const I = 0.1 + v * 0.55;
          if (I > (BAYER[(j % 8) * 8 + (i % 8)] + 0.5) / 64) ctx.fillRect(Math.round(i * s + s / 2 - d / 2), Math.round(j * s + s / 2 - d / 2), d, d);
        }
      }
    };
    let raf = 0;
    let last = 0;
    const loop = (now: number) => {
      if (now - last > 66) {
        last = now;
        draw(now);
      }
      raf = requestAnimationFrame(loop);
    };
    if (!reduced()) raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);
  return <canvas ref={ref} className="dither-field" aria-hidden="true" />;
}

/** A card's film frame over its picture in the editor, drawn at the screen's own resolution. */
export function FilmOverlay(p: { frame: FilmFrame; card: Rect; s: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const k = p.s * Math.min(3, window.devicePixelRatio || 1);
    c.width = Math.round(p.card.w * k);
    c.height = Math.round(p.card.h * k);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(k, 0, 0, k, -p.card.x * k, -p.card.y * k);
    p.frame.paint(ctx);
  }, [p.frame, p.card.x, p.card.y, p.card.w, p.card.h, p.s]);
  return <canvas ref={ref} className="film-overlay" aria-hidden="true" />;
}

// The editor's cards share one lab (browsers allow only so many GPU contexts), and one canvas to feed it.
let lab: FilmLab | null = null;
let bench: HTMLCanvasElement | null = null;

/**
 * A card's picture with its effect, over the plain <img> or <video> it's made from. A video is redrawn on each of
 * its frames; a photo when it's moved or the amount changes.
 */
export function EffectView(p: {
  media: Media;
  effect: Effect;
  /** Where the picture goes, base px, and its offset inside the card. */
  pic: Rect;
  card: Rect;
  t: Transform;
  s: number;
  /** The video is unloaded (while exporting): keep showing the last picture. */
  frozen: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { media, effect, pic, t, s, frozen } = p;
  const draw = useRef(() => {});
  draw.current = () => {
    const c = ref.current;
    const el = c?.parentElement?.querySelector<HTMLImageElement | HTMLVideoElement>('img, video');
    if (!c || !el || frozen) return;
    const video = el instanceof HTMLVideoElement ? el : null;
    if (video ? video.readyState < 2 : !(el as HTMLImageElement).complete) return;
    // Never above 1× the standard export: sharper than that, a phone screen can't show it.
    const k = Math.min(1, s * Math.min(3, window.devicePixelRatio || 1));
    const w = Math.round(pic.w * k);
    const h = Math.round(pic.h * k);
    bench ??= document.createElement('canvas');
    if (bench.width !== w || bench.height !== h) {
      bench.width = w;
      bench.height = h;
    }
    const ctx = bench.getContext('2d', { alpha: false })!;
    ctx.imageSmoothingQuality = 'high';
    const d = mediaRect({ x: 0, y: 0, w, h }, media.w, media.h, t);
    ctx.drawImage(el, d.x, d.y, d.w, d.h);
    lab ??= openFilmLab();
    const frame = video ? Math.round(video.currentTime * 30) : 0;
    const out = lab.develop(bench, { w, h, unit: k, recipe: effect.id, amount: effect.amount, seed: filmSeed(media.id, 0), frame });
    if (!out) return; // no GPU: the plain picture shows
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    c.getContext('2d')!.drawImage(out, 0, 0, w, h, 0, 0, w, h);
    c.dataset.ready = '';
  };
  // Photos, and paused videos, redraw when something about them changes.
  useEffect(() => {
    const id = requestAnimationFrame(() => draw.current());
    return () => cancelAnimationFrame(id);
  }, [media, effect, pic.x, pic.y, pic.w, pic.h, t, s, frozen]);
  useEffect(() => {
    const el = ref.current?.parentElement?.querySelector<HTMLImageElement | HTMLVideoElement>('img, video');
    if (!el || frozen) return;
    const run = () => draw.current();
    // Coming back to the app: the browser may have dropped the canvas's contents while it was away.
    document.addEventListener('visibilitychange', run);
    el.addEventListener('load', run);
    let stop = () => {};
    if (el instanceof HTMLVideoElement) {
      el.addEventListener('loadeddata', run);
      el.addEventListener('seeked', run);
      let id = 0;
      if ('requestVideoFrameCallback' in el) {
        const next = () => {
          run();
          id = el.requestVideoFrameCallback(next);
        };
        id = el.requestVideoFrameCallback(next);
        stop = () => el.cancelVideoFrameCallback(id);
      } else {
        const video = el as HTMLVideoElement;
        const next = () => {
          if (!video.paused) run();
          id = requestAnimationFrame(next);
        };
        id = requestAnimationFrame(next);
        stop = () => cancelAnimationFrame(id);
      }
    }
    return () => {
      stop();
      document.removeEventListener('visibilitychange', run);
      el.removeEventListener('load', run);
      el.removeEventListener('loadeddata', run);
      el.removeEventListener('seeked', run);
    };
  }, [media, frozen]);
  return (
    <canvas
      ref={ref}
      className="effect-view"
      aria-hidden="true"
      style={{ left: (pic.x - p.card.x) * s, top: (pic.y - p.card.y) * s, width: pic.w * s, height: pic.h * s }}
    />
  );
}
