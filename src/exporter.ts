import {
  ALL_FORMATS,
  AudioBufferSink,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  StreamTarget,
  type Target,
  type VideoCodec,
  canEncodeAudio,
  getFirstEncodableAudioCodec,
  canEncodeVideo,
  VideoSampleSink,
  type VideoSample,
  type InputVideoTrack,
} from 'mediabunny';
import { IDENTITY, clamp, computeSlots, mediaRect, type Format, type LayoutOpts, type Rect, type Transform } from './layout';
import { filmOverlay, filmSeed, type FilmFrame } from './film';
import { openFilmLab, type FilmLab } from './filmlook';
import type { Effect } from './looks';
import type { Media } from './media';
import { trimmedMedia, type Trim } from './trim';
import { note } from './diag';

export interface SlotState {
  media: Media | null;
  t: Transform;
  /** Video only: the part of the clip that's kept. Cleared when the clip is replaced. */
  trim?: Trim;
  /** This photo's or clip's own effect, whatever the stack's style. Cleared when it's replaced. */
  effect?: Effect;
}

export interface ExportOpts {
  format: Format;
  layout: LayoutOpts;
  slots: SlotState[];
  background: string;
  /** A film frame per slot, or null for plain cards. */
  film: FilmFrame[] | null;
  scale: 1 | 2; // 1 = 1080 wide (Instagram native), 2 = 2160 wide
  audioFrom: number | null; // slot index or null for silent
  maxDuration: number; // seconds
  /** 0…1, plus a label when the phase changes (e.g. "Finishing…"). */
  onProgress?: (p: number, label?: string) => void;
  signal?: AbortSignal;
}

export interface ExportResult {
  blob: Blob;
  filename: string;
  warning?: string;
  /** Frees what backs `blob` (an on-disk file for video). Call once the result is no longer shown or saved. */
  release?: () => Promise<void>;
}

const FPS = 30;

function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { alpha: false })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { c, ctx };
}

function scaleRect(r: Rect, k: number): Rect {
  return { x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k };
}

function clipSlot(ctx: CanvasRenderingContext2D, r: Rect, radius: number) {
  ctx.beginPath();
  if (radius > 0 && 'roundRect' in ctx) ctx.roundRect(r.x, r.y, r.w, r.h, radius);
  else ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
}

/** What to draw in a slot. `cropped` sources already hold exactly the slot's visible area. */
type SlotSource = { src: CanvasImageSource; cropped: boolean } | null;

function drawBackground(ctx: CanvasRenderingContext2D, o: ExportOpts) {
  ctx.fillStyle = o.background;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
}

/** Where each slot's picture goes: the whole card, or the opening of its film frame. */
const pictureRects = (o: ExportOpts): Rect[] => o.film?.map((f) => f.opening) ?? computeSlots(o.format, o.layout);

/** What the slots are drawn with, besides their pictures. */
interface Kit {
  overlays: Overlay[];
  /** Develops pictures that have an effect. Null when none do. */
  lab: FilmLab | null;
  /** A slot's picture on its own, on its way to the lab. */
  bench: ReturnType<typeof makeCanvas>;
}

const openKit = (o: ExportOpts): Kit => ({
  overlays: filmOverlays(o),
  lab: o.slots.some((s) => s.media && s.effect) ? openFilmLab() : null,
  bench: makeCanvas(1, 1),
});

/** Apply the slot's effect to its picture, at the slot's output size. */
function develop(kit: Kit, s: SlotState, effect: Effect, src: NonNullable<SlotSource>, r: Rect, k: number, frame: number) {
  const { c, ctx } = kit.bench;
  const w = Math.round(r.w);
  const h = Math.round(r.h);
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
    ctx.imageSmoothingQuality = 'high'; // resizing resets it
  }
  const d = src.cropped ? { x: 0, y: 0, w, h } : mediaRect({ x: 0, y: 0, w, h }, s.media!.w, s.media!.h, s.t);
  ctx.drawImage(src.src, d.x, d.y, d.w, d.h);
  const out = kit.lab?.develop(c, { w, h, unit: k, recipe: effect.id, amount: effect.amount, seed: filmSeed(s.media!.id, 0), frame });
  // Exporting without the effect that was asked for would only show once the file is saved: say so now.
  if (!out) throw new Error("This device's graphics couldn't apply the film effect. Turn it off and try again.");
  return { out, w, h };
}

type Overlay = ReturnType<typeof filmOverlay>;

/** The film frames, drawn once: they don't change from one video frame to the next. */
function filmOverlays(o: ExportOpts): Overlay[] {
  const cards = computeSlots(o.format, o.layout);
  return o.film?.map((f, i) => filmOverlay(f, cards[i], o.scale)) ?? [];
}

/** Draw the slots `only` selects (all by default). Slots never overlap, so each can be redrawn on its own. */
function drawSlots(
  ctx: CanvasRenderingContext2D,
  o: ExportOpts,
  rects: Rect[],
  sources: SlotSource[],
  kit: Kit,
  frame = 0,
  only: (i: number) => boolean = () => true,
  repaint = false,
) {
  const k = o.scale;
  o.slots.forEach((s, i) => {
    if (!only(i)) return;
    const src = sources[i];
    const r = scaleRect(rects[i], k);
    // Redrawing over the last frame: reset the slot's box first, or antialiased rounded corners would blend with
    // every previous frame instead of the background.
    if (repaint) {
      ctx.fillStyle = o.background;
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    ctx.save();
    clipSlot(ctx, r, o.layout.radius * k);
    if (s.media && src && s.effect) {
      const { out, w, h } = develop(kit, s, s.effect, src, r, k, frame);
      ctx.drawImage(out, 0, 0, w, h, r.x, r.y, r.w, r.h);
    } else if (s.media && src?.cropped) {
      ctx.drawImage(src.src, r.x, r.y, r.w, r.h);
    } else if (s.media && src) {
      const d = mediaRect(r, s.media.w, s.media.h, s.t);
      ctx.drawImage(src.src, d.x, d.y, d.w, d.h);
    } else {
      ctx.fillStyle = '#1c1c1e';
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    ctx.restore();
    const film = kit.overlays[i];
    if (!film) return;
    // Over the last frame, only the part above the picture: the rest is there already, and the card's outer edge
    // is antialiased, so drawing it again and again would harden it.
    if (repaint) ctx.drawImage(film.canvas, r.x - film.x, r.y - film.y, r.w, r.h, r.x, r.y, r.w, r.h);
    else ctx.drawImage(film.canvas, film.x, film.y);
  });
}

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

const photoSource = (s: SlotState): SlotSource => (s.media?.image ? { src: s.media.image, cropped: false } : null);

function hasVideo(slots: SlotState[]) {
  return slots.some((s) => s.media?.kind === 'video');
}

export async function exportCollage(o: ExportOpts): Promise<ExportResult> {
  // Apply trims up front: from here on a trimmed clip is just a shorter clip that starts later.
  o = { ...o, slots: o.slots.map((s) => (s.media ? { ...s, media: trimmedMedia(s.media, s.trim) } : s)) };
  return hasVideo(o.slots) ? exportVideo(o) : exportImage(o);
}

async function exportImage(o: ExportOpts): Promise<ExportResult> {
  const W = o.format.w * o.scale;
  const H = o.format.h * o.scale;
  const { c, ctx } = makeCanvas(W, H);
  const kit = openKit(o);
  drawBackground(ctx, o);
  drawSlots(ctx, o, pictureRects(o), o.slots.map(photoSource), kit);
  kit.lab?.dispose();
  o.onProgress?.(1);
  const blob = await new Promise<Blob>((res, rej) =>
    c.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode image'))), 'image/jpeg', 0.95),
  );
  return { blob, filename: `collage-${stamp()}.jpg` };
}

interface VideoFeed {
  next(): Promise<SlotSource>;
  /** Free the decoder for now; the next frame reopens it where it left off. */
  release(): Promise<void>;
  close(): Promise<void>;
}

/** Length of one pass of a looping clip. Picture and sound both loop on this, so they stay in sync. */
const loopLength = (m: Media) => Math.max(m.duration, 1 / FPS);

/** The part of the media visible in a slot, in the media's own (display) pixels, rounded to whole pixels. */
function visibleCrop(rect: Rect, m: Media, t: Transform) {
  const d = mediaRect(rect, m.w, m.h, t);
  const k = m.w / d.w;
  const left = clamp(Math.round((rect.x - d.x) * k), 0, m.w - 1);
  const top = clamp(Math.round((rect.y - d.y) * k), 0, m.h - 1);
  return {
    left,
    top,
    width: clamp(Math.round(rect.w * k), 1, m.w - left),
    height: clamp(Math.round(rect.h * k), 1, m.h - top),
  };
}

/**
 * Draw a whole picture into `place` on the canvas, fitted inside it without stretching (as the editor's <video>,
 * object-fit: contain), turned by `rotation` degrees clockwise. The canvas edges crop it. With `place` null the
 * picture fills the canvas exactly (a prepared clip, which is already the slot's picture).
 */
function drawPicture(
  ctx: CanvasRenderingContext2D,
  src: CanvasImageSource,
  w: number,
  h: number,
  rotation: number,
  place: Rect | null,
) {
  const { width: cw, height: ch } = ctx.canvas;
  const turned = rotation % 180 !== 0;
  let p: Rect;
  if (!place) p = { x: 0, y: 0, w: cw, h: ch };
  else {
    const a = turned ? h / w : w / h; // the upright picture's shape
    p = a > place.w / place.h
      ? { x: place.x, y: place.y + (place.h - place.w / a) / 2, w: place.w, h: place.w / a }
      : { x: place.x + (place.w - place.h * a) / 2, y: place.y, w: place.h * a, h: place.h };
    // Only reached if the stated and real shapes differ: the editor shows black bars there too.
    if (p.w < place.w - 0.5 || p.h < place.h - 0.5) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, cw, ch);
    }
  }
  ctx.save();
  ctx.translate(p.x + p.w / 2, p.y + p.h / 2);
  if (rotation) ctx.rotate((rotation * Math.PI) / 180);
  // The five-argument drawImage maps the whole source onto the box, whatever size the browser thinks it is.
  if (turned) ctx.drawImage(src, -p.h / 2, -p.w / 2, p.h, p.w);
  else ctx.drawImage(src, -p.w / 2, -p.h / 2, p.w, p.h);
  ctx.restore();
}

/** Frames for one slot, already cropped to the slot's visible area, from frame `from` onwards. */
interface FrameSource {
  next(): Promise<CanvasImageSource | null>;
  close(): Promise<void>;
}

interface FeedSpec {
  media: Media;
  crop: ReturnType<typeof visibleCrop>;
  width: number;
  height: number;
  /** Where the whole picture goes on the `width`×`height` canvas: the same box the editor gives its <video>. */
  place: Rect;
  total: number;
  /** Where in the clip output frame `f` comes from, looping. */
  timeAt(f: number): number;
  /** Draw the whole frame into the slot, whatever size the decoder says it is (see `prepareClip`). */
  whole: boolean;
  /** For the report: which slot, and whether its clip has been described yet. */
  label: string;
  described?: boolean;
}

/** A failing decoder is reopened this many times in a row before the slot falls back to a <video> element. */
const DECODER_RETRIES = 2;

async function openVideoFeed(
  media: Media,
  rect: Rect,
  s: SlotState,
  total: number,
  slot: number,
  opts: {
    /** Where in the clip output frame `f` comes from. Defaults to looping the clip from its start. */
    timeAt?: (f: number) => number;
    /** The clip is already exactly the slot's picture: map all of it onto the slot, never crop. */
    whole?: boolean;
  } = {},
): Promise<VideoFeed> {
  const { timeAt, whole = false } = opts;
  // Decode only the visible part, at the slot's size but never above the source's own resolution. Decoding the
  // whole zoomed frame could ask for a canvas far beyond iOS's ~16.7 MP limit (5× zoom at 2× output), which fails.
  const crop = visibleCrop(rect, media, s.t);
  const k = Math.min(1, crop.width / rect.w);
  const loopLen = loopLength(media);
  const width = Math.max(2, Math.round(rect.w * k));
  const height = Math.max(2, Math.round(rect.h * k));
  const d = mediaRect({ x: 0, y: 0, w: rect.w, h: rect.h }, media.w, media.h, s.t);
  const kx = width / rect.w;
  const ky = height / rect.h;
  const spec: FeedSpec = {
    media,
    crop,
    width,
    height,
    place: { x: d.x * kx, y: d.y * ky, w: d.w * kx, h: d.h * ky },
    total,
    // Stay a hair inside the clip so the last frame is always found.
    timeAt: timeAt ?? ((f) => media.start + Math.min((f / FPS) % loopLen, Math.max(0, loopLen - 1 / (FPS * 4)))),
    label: `video ${slot + 1}`,
    whole,
  };

  // Safari's hardware decoder can fail partway through a clip ("Decoding task failed"), seen with several iPhone
  // 4K HEVC clips decoding at once. A fresh decoder picks up where the old one stopped, and a clip that keeps
  // failing is read through a <video> element instead — slower, but it plays whatever the preview plays.
  let source: FrameSource | null = null; // opened on the first frame, and again after release()
  let usingElement = false;
  let failures = 0; // in a row
  let firstError: Error | null = null;
  let closed = false;
  let f = 0; // next output frame
  let last: SlotSource = null;
  const label = `video ${slot + 1} (“${media.file.name}”)`;
  const release = async () => {
    const s = source;
    source = null;
    await s?.close().catch(() => {});
  };
  return {
    release,
    async next() {
      for (;;) {
        try {
          source ??= await (usingElement ? openElementSource(spec, f) : openDecoderSource(spec, f));
          if (closed) {
            await source.close().catch(() => {});
            throw new DOMException('Export cancelled', 'AbortError');
          }
          const c = await source.next();
          f++;
          failures = 0;
          if (c) last = { src: c, cropped: true };
          return last;
        } catch (e) {
          if (closed || (e as DOMException).name === 'AbortError') throw e;
          console.warn(`Export: reading ${label} failed at frame ${f}`, e);
          note(`${spec.label}: ${usingElement ? '<video> fallback' : 'decoder'} failed at frame ${f}: ${(e as Error)?.name ?? ''} ${(e as Error)?.message ?? e}`);
          firstError ??= e as Error;
          await source?.close().catch(() => {});
          source = null; // the next pass round the loop reopens it
          if (usingElement) throw new Error(`Couldn't read ${label}: ${firstError.message || firstError}`, { cause: e });
          if (failures < DECODER_RETRIES) failures++;
          else {
            usingElement = true;
            note(`${spec.label}: switching to the <video> fallback`);
          }
        }
      }
    },
    async close() {
      closed = true;
      await release();
    },
  };
}

async function openDecoderSource(spec: FeedSpec, from: number): Promise<FrameSource> {
  const input = new Input({ source: new BlobSource(spec.media.file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error(`No video track in “${spec.media.file.name}”.`);
    if (!spec.described) {
      spec.described = true;
      await describeTrack(spec, track).catch((e) => note(`${spec.label}: couldn't describe it: ${e}`));
    }
    function* times() {
      for (let f = from; f < spec.total; f++) yield spec.timeAt(f);
    }
    // Each frame is drawn whole (rotated as the file says) into the box the editor shows it in, and the slot's
    // edges cut off the rest. No crop is worked out from the frame's stated size: on iPhone, decoded frames can be
    // another size than the file states, and Safari then drew a taller band of the picture squeezed into the slot.
    const samples = new VideoSampleSink(track).samplesAtTimestamps(times());
    const { c, ctx } = makeCanvas(spec.width, spec.height);
    let logged = false;
    return {
      async next() {
        const r = await samples.next();
        const sample = r.value as VideoSample | null | undefined;
        if (!sample) return null; // no frame at this time: the feed keeps showing the last one
        try {
          const frame = sample.toCanvasImageSource();
          const vf = frame as VideoFrame;
          const fw = 'displayWidth' in vf ? vf.displayWidth : (frame as OffscreenCanvas).width;
          const fh = 'displayHeight' in vf ? vf.displayHeight : (frame as OffscreenCanvas).height;
          let rotation = sample.rotation;
          // A decoder that already turned the picture upright: don't turn it again.
          const upright = Math.abs(fw / fh - spec.media.w / spec.media.h) < Math.abs(fh / fw - spec.media.w / spec.media.h);
          if (rotation % 180 !== 0 && upright && Math.abs(fw - fh) > 2) rotation = 0;
          if (!logged) {
            logged = true;
            note(
              `${spec.label}: first frame ${'codedWidth' in vf ? `${vf.codedWidth}×${vf.codedHeight} coded, ` : ''}` +
                `${fw}×${fh} display, rotation ${sample.rotation}${rotation !== sample.rotation ? ' (already applied by the decoder)' : ''}`,
            );
          }
          drawPicture(ctx, frame, fw, fh, rotation, spec.whole ? null : spec.place);
        } finally {
          sample.close();
        }
        return c;
      },
      async close() {
        await samples.return?.(undefined).catch(() => {});
        input.dispose?.();
      },
    };
  } catch (e) {
    input.dispose?.();
    throw e;
  }
}

async function describeTrack(spec: FeedSpec, track: InputVideoTrack) {
  const m = spec.media;
  const [codec, stats, color, hdr, sw, sh, dw, dh, par, config] = await Promise.all([
    track.getCodecParameterString(),
    track.computePacketStats(90),
    track.getColorSpace(),
    track.hasHighDynamicRange(),
    track.getSquarePixelWidth(),
    track.getSquarePixelHeight(),
    track.getDisplayWidth(),
    track.getDisplayHeight(),
    track.getPixelAspectRatio(),
    track.getDecoderConfig().catch(() => null),
  ]);
  // Sizes as the file and the decoder see them: a picture that comes out the wrong shape starts with these disagreeing.
  const aspect =
    config?.displayAspectWidth && config.displayAspectHeight ? `, decoder aspect ${config.displayAspectWidth}:${config.displayAspectHeight}` : '';
  note(
    `${spec.label}: ${m.file.type || '?'} ${(m.file.size / 1e6).toFixed(1)} MB, ${codec ?? track.codec}, ` +
      `${track.codedWidth}×${track.codedHeight} coded, ${m.w}×${m.h} shown, track ${sw}×${sh} square / ${dw}×${dh} display, ` +
      `pixel aspect ${par.num}:${par.den}${aspect}, rotation ${track.rotation}, ` +
      `${stats.averagePacketRate.toFixed(1)} fps, ${(stats.averageBitrate / 1e6).toFixed(1)} Mbps, ` +
      `${m.duration.toFixed(2)} s from ${m.start.toFixed(2)} s, ${hdr ? 'HDR' : 'SDR'} ` +
      `(${color.primaries ?? '?'}/${color.transfer ?? '?'}/${color.matrix ?? '?'}), ` +
      (spec.whole ? `whole frames → ${spec.width}×${spec.height}` : `showing ${spec.crop.width}×${spec.crop.height} of it → ${spec.width}×${spec.height}`),
  );
}

/** Resolve when `target` fires `ok`, reject on `error` or after `ms`. */
function once(target: HTMLMediaElement, ok: string, ms: number, what: string) {
  return new Promise<void>((resolve, reject) => {
    const done = (fn: () => void) => {
      clearTimeout(timer);
      target.removeEventListener(ok, onOk);
      target.removeEventListener('error', onErr);
      fn();
    };
    const onOk = () => done(resolve);
    const onErr = () => done(() => reject(new Error(target.error?.message || `The video couldn't be ${what}.`)));
    const timer = setTimeout(() => done(() => reject(new Error(`The video took too long to be ${what}.`))), ms);
    target.addEventListener(ok, onOk);
    target.addEventListener('error', onErr);
  });
}

/**
 * Frames from a hidden <video> element, seeked to each frame's time. The fallback when WebCodecs can't decode a
 * clip: the browser's own player is a separate decoding path, the one the preview already uses successfully.
 */
async function openElementSource(spec: FeedSpec, from: number): Promise<FrameSource> {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  // In the page but invisible: some browsers don't decode frames for a video that isn't in the document.
  v.setAttribute('aria-hidden', 'true');
  Object.assign(v.style, { position: 'fixed', left: '0', top: '0', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(v);
  const { c, ctx } = makeCanvas(spec.width, spec.height);
  const close = async () => {
    v.removeAttribute('src');
    v.load(); // frees the decoder now rather than at garbage collection
    v.remove();
  };
  try {
    const loaded = once(v, 'loadeddata', 15_000, 'opened');
    v.src = spec.media.url;
    v.load();
    // iOS may not fetch any frames until the video has played; a muted play is always allowed.
    v.play().then(() => v.pause(), () => {});
    await loaded;
    v.pause();
    note(`${spec.label}: <video> fallback opened (${v.videoWidth}×${v.videoHeight}) at frame ${from}`);
    let useFrameCallback = 'requestVideoFrameCallback' in v;
    let f = from;
    return {
      async next() {
        if (f >= spec.total) return null;
        const t = spec.timeAt(f++);
        if (Math.abs(v.currentTime - t) > 1 / (FPS * 8)) {
          const seeked = once(v, 'seeked', 15_000, 'read at this point');
          v.currentTime = t;
          await seeked;
          // 'seeked' can fire before the new frame is ready to draw; wait for it, but don't rely on it arriving.
          if (useFrameCallback) {
            const shown = await Promise.race([
              new Promise<boolean>((r) => v.requestVideoFrameCallback(() => r(true))),
              new Promise<boolean>((r) => setTimeout(() => r(false), 250)),
            ]);
            if (!shown) useFrameCallback = false;
          }
        }
        // The element shows the picture upright, at its own size: draw it whole, like the decoder path.
        drawPicture(ctx, v, v.videoWidth || spec.media.w, v.videoHeight || spec.media.h, 0, spec.whole ? null : spec.place);
        return c;
      },
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}

/**
 * ~16 Mbps at 1080×1920 — well above what Instagram keeps, so their re-encode starts from a clean master.
 * At 2× this grows by k^1.5 (~45 Mbps), not k² (64 Mbps): the extra bits buy little once the encoder has 4× the
 * pixels to spend them on, and a 60 s 2× file stays ~340 MB instead of ~480 MB.
 */
const outputBitrate = (k: number) => Math.round(16_000_000 * k ** 1.5);

interface VideoConfig {
  codec: VideoCodec;
  fullCodecString?: string;
  bitrate: number;
}

/**
 * Finds a codec + profile + bitrate the browser will actually accept at this size. Probing only the codec and size
 * isn't enough: iOS Safari passes `avc` at 2160×3840, then rejects the real config (Baseline profile, ~45 Mbps) once
 * encoding starts. So every candidate is probed exactly as it will be configured, best first.
 */
async function pickVideoConfig(width: number, height: number, ideal: number): Promise<VideoConfig | null> {
  const bitrates = [...new Set([ideal, 30_000_000, 20_000_000, 12_000_000, 8_000_000, 4_000_000].filter((b) => b <= ideal))];
  const codecs: Omit<VideoConfig, 'bitrate'>[] = [
    { codec: 'avc' }, // mediabunny's pick (Baseline): what plays everywhere
    { codec: 'avc', fullCodecString: 'avc1.640033' }, // High @ 5.1: what hardware H.264 encoders prefer at 4K
    { codec: 'avc', fullCodecString: 'avc1.4d0033' }, // Main @ 5.1
    { codec: 'hevc' }, // iPhones encode 4K HEVC in hardware; Instagram and Photos accept it
  ];
  for (const bitrate of bitrates) {
    for (const c of codecs) {
      const ok = await canEncodeVideo(c.codec, { width, height, bitrate, frameRate: FPS, fullCodecString: c.fullCodecString }).catch(
        () => false,
      );
      if (ok) return { ...c, bitrate };
    }
  }
  return null;
}

async function exportVideo(o: ExportOpts): Promise<ExportResult> {
  const k = o.scale;
  const W = o.format.w * k;
  const H = o.format.h * k;
  const longest = Math.max(...o.slots.map((s) => (s.media?.kind === 'video' ? s.media.duration : 0)));
  const duration = Math.min(longest, o.maxDuration);
  const total = Math.max(1, Math.round(duration * FPS));

  note(
    `Export ${W}×${H} (${k}×), ${o.slots.length} slots${o.film ? ', film frames' : ''}: ` +
      o.slots.map((s) => (s.media ? `${s.media.kind}${s.trim ? ' trimmed' : ''}${s.effect ? ` ${s.effect.id} ${Math.round(s.effect.amount * 100)}%` : ''}` : 'empty')).join(', ') +
      `; ${duration.toFixed(2)} s, ${total} frames, sound from ${o.audioFrom === null ? 'none' : `slot ${o.audioFrom + 1}`}`,
  );
  const video = await pickVideoConfig(W, H, outputBitrate(k));
  note(video ? `Encoder probe: ${video.fullCodecString ?? video.codec} at ${(video.bitrate / 1e6).toFixed(0)} Mbps` : 'Encoder probe: nothing fits');
  if (!video) throw new Error(`This browser can't encode ${W}×${H} video. Try the Standard size.`);

  // An encoder that couldn't start is usually busy rather than unsupported (Safari's probe above works by creating one):
  // give the hardware a moment and try once more before giving up.
  for (let attempt = 1; ; attempt++) {
    try {
      return await exportVideoOnce(o, video, duration, total);
    } catch (e) {
      if (!(e instanceof EncoderUnavailableError) || o.signal?.aborted) throw e;
      console.warn('Export: the video encoder could not start', e.cause);
      note(`Encoder wouldn't start (attempt ${attempt}): ${e.message}`);
      if (attempt === 2) {
        throw new Error(
          k > 1
            ? "This phone's video encoder wouldn't start at High quality. Try the Standard size."
            : "This phone's video encoder wouldn't start. Close other apps that use the camera or video, then try again.",
        );
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

/** The video encoder couldn't be created. Not a lack of support: `pickVideoConfig` already made one. */
class EncoderUnavailableError extends Error {
  constructor(cause: unknown) {
    super((cause as Error)?.message ?? String(cause), { cause });
  }
}

async function exportVideoOnce(o: ExportOpts, video: VideoConfig, duration: number, total: number): Promise<ExportResult> {
  const sink = await openOutputFile();
  try {
    const { warning } = await encodeVideo(o, sink, video, duration, total);
    // Cancel tapped during "Finishing…": the file is complete, but the user asked to stop.
    if (o.signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    return { blob: await sink.result(), filename: `collage-${stamp()}.mp4`, warning, release: sink.discard };
  } catch (e) {
    await sink.discard(); // whatever failed — setup included — leaves no file behind
    throw e;
  }
}

async function encodeVideo(
  o: ExportOpts,
  sink: OutputFile,
  video: VideoConfig,
  duration: number,
  total: number,
): Promise<{ warning?: string }> {
  const k = o.scale;
  const rects = pictureRects(o);
  const kit = openKit(o);
  const { c, ctx } = makeCanvas(o.format.w * k, o.format.h * k);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: sink.fastStart }), target: sink.target });
  const videoSource = new CanvasSource(c, {
    codec: video.codec,
    fullCodecString: video.fullCodecString,
    bitrate: video.bitrate,
    keyFrameInterval: 2,
  });
  output.addVideoTrack(videoSource, { frameRate: FPS });

  // One controller for both tracks: the user's Cancel, or a failure in either track, stops the other one too.
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  const checkAborted = () => {
    if (stop.signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
  };
  // Progress is the slower of the two tracks, so the bar doesn't sit at 100% while sound is still encoding.
  let videoDone = 0;
  let audioDone = 1;
  // Watchdog: iOS can accept an encoder config and then never produce a frame, which left export stuck at 0%.
  // Any progress counts as a heartbeat; a long silence ends the export with an explanation.
  let lastBeat = performance.now();
  const report = () => {
    lastBeat = performance.now();
    o.onProgress?.(base + (1 - base) * Math.min(videoDone, audioDone));
  };

  // Optional audio from one video slot.
  let warning: string | undefined;
  let audioTask: (() => Promise<void>) | null = null;
  const audioMedia = o.audioFrom !== null ? o.slots[o.audioFrom]?.media : null;
  if (audioMedia?.kind === 'video' && audioMedia.hasAudio) {
    const audioCodec = await pickAudioCodec();
    if (!audioCodec) {
      warning = "This browser can't encode audio, so the video was saved without sound.";
    } else {
      // Resample/remix to what the encoder was probed with: a mono or 44.1 kHz clip then can't fail a config the
      // probe never checked.
      const audioSource = new AudioBufferSource({
        codec: audioCodec,
        bitrate: QUALITY_HIGH,
        transform: { sampleRate: 48000, numberOfChannels: 2 },
      });
      output.addAudioTrack(audioSource);
      audioDone = 0;
      audioTask = async () => {
        const input = new Input({ source: new BlobSource(audioMedia.file), formats: ALL_FORMATS });
        try {
          const track = await input.getPrimaryAudioTrack();
          if (!track) {
            audioDone = 1;
            return;
          }
          await writeLoopedAudio(audioSource, new AudioBufferSink(track), audioMedia, duration, checkAborted, (p) => {
            audioDone = p;
            report();
          });
        } finally {
          audioSource.close();
          input.dispose?.();
        }
      };
    }
  }

  const feeds: (VideoFeed | null)[] = o.slots.map(() => null);
  const isVideo = (i: number) => feeds[i] !== null;
  // Many clips: shrink each to its slot first, one at a time (see prepareClip), and build the collage from those.
  const videoSlots = o.slots.flatMap((s, i) => (s.media?.kind === 'video' ? [i] : []));
  const twoPass = videoSlots.length >= PREPARE_FROM;
  const prepared: (PreparedClip | null)[] = o.slots.map(() => null);
  const prepFrames = (i: number) => Math.max(1, Math.ceil(loopLength(o.slots[i].media!) * FPS - 1e-6));
  const prepTotal = twoPass ? videoSlots.reduce((n, i) => n + prepFrames(i), 0) : 0;
  // Progress: preparing counts each clip's frames, building counts the output's; both take about as long a frame.
  const base = prepTotal / (prepTotal + total);
  const videoTask = async () => {
    try {
      // Photos don't change: draw them once and from then on redraw only the video slots. Downscaling a 12–48 MP
      // photo 1,800 times (60 s × 30 fps) was most of the per-frame work.
      drawBackground(ctx, o);
      drawSlots(ctx, o, rects, o.slots.map(photoSource), kit, 0, (i) => !isVideo(i));
      for (let f = 0; f < total; f++) {
        checkAborted();
        const frames = await Promise.all(o.slots.map((_, i) => feeds[i]?.next() ?? null));
        // The first frame draws the whole card; after that only the picture in it changes.
        drawSlots(ctx, o, rects, frames, kit, f, isVideo, f > 0);
        if (f === 0) {
          // The encoder is created on the first frame. Safari answers "not supported" when it can't get one, and
          // it couldn't with three iPhone 4K clips' decoders already open. So with frame 0 drawn, free the
          // decoders, start the encoder on its own, and let them reopen from frame 1 alongside it.
          await Promise.all(feeds.map((feed) => feed?.release()));
          // mediabunny closes a released decoder once its read loop notices, and Safari frees it in another process
          // after that: give both a moment so the hardware is actually free.
          if (feeds.some(Boolean)) await new Promise((r) => setTimeout(r, 250));
          await videoSource.add(0, 1 / FPS).catch((e) => {
            throw new EncoderUnavailableError(e);
          });
          note('Encoder started; first frame encoded');
        } else await videoSource.add(f / FPS, 1 / FPS);
        videoDone = (f + 1) / total;
        if ((f + 1) % (FPS * 2) === 0 || f + 1 === total) note(`Frame ${f + 1}/${total}`);
        report();
      }
    } finally {
      videoSource.close();
    }
  };
  const run = async (task: () => Promise<void>) => {
    try {
      await task();
    } catch (e) {
      stop.abort();
      throw e;
    }
  };

  o.signal?.addEventListener('abort', onAbort, { once: true });
  if (o.signal?.aborted) stop.abort(); // Cancel was tapped while we were still setting up
  let stalled = false;
  let watch = 0;
  const stall = new Promise<never>((_, reject) => {
    watch = window.setInterval(() => {
      if (performance.now() - lastBeat < STALL_MS || stop.signal.aborted) return;
      stalled = true;
      note(`Stalled: no progress for ${STALL_MS / 1000} s (video ${Math.round(videoDone * 100)}%, sound ${Math.round(audioDone * 100)}%)`);
      stop.abort();
      reject(
        new Error(
          k > 1
            ? "This phone stopped encoding the High quality video. Try the Standard size."
            : 'Encoding stopped responding. Close other apps and try again.',
        ),
      );
    }, 1000);
  });
  const work = async () => {
    if (twoPass) {
      let done = 0;
      for (const [n, i] of videoSlots.entries()) {
        checkAborted();
        const label = `Preparing clip ${n + 1} of ${videoSlots.length}…`;
        o.onProgress?.(done / (prepTotal + total), label);
        prepared[i] = await prepareClip(o.slots[i], scaleRect(rects[i], k), k, i, prepFrames(i), checkAborted, () => {
          done++;
          lastBeat = performance.now();
          o.onProgress?.(done / (prepTotal + total));
        });
      }
      o.onProgress?.(base, 'Building the collage…');
      lastBeat = performance.now();
    }
    await output.start();
    // Open the feeds one by one, so if one fails the ones already opened are still closed below.
    for (let i = 0; i < o.slots.length; i++) {
      const s = o.slots[i];
      const p = prepared[i];
      if (p) {
        // The prepared clip holds whole frames from the clip's start; keep looping on the clip's real length (as
        // the sound does), taking the frame shown at that moment, so picture and sound can't drift apart.
        const loopLen = loopLength(s.media!);
        const at = (f: number) => (Math.min(p.frames - 1, Math.floor(((f / FPS) % loopLen) * FPS + 1e-6)) + 0.5) / FPS;
        feeds[i] = await openVideoFeed(p.media, scaleRect(rects[i], k), { media: p.media, t: IDENTITY }, total, i, {
          timeAt: at,
          whole: true,
        });
      } else if (s.media?.kind === 'video') feeds[i] = await openVideoFeed(s.media, scaleRect(rects[i], k), s, total, i);
    }
    // Feed both tracks concurrently — the muxer interleaves them and applies backpressure. Wait for both to stop
    // (a failure in one aborts the other) before tearing anything down, then report the first failure.
    const settled = await Promise.allSettled([run(videoTask), audioTask ? run(audioTask) : Promise.resolve()]);
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
    o.onProgress?.(1, 'Finishing…');
    lastBeat = performance.now();
    await output.finalize();
    note('Finished');
  };
  try {
    await Promise.race([work(), stall]);
  } catch (e) {
    // A stalled encoder may never answer: don't wait on it to cancel.
    const cancel = output.cancel().catch(() => {});
    if (!stalled) await cancel;
    // If the user cancelled, a track may have failed with some other error while being torn down: report the cancel.
    if (o.signal?.aborted && !stalled) throw new DOMException('Export cancelled', 'AbortError');
    throw e;
  } finally {
    window.clearInterval(watch);
    kit.lab?.dispose();
    o.signal?.removeEventListener('abort', onAbort);
    const closing = Promise.all(feeds.map((f) => f?.close().catch(() => {})));
    if (!stalled) await closing;
    await Promise.all(prepared.map((p) => p?.discard()));
  }

  return { warning };
}

/**
 * From this many video clips on, each clip is first shrunk to its slot, one at a time, and the collage is built
 * from those. iPhones run out of hardware decoders with several 4K clips decoding at once (three already needed
 * the workaround on the first frame); one clip at a time, then several slot-sized ones, stays well within it.
 */
const PREPARE_FROM = 4;

interface PreparedClip {
  /** The slot's visible part of the clip, at the slot's output size, one loop long. */
  media: Media;
  frames: number;
  discard(): Promise<void>;
}

/** Encode `frames` frames of a slot's clip, cropped and scaled to the slot, into a small MP4 of its own. */
async function prepareClip(
  s: SlotState,
  rect: Rect,
  k: number,
  slot: number,
  frames: number,
  checkAborted: () => void,
  onFrame: () => void,
): Promise<PreparedClip> {
  const media = s.media!;
  const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));
  const w = even(rect.w);
  const h = even(rect.h);
  // Half again the output's bits per pixel: this file is encoded once more, so it shouldn't be where detail goes.
  const ideal = Math.max(4_000_000, Math.round((1.5 * outputBitrate(k) * (w * h)) / (1080 * 1920 * k * k)));
  const config = await pickVideoConfig(w, h, ideal);
  if (!config) throw new Error(`This browser can't encode ${w}×${h} video.`);
  note(`video ${slot + 1}: preparing ${frames} frames at ${w}×${h}, ${config.fullCodecString ?? config.codec} ${(config.bitrate / 1e6).toFixed(1)} Mbps`);

  const feed = await openVideoFeed(media, rect, s, frames, slot);
  const file = await openOutputFile();
  const { c, ctx } = makeCanvas(w, h);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: file.fastStart }), target: file.target });
  const source = new CanvasSource(c, {
    codec: config.codec,
    fullCodecString: config.fullCodecString,
    bitrate: config.bitrate,
    keyFrameInterval: 1,
  });
  output.addVideoTrack(source, { frameRate: FPS });
  let done = false;
  try {
    await output.start();
    for (let f = 0; f < frames; f++) {
      checkAborted();
      const frame = await feed.next();
      if (frame) ctx.drawImage(frame.src, 0, 0, w, h);
      if (f === 0) {
        // As in the main export: start the encoder with the decoder closed, then let it reopen from frame 1.
        await feed.release();
        await new Promise((r) => setTimeout(r, 250));
        await source.add(0, 1 / FPS).catch((e) => {
          throw new EncoderUnavailableError(e);
        });
      } else await source.add(f / FPS, 1 / FPS);
      onFrame();
    }
    source.close();
    await output.finalize();
    const blob = await file.result();
    const prepped = new File([blob], `prepared-${slot + 1}.mp4`, { type: 'video/mp4' });
    const url = URL.createObjectURL(prepped);
    done = true;
    return {
      media: {
        ...media,
        id: `${media.id}-prepared`,
        file: prepped,
        url,
        w,
        h,
        start: 0,
        duration: frames / FPS,
        hasAudio: false,
        audioUnsupported: false,
        image: undefined,
      },
      frames,
      async discard() {
        URL.revokeObjectURL(url);
        await file.discard();
      },
    };
  } finally {
    await feed.close().catch(() => {});
    if (!done) {
      await output.cancel().catch(() => {});
      await file.discard();
    }
  }
}

/** No progress for this long means the encoder or a decoder has hung. Opening 4K clips can take a few seconds. */
const STALL_MS = 20_000;

const EXPORT_PREFIX = 'stack-export-';
/** Export files older than this are leftovers (closed results, killed sessions); newer ones may be another tab's. */
const STALE_MS = 60 * 60 * 1000;

type OutputFile = Awaited<ReturnType<typeof openOutputFile>>;

/**
 * Where the MP4 is written. In the origin's private file system (OPFS) when the browser can write to it, so a long
 * 2× export streams to disk instead of being held in memory (and then copied again into a Blob), which could get
 * the tab killed on iPhone. Falls back to memory where OPFS writes aren't available.
 */
async function openOutputFile(): Promise<{
  target: Target;
  fastStart: false | 'in-memory';
  result(): Promise<Blob>;
  discard(): Promise<void>;
}> {
  try {
    // Safari before 26 has OPFS but no createWritable: check before creating a file we couldn't write.
    if (typeof FileSystemFileHandle === 'undefined' || !('createWritable' in FileSystemFileHandle.prototype)) {
      throw new Error('No OPFS writable streams');
    }
    const root = await navigator.storage.getDirectory();
    // Each result deletes its own file when it's closed. Sweep up only old leftovers (a session killed mid-export):
    // a recent file may belong to an export or result open in another tab.
    for await (const entry of (root as unknown as { keys(): AsyncIterable<string> }).keys()) {
      const made = parseInt(entry.slice(EXPORT_PREFIX.length), 10); // "<ms>-<random>.mp4"
      if (entry.startsWith(EXPORT_PREFIX) && !(Date.now() - made < STALE_MS)) await root.removeEntry(entry).catch(() => {});
    }
    const name = `${EXPORT_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`;
    const handle = await root.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    return {
      // Writes land at explicit byte positions, which the OPFS stream supports, so the MP4 index can go at the
      // end (fastStart: false) instead of buffering the whole file to put it first.
      target: new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }),
      fastStart: false,
      async result() {
        const file = await handle.getFile();
        return file.slice(0, file.size, 'video/mp4');
      },
      async discard() {
        await root.removeEntry(name).catch(() => {});
      },
    };
  } catch {
    const target = new BufferTarget();
    return {
      target,
      fastStart: 'in-memory',
      async result() {
        return new Blob([target.buffer!], { type: 'video/mp4' });
      },
      async discard() {},
    };
  }
}

/** AAC if the browser can encode it (loading the WASM encoder if needed), else Opus, else null. */
async function pickAudioCodec() {
  if (!(await canEncodeAudio('aac'))) {
    try {
      // Instagram wants AAC. If the browser can't encode it natively, lazy-load a WASM AAC encoder.
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
      registerAacEncoder();
    } catch (e) {
      console.warn('Could not load the AAC encoder', e); // e.g. offline before it was ever cached
    }
  }
  return getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48000 });
}

/**
 * Write the clip's sound, looped to fill `duration`. Each pass covers exactly the picture's loop
 * (media.start … media.start + loopLength), measured in samples: buffers are placed by their timestamps,
 * gaps are filled with silence and overlaps trimmed, so sound can't drift from the looping picture.
 */
async function writeLoopedAudio(
  out: AudioBufferSource,
  sink: AudioBufferSink,
  media: Media,
  duration: number,
  checkAborted: () => void,
  onProgress: (p: number) => void,
) {
  // Take the format from the decoded audio, not the track metadata: they differ for HE-AAC (SBR, parametric
  // stereo), and silence must match the real buffers or the encoder rejects the change.
  const probe = sink.buffers(media.start, media.start + loopLength(media));
  const first = await probe.next();
  await probe.return(undefined);
  if (first.done) {
    onProgress(1); // no audio in the looped range
    return;
  }
  const rate = first.value.buffer.sampleRate;
  const channels = first.value.buffer.numberOfChannels;
  const loopLen = loopLength(media);
  const loopSamples = Math.round(loopLen * rate);
  const totalSamples = Math.round(duration * rate);
  let written = 0; // samples written to the output so far

  const writeSilence = async (n: number) => {
    while (n > 0) {
      const len = Math.min(n, rate); // ≤ 1 s per buffer
      await out.add(new AudioBuffer({ length: len, numberOfChannels: channels, sampleRate: rate }));
      written += len;
      n -= len;
    }
    onProgress(written / totalSamples);
  };

  for (let passStart = 0; passStart < totalSamples; passStart += loopSamples) {
    const passEnd = Math.min(passStart + loopSamples, totalSamples);
    for await (const { buffer, timestamp } of sink.buffers(media.start, media.start + loopLen)) {
      checkAborted();
      // Where this buffer belongs in the output, and which of its samples are still needed.
      let at = passStart + Math.round((timestamp - media.start) * rate);
      if (Math.abs(at - written) <= 2) at = written; // rounding noise at a join, not a real gap or overlap
      const from = Math.max(0, written - at); // skip what overlaps already-written audio (or precedes the start)
      if (at + from > written) await writeSilence(Math.min(at + from, passEnd) - written); // fill a gap
      const to = Math.min(buffer.length, passEnd - at); // stop at the end of this pass
      if (to > from) {
        await out.add(sliceAudio(buffer, from, to));
        written += to - from;
        onProgress(written / totalSamples);
      }
      if (written >= passEnd) break;
    }
    // The sound ran out before the picture's loop did: pad with silence so the next pass starts on time.
    if (written < passEnd) await writeSilence(passEnd - written);
  }
}

function sliceAudio(b: AudioBuffer, from: number, to: number): AudioBuffer {
  if (from === 0 && to === b.length) return b;
  const out = new AudioBuffer({ length: to - from, numberOfChannels: b.numberOfChannels, sampleRate: b.sampleRate });
  for (let ch = 0; ch < b.numberOfChannels; ch++) {
    out.copyToChannel(b.getChannelData(ch).subarray(from, to), ch);
  }
  return out;
}

/** Hand the file to the OS share sheet (→ “Save Image/Video” on iOS) or fall back to a download. */
export async function saveResult(r: ExportResult): Promise<'shared' | 'downloaded' | 'cancelled'> {
  // Hosted inside a claude.ai artifact: the sandbox blocks downloads/Web Share, so use its downloads capability.
  const host = (window as unknown as { claude?: { use(n: string): Promise<any> } }).claude;
  if (host) {
    const dl = await host.use('downloads').catch(() => null);
    if (dl) {
      try {
        await dl.save({ filename: r.filename, data: r.blob });
        return 'downloaded';
      } catch (e) {
        if ((e as { code?: string }).code === 'declined') return 'cancelled';
        throw new Error((e as { message?: string }).message ?? 'Save failed');
      }
    }
  }
  const file = new File([r.blob], r.filename, { type: r.blob.type });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  // iPadOS Safari reports a Mac user agent; touch points tell it apart from a real Mac.
  const mobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
  if (nav.canShare?.({ files: [file] }) && mobile) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return 'cancelled';
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(r.blob);
  a.download = r.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return 'downloaded';
}
