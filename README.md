<p align="center">
  <img src="docs/orb.gif" width="160" alt="The Stack orb: a sphere of blue dots that sways, spins and fills in">
</p>

<h1 align="center">Stack</h1>

<p align="center">
  Stack 1 to 5 photos or videos into one 9:16 or 3:4 frame, and export it at full quality.<br>
  Everything happens on your phone. Nothing is uploaded.
</p>

<p align="center">
  <a href="https://albsramos.github.io/stack-collage/"><b>Open Stack →</b></a>
</p>

<p align="center">
  <img src="docs/screens.jpg" alt="Five Stack screens: picking a template, editing, exporting, the finished collage, and the install guide">
</p>

---

## How it feels

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/start.png" width="240" alt="Start screen: the orb forms from dots and reacts to each pick"></td>
    <td align="center" width="33%"><img src="docs/edit.png" width="240" alt="Editor: two photos and a video added, then the video trimmed from 2.5 to 7.5 seconds"></td>
    <td align="center" width="33%"><img src="docs/export.png" width="240" alt="Export: the collage renders dot by dot, then Ready"></td>
  </tr>
  <tr>
    <td valign="top"><b>Pick a template.</b> Choose 1 to 5 cards (up to 4 in 3:4) and a 9:16 or 3:4 frame. The orb forms itself from dots, follows your finger, and reacts differently every time you tap.</td>
    <td valign="top"><b>Fill it.</b> Tap a slot or add several at once. Drag to reposition, pinch to zoom, and reorder or swap any slot. Tap ✂ on a video to keep just the part you want.</td>
    <td valign="top"><b>Export.</b> Your collage assembles itself dot by dot while it renders, then the orb pulses when it's ready. Save goes straight to the share sheet.</td>
  </tr>
</table>

## How many cards

9:16 takes up to 5 cards and 3:4 up to 4, so no card gets thinner than 3:1. Phone photos and videos are mostly portrait, and a thinner card would show only a sliver of each one.

- On the start screen, the last tap wins. Pick 3:4 with 5 cards chosen and the count drops to 4; pick 5 cards in 3:4 and the frame switches to 9:16. A line under the choices says what changed.
- In the editor, tap the title to change the cards or the frame. Fewer cards takes out empty slots first, then cards from the end, and **Undo** puts them back.
- Picked fewer things than cards? **Use 4 cards** (or however many you have) sits next to **Add more**. Picked more than fit? The toast offers to add cards for them.

## Style and effects

**Style** is for the whole stack. Tap the frame icon next to **Export**:

- **Default:** cards edge to edge.
- **Film:** every card gets the black border of a scanned negative. **Strip** is a rounded black mask on pale film, with slivers of sprocket holes; **Black** is a thin, uneven black line on white. No two match: each is generated for its photo or clip and stays with it when you reorder. The shuffle button draws new ones, and a slider sets how thick the black is.

**Effects** are for one photo or video. Tap it, then ✦ in its action bar. **All** gives every card the same one.

- **100 Gold:** a clean, warm Fujifilm look, after Fuji X Weekly's [Fujicolor 100 Gold](https://fujixweekly.com/2022/11/29/fujifilm-x100v-x-trans-iv-film-simulation-recipe-fujicolor-100-gold/) recipe: Classic Negative colour, golden light, muted greens, and only a trace of grain. A slider sets how much.

Each effect is a recipe in `src/recipes.ts`, written with the camera's own settings (film simulation, white balance shift, highlight, shadow, colour, grain). Add an entry there and it's in the app.

## Trim a clip

Select a video and tap ✂ in its action bar, or tap its length in the corner. The bottom panel becomes a filmstrip:

- Drag the blue handles to set where the clip starts and ends. The slot shows the frame under your finger.
- Drag the part between them to slide it along the clip without changing its length.
- When you let go, the slot loops just that part. Times snap to 0.1 s, and a clip can't be shorter than 0.5 s.
- A trimmed clip's length turns blue with a ✂. The trim stays with the clip when you move it, and ↺ brings back the whole clip.

## The orb

The logo is a lit sphere drawn as an [ordered dither](https://en.wikipedia.org/wiki/Ordered_dithering): an 8×8 Bayer matrix decides which squares light up, so the side facing the light is solid and the shadow side breaks into loose specks. It's drawn live on a canvas, so it can move:

| | |
|---|---|
| **Resting** | the light sways and a few specks twinkle |
| **Busy** | the light circles the sphere and the specks orbit it |
| **Progress** | the sphere fills in solid as an export runs |
| **Reacting** | a spin either way, a flick of light, a pulse, a burst of dust, or a re-form, picked at random |

Every change eases from the last one, so fast taps blend instead of jittering. The orb stops drawing when it's off screen and holds still under *Reduce Motion*. The home-screen icons are generated from the same code (`npm run icons`).

## Put it on your Home Screen

Stack is a web app you can install. It opens full screen, works offline, and keeps everything on the device. The app walks you through it (**Use as an app**, under Start), but in short:

- **iPhone, Safari:** Share → **Add to Home Screen** → Add
- **iPhone, Chrome:** Share in the address bar → **Add to Home Screen** → Add
- **Android, Chrome:** ⋮ menu → **Install app**

## Export quality

| | |
|---|---|
| Photos only | JPEG (quality 0.95) at 1080 wide, or 2160 wide with **High quality** |
| Any video | MP4, 30 fps, ~16 Mbps at 1080×1920 (~45 Mbps at 2×), AAC audio. H.264, or HEVC where the browser can't encode H.264 at that size |

- Video is encoded frame by frame with WebCodecs via [Mediabunny](https://mediabunny.dev). There's no screen recording, so no dropped frames.
- Each video is decoded straight to the size it's drawn at, so there's no blurry double scaling.
- The output is as long as the longest clip (after trimming), up to 60 s. Shorter clips loop.
- With 4 or 5 videos, each clip is first shrunk to its slot's size, one at a time, and the collage is built from those. iPhones can't decode that many 4K clips at once; this way only one is ever open. It takes longer, and the export screen says which step it's on.
- The MP4 is written to the browser's private file storage (OPFS) as it's encoded, not held in memory, so long 2× exports don't get the tab killed on iPhone. It's deleted when you close the result. Browsers without OPFS write streams (Safari before 26) fall back to memory.
- **Sound:** pick which video's audio to keep, or turn it off. If the browser can't encode AAC natively, a WASM AAC encoder is loaded on demand.

## Develop

```bash
npm install
npm run dev      # http://localhost:5173, also on your LAN for testing on a phone
npm run build
npm run icons    # regenerate public/icons from the orb
scripts/demos/run.sh  # re-record the "How it feels" PNGs (needs Playwright, Python with Pillow and NumPy, ffmpeg)
```

Built with Vite, React and TypeScript, `vite-plugin-pwa` for offline and install, and `mediabunny` for video decode and encode.

| File | What's in it |
|---|---|
| `src/App.tsx` | screens, editor, gestures, install guide |
| `src/layout.ts` | format sizes, slot geometry, pan and zoom math, shared by preview and export so the preview is exact |
| `src/film.ts` | film frames, generated from a seed; the preview and the exporter share the drawing code |
| `src/looks.ts` | the lists behind both pickers: styles (whole stack) and effects (one photo) |
| `src/recipes.ts` | the film recipes behind the effects, as plain settings: add new looks here |
| `src/filmlook.ts` | draws any recipe: one GPU shader for the preview and the export |
| `src/media.ts` | loading photos and videos (dimensions, rotation, duration, audio) |
| `src/exporter.ts` | canvas rendering, MP4 encoding, save and share |
| `src/Trimmer.tsx`, `src/trim.ts` | the clip trimmer, and the trim math shared with export |
| `src/stale.ts` | loading code split out of the main bundle, with a clear message if the app needs a reload |
| `src/orb.ts` | the orb's drawing code: dither, light, dust |
| `src/Orb.tsx` | the live orb: animation, reactions, intro, finger tracking |
| `src/Previews.tsx` | the collage snapshot, the dot-by-dot export reveal, the empty-slot dot field |
| `src/styles.css` | design tokens (light and dark) and all styles |

## Deploy

Pushing to `main` builds the app and publishes it to the `gh-pages` branch (`.github/workflows/deploy.yml`), served at https://albsramos.github.io/stack-collage/.

## Requirements and limits

- Video export needs WebCodecs: Safari 17+ (iOS 17+), Chrome or Edge 94+.
- iPhone HEVC and Dolby Vision clips decode where the browser supports HEVC. Safari does; desktop Chrome depends on the hardware.
- When you pick several photos on iPhone, iOS shows its own spinner while it prepares the files. Stack can't replace that one; its own loader takes over once the picker closes.
