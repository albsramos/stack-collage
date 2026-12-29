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
  // Classic Negative: firm contrast and held-back colour. Shadows lean cool and green, highlights warm. Reds go
  // to terracotta, foliage goes muted and a little blue, and skies go dusty.
  classicNegative: {
    contrast: 1.12,
    shadowTint: [-0.010, 0.004, 0.006],
    highlightTint: [0.010, 0.002, -0.014],
    bands: {
      red: { hue: 2, sat: 0.78, lum: 0.98 },
      yellow: { hue: -3, sat: 0.74, lum: 0.98 },
      green: { hue: 5, sat: 0.60, lum: 0.95 },
      cyan: { hue: 6, sat: 0.66, lum: 0.96 },
      blue: { hue: -4, sat: 0.70, lum: 0.95 },
      magenta: { hue: 4, sat: 0.72, lum: 0.97 },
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
  /** 0 none, 1 weak, 2 strong. In between is fine: 0.5 is barely there. */
  grain: number;
}

export const RECIPES = [
  // Fuji X Weekly's Fujicolor 100 Gold: https://fujixweekly.com/2022/11/29/fujifilm-x100v-x-trans-iv-film-simulation-recipe-fujicolor-100-gold/
  {
    id: 'gold100',
    label: '100 Gold',
    simulation: 'classicNegative',
    exposure: 0.2,
    wb: { red: 4, blue: -5 },
    highlight: -2,
    shadow: 1,
    color: 3,
    grain: 0.5, // the recipe says strong; a trace is enough to keep it clean
  },
] as const satisfies readonly Recipe[];

export type RecipeId = (typeof RECIPES)[number]['id'];

export const recipe = (id: RecipeId): Recipe => RECIPES.find((r) => r.id === id)!;
export const simulation = (r: Recipe): Simulation => SIMULATIONS[r.simulation];
