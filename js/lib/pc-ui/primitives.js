// The three universal primitives. Every widget produces a tree of
// these, and every backend (canvas, DOM) consumes the same shape.
//
//   Box   — container with style + children (for layout + paint recursion)
//   Text  — leaf with style + glyph-measured text content
//   Image — leaf with style + pixel-measured image source (raw URL)
//
// The `kind` discriminator IS the type — no tag-string dispatch, no
// hyperscript. A widget call returns a plain JS object tree; backend
// walkers attach reactive bindings for any function-valued prop.
//
// Image carries a resolved URL (file:, http:, data:); the icon-name →
// URL registry lookup happens in the Icon widget, NOT here.

export function Box(style, ...children) {
  // `children` may include nested arrays (from spread of a Children
  // helper / .map() output); flatten one level so backends always see
  // a flat list of primitives. Nulls / false / undefined are filtered.
  const flat = [];
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) {
      for (const cc of c) if (cc != null && cc !== false) flat.push(cc);
    } else {
      flat.push(c);
    }
  }
  return { kind: "box", style, children: flat };
}

export function Text(style, value) {
  return { kind: "text", style, value };
}

export function Image(style, src) {
  return { kind: "image", style, src };
}
