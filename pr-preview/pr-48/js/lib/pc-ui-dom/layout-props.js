// DOM-side layout-prop translator. Layout props (`gridCol`, `gridRow`,
// `alignSelf`, `span`) are accepted by every widget impl and emitted as
// inline-style fragments here. Visual styling (variants, hover, etc.)
// stays in recipes / emotion classes; layout props bypass recipes
// because they describe HOW THE WIDGET POSITIONS ITSELF in its parent,
// not how it looks.

import { placementToCss } from "../pc-ui-recipes/grid.js";

// Returns "grid-column: ...; grid-row: ...; align-self: ...; ..."
// or an empty string. Designed to be concatenated with other
// inline-style fragments (the widget impl may have its own).
export function layoutStyleString(p) {
  const parts = [];

  // `span` is the legacy shorthand for `gridCol: { span: N }`. Honored
  // alongside the new explicit grid-placement props.
  if (p.gridCol == null && p.span) {
    parts.push(`grid-column: span ${p.span}`);
  } else if (p.gridCol != null) {
    const v = placementToCss(p.gridCol);
    if (v) parts.push(`grid-column: ${v}`);
  }
  if (p.gridRow != null) {
    const v = placementToCss(p.gridRow);
    if (v) parts.push(`grid-row: ${v}`);
  }
  if (p.alignSelf) parts.push(`align-self: ${p.alignSelf}`);
  if (p.justifySelf) parts.push(`justify-self: ${p.justifySelf}`);

  return parts.join("; ");
}
