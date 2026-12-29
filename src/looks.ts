// What can be done to how a collage looks, split by what it applies to:
//   style:  the whole stack. One choice for the collage, made from the top bar.
//   effect: one photo or clip. Its own choice, made from the bar on the selected card, and it moves with the card.
// The editor builds both pickers from these lists.

import type { FilmBorder } from './film';
import { RECIPES, type RecipeId } from './recipes';

export type StyleId = 'default' | 'film';

export const STYLES: { id: StyleId; label: string }[] = [
  { id: 'default', label: 'Default' }, // cards edge to edge
  { id: 'film', label: 'Film' }, // each card a scanned negative (film.ts)
];

/** The stack's style, with each style's own options. They're kept while another style is on. */
export interface StackStyle {
  id: StyleId;
  film: {
    border: FilmBorder;
    /** 0…1: how heavy the black is. */
    weight: number;
    /** Reshuffles every card's frame. */
    roll: number;
  };
}

/** An effect is a film recipe. The pickable ones, "None" aside, are the list in recipes.ts. */
export type EffectId = RecipeId;
export const EFFECTS: readonly { id: EffectId; label: string }[] = RECIPES;

/** An effect on one photo or clip. */
export interface Effect {
  id: EffectId;
  /** 0…1: how much of it, over the plain picture. */
  amount: number;
}

export const DEFAULT_AMOUNT = 1;

export const DEFAULT_WEIGHT = 0.5;
