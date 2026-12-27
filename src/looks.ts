// What can be done to how a collage looks, split by what it applies to:
//   style:  the whole stack. One choice for the collage, made from the top bar.
//   effect: one photo or clip. Its own choice, made from the bar on the selected card, and it moves with the card.
// The editor builds both pickers from these lists.

import type { FilmBorder } from './film';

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
    /** Reshuffles every card's frame. */
    roll: number;
  };
}

export type EffectId = 'none' | 'film';

/**
 * `soon` effects are listed but can't be picked. To ship one: draw it in the editor's slot, in `snapshot` and in the
 * exporter's `drawSlots` (between the picture and its film frame), then drop the flag.
 */
export const EFFECTS: { id: EffectId; label: string; soon?: boolean }[] = [
  { id: 'none', label: 'None' },
  { id: 'film', label: 'Film', soon: true },
];
