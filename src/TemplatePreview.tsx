import { useEffect, useLayoutEffect, useRef } from 'react';
import { FORMATS, MAX_SLOTS, computeSlots, defaultLayout, type Count, type FormatId } from './layout';

/*
 * The template, drawn as big as its box allows (start screen and Cards sheet).
 *
 * Changing the cards or the frame moves everything on springs: the frame reshapes, each card slides to its new
 * place and size, new cards rise from the bottom and removed ones sink into it. While a card is moving it "lifts":
 * it narrows a little and the gaps around it open, as if picked up off the page; as it slows it sets back down
 * flush with its neighbours. How much it lifts follows its speed, so a small change barely lifts at all and at rest
 * every card is exactly the shape of its slot.
 *
 * It runs on its own springs, not CSS transitions, because the lift depends on each card's speed at every moment.
 * Positions are written to the elements directly each frame; React only renders the empty boxes.
 */

/** A spring set the SwiftUI way: how long one swing takes (s), and how much bounce is damped (1 = none). */
const spring = (response: number, damping: number) => ({
  k: (2 * Math.PI / response) ** 2,
  c: (4 * Math.PI * damping) / response,
});
type Spring = ReturnType<typeof spring>;
type Value = { x: number; v: number; t: number };

const FRAME = spring(0.5, 0.82);
const CARD = spring(0.5, 0.8);
const FADE = spring(0.3, 1);
/** Each card starts this long after the one above it: a faint top-to-bottom ripple. */
const STAGGER = 0.016;
/** At full lift: how far a card draws in from each side (share of the frame's width)… */
const LIFT_INSET = 0.035;
/** …how much its corners grow (share of the width)… */
const LIFT_ROUND = 0.012;
/** …and how many extra gaps open between cards. */
const LIFT_GAP = 2.2;
/** The speed (frame heights, or frame widths, a second) at which a card is fully lifted. */
const FULL_LIFT_SPEED = 1.2;

const val = (x: number): Value => ({ x, v: 0, t: x });
const step = (s: Value, p: Spring, dt: number) => {
  s.v += (-p.k * (s.x - s.t) - p.c * s.v) * dt;
  s.x += s.v * dt;
};
const still = (s: Value) => Math.abs(s.v) < 1e-3 && Math.abs(s.x - s.t) < 1e-3;
const snap = (s: Value, t: number) => {
  s.x = s.t = t;
  s.v = 0;
};
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

interface Card {
  /** Top edge and height, as shares of the frame's height; opacity. */
  top: Value;
  h: Value;
  o: Value;
  /** Targets waiting for this card's turn in the stagger. */
  next: [number, number, number] | null;
  due: number;
}

interface Sim {
  w: Value;
  h: Value;
  cards: Card[];
  count: number;
  clock: number;
}

export function TemplatePreview({ count, formatId }: { count: Count; formatId: FormatId }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const tiles = useRef<(HTMLDivElement | null)[]>([]);
  const sim = useRef<Sim | null>(null);
  const want = useRef({ count, formatId });
  want.current = { count, formatId };
  const retargetRef = useRef<(instant: boolean) => void>(() => {});

  useLayoutEffect(() => {
    const el = box.current!;
    const s: Sim = {
      w: val(0),
      h: val(0),
      cards: Array.from({ length: MAX_SLOTS }, () => ({ top: val(1), h: val(0), o: val(0), next: null, due: 0 })),
      count: 0,
      clock: 0,
    };
    sim.current = s;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    let raf = 0;
    let last = 0;

    const draw = () => {
      const fw = s.w.x;
      const fh = s.h.x;
      const f = frame.current!;
      f.style.width = `${fw}px`;
      f.style.height = `${fh}px`;
      const gap = Math.max(2, (fw * 14) / 1080);
      const radius = Math.max(3, (fw * 36) / 1080);
      const widthSpeed = Math.abs(s.w.v) / Math.max(fw, 1);
      s.cards.forEach((c, i) => {
        const t = tiles.current[i];
        if (!t) return;
        let y = c.top.x * fh;
        let hh = c.h.x * fh;
        // Half a gap on each side that meets another card; it fades out toward the frame's own edges, so a card
        // passing the top or bottom never jumps.
        const gTop = (gap / 2) * clamp01(y / gap);
        const gBottom = (gap / 2) * clamp01((fh - y - hh) / gap);
        y += gTop;
        hh -= gTop + gBottom;
        let lift = clamp01((Math.abs(c.top.v) + Math.abs(c.h.v) + widthSpeed * 0.6) / FULL_LIFT_SPEED);
        lift = lift * lift * (3 - 2 * lift); // eases in and out of the lift
        y += lift * gap * 0.5 * LIFT_GAP;
        hh -= lift * gap * LIFT_GAP;
        const inset = lift * fw * LIFT_INSET;
        t.style.top = `${y}px`;
        t.style.height = `${Math.max(0, hh)}px`;
        t.style.left = t.style.right = `${inset}px`;
        t.style.borderRadius = `${radius + lift * fw * LIFT_ROUND}px`;
        t.style.opacity = String(clamp01(c.o.x));
        t.style.zIndex = i < s.count ? '2' : '1';
      });
    };

    const busy = () =>
      !still(s.w) || !still(s.h) || s.cards.some((c) => c.next || !still(c.top) || !still(c.h) || !still(c.o));

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const n = Math.max(1, Math.ceil(dt * 240)); // small fixed steps keep the springs stable on slow frames
      for (let k = 0; k < n; k++) {
        const d = dt / n;
        s.clock += d;
        step(s.w, FRAME, d);
        step(s.h, FRAME, d);
        for (const c of s.cards) {
          if (c.next && s.clock >= c.due) {
            [c.top.t, c.h.t, c.o.t] = c.next;
            c.next = null;
          }
          step(c.top, CARD, d);
          step(c.h, CARD, d);
          step(c.o, FADE, d);
        }
      }
      draw();
      raf = busy() ? requestAnimationFrame(tick) : 0;
    };

    retargetRef.current = (instant: boolean) => {
      const { count: n, formatId: fmt } = want.current;
      const fmtInfo = FORMATS[fmt];
      const aspect = fmtInfo.w / fmtInfo.h;
      const fw = Math.max(0, Math.min(el.clientWidth, el.clientHeight * aspect));
      const rects = computeSlots(fmtInfo, defaultLayout(n, fmt));
      const animate = !instant && !reduce.matches && s.w.x > 0;
      s.w.t = fw;
      s.h.t = fw / aspect;
      if (!animate) {
        snap(s.w, fw);
        snap(s.h, fw / aspect);
      }
      s.cards.forEach((c, i) => {
        const r = rects[i];
        const target: [number, number, number] = r ? [r.y / fmtInfo.h, r.h / fmtInfo.h, 1] : [1, 0, 0];
        if (!animate) {
          snap(c.top, target[0]);
          snap(c.h, target[1]);
          snap(c.o, target[2]);
          c.next = null;
          return;
        }
        if (i >= s.count && i < n) {
          // A new card rises from the bottom edge.
          snap(c.top, 1);
          snap(c.h, 0);
          snap(c.o, 0);
        }
        c.next = target;
        c.due = s.clock + STAGGER * Math.min(i, n);
      });
      s.count = n;
      if (!animate) {
        cancelAnimationFrame(raf);
        raf = 0;
        draw();
      } else if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    };

    retargetRef.current(true);
    // A new box size (rotation, the sheet opening) jumps straight to the new size rather than animating to it.
    let seen = `${el.clientWidth}x${el.clientHeight}`;
    const ro = new ResizeObserver(() => {
      const now = `${el.clientWidth}x${el.clientHeight}`;
      if (now !== seen) {
        seen = now;
        retargetRef.current(true);
      }
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
      retargetRef.current = () => {};
    };
  }, []);

  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    retargetRef.current(false);
  }, [count, formatId]);

  return (
    <div className="tp" ref={box} aria-hidden="true">
      <div className="tp-frame" ref={frame}>
        {Array.from({ length: MAX_SLOTS }, (_, i) => (
          <div
            key={i}
            className="tp-tile"
            ref={(t) => {
              tiles.current[i] = t;
            }}
          />
        ))}
      </div>
    </div>
  );
}
