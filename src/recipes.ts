// The looks a photo or clip can be given, written the way Fujifilm recipes are: a film simulation, then the camera's
// own settings on top. The shader in filmlook.ts can draw any of them.
//
// To add a look, add an entry to RECIPES: the picker, the preview and the export all read from it. A look that starts
// from a film simulation not listed yet also needs an entry in SIMULATIONS.

/** What to do to one family of colours. */
interface Band {
  /** Turn the hue, degrees: positive goes red → yellow → green → blue. */
  hue: number;
  /** Times this much colour. */
  sat: number;
  /** Times this much brightness. Greys are left alone. */
  lum: number;
}

/** A film simulation: the character a recipe starts from. */
export interface Simulation {
  /** Contrast around mid grey: 1 leaves it as it was. */
  contrast: number;
  /** Colour added in the shadows and in the highlights, as r, g, b. Small numbers: 0.01 already shows. */
  shadowTint: [number, number, number];
  highlightTint: [number, number, number];
  bands: { red: Band; yellow: Band; green: Band; cyan: Band; blue: Band; magenta: Band };
}

/** Matched by eye to how each simulation looks: Fujifilm doesn't publish theirs. */
const SIMULATIONS = {
  // Classic Negative: firm contrast and held-back colour. Shadows lean cool and green, highlights warm. Reds go deep,
  // foliage goes muted and a little yellow, and skies lean cyan.
  classicNegative: {
    contrast: 1.12,
    shadowTint: [-0.010, 0.004, 0.006],
    highlightTint: [0.010, 0.002, -0.014],
    bands: {
      red: { hue: 2, sat: 0.88, lum: 0.96 },
      yellow: { hue: -5, sat: 0.92, lum: 1.0 },
      green: { hue: -8, sat: 0.72, lum: 0.95 },
      cyan: { hue: -5, sat: 0.80, lum: 0.96 },
      blue: { hue: -10, sat: 0.82, lum: 0.95 },
      magenta: { hue: 4, sat: 0.85, lum: 0.97 },
    },
  },
} satisfies Record<string, Simulation>;

/** The camera's settings, on the camera's own scales. */
export interface Recipe {
  id: string;
  label: string;
  simulation: keyof typeof SIMULATIONS;
  /** Stops. The photo is already exposed, so this is a nudge, not the exposure compensation a recipe page suggests. */
  exposure: number;
  /** White balance shift, -9…9. Red below 0 is cyan; blue below 0 is yellow. */
  wb: { red: number; blue: number };
  /** Tone curve, -2…4. Highlight: lower holds more detail in bright areas. Shadow: lower opens up dark areas. */
  highlight: number;
  shadow: number;
  /** Colour, -4…4. */
  color: number;
  /** 0 none, 1 weak, 2 strong. */
  grain: number;
}

export const RECIPES = [
  {
    id: 'gold100',
    label: '100 Gold',
    simulation: 'classicNegative',
    exposure: 0.08,
    wb: { red: 2, blue: -4 },
    highlight: -1,
    shadow: -1,
    color: 2,
    grain: 0,
  },
] as const satisfies readonly Recipe[];

export type RecipeId = (typeof RECIPES)[number]['id'];

export const recipe = (id: RecipeId): Recipe => RECIPES.find((r) => r.id === id)!;
export const simulation = (r: Recipe): Simulation => SIMULATIONS[r.simulation];
