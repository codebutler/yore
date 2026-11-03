// A widget's state styles in two layers (pure, headless). A widget has its
// own looks for its states (a button face's hover wash, a row's selected
// fill, a field's focus ring), written as it builds and again whenever it
// restyles itself (a Button's look changing). Whoever uses the widget lays
// looks of their own over those (`hover(style)`, `active(style)`, a Wrench
// control's Hover and Pressed rows). The kernel keeps the two apart and
// writes their composition as the one `paint.states` both renderers read, so
// a widget restyling itself never wipes a caller's looks, and a caller's
// look taken away shows the widget's own again.

import type { NamedPaintStates, PaintRefinementState } from "../../platform/renderer/types.ts";

/** One state's refinement with `next` laid over `under`: what `next` sets
 *  wins, the rest of `under` stays. A `next` that chooses a background (and
 *  no wash of its own) replaces the wash `under` laid over its old fill. */
export function layerRefinement(
  under: PaintRefinementState | undefined,
  next: PaintRefinementState,
): PaintRefinementState {
  const { overlay: wash, ...rest } = under ?? {};
  const kept =
    next.background !== undefined && next.overlay === undefined
      ? rest
      : { ...rest, ...(wash === undefined ? {} : { overlay: wash }) };
  return { ...kept, ...next };
}

/** The states a renderer paints: `own` with `overrides` over it, state by
 *  state. A state with no override (or an empty one) is `own`'s exactly, and
 *  with no overrides at all the result IS `own`. Undefined means no states. */
export function composeStateLayers(
  own: NamedPaintStates | undefined,
  overrides: NamedPaintStates,
): NamedPaintStates | undefined {
  const names = Object.keys(overrides) as (keyof NamedPaintStates)[];
  if (!names.some((name) => Object.keys(overrides[name] ?? {}).length > 0)) return own;
  const out: { -readonly [K in keyof NamedPaintStates]: NamedPaintStates[K] } = { ...own };
  for (const name of names) {
    const look = overrides[name];
    if (!look || Object.keys(look).length === 0) continue;
    out[name] = layerRefinement(own?.[name], look);
  }
  return out;
}
