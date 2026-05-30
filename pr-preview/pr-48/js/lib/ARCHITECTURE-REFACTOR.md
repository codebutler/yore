# pc-ui architecture refactor — proposed shape

Diagnosis from the audit (full report in chat transcript):

- **The tag string in `h("box", ...)` is meaningless at runtime.** `yoga-bind.js` ignores it; `paint.js`'s content dispatch reads `props.text` / `props.icon` / `children` to decide what to draw. Every one of the six canvas widgets passes the literal `"box"`. The dispatch the renderer actually needs is on **content kind**, not tag.
- **The widget impls are ~80% duplicated** across `pc-ui-canvas/` and `pc-ui-dom/`. The shared half is the recipe call and prop marshaling; the divergent half is per-backend resource resolution (icon-URL vs icon-CSS-class) and the element name.
- **Reactivity is per-prop via Solid `effect()`.** Function-valued props get wrapped; static props are set once. Most widgets are fully static — only Button and Label have one reactive prop (the style closure on `variant`).

## Proposed layering

```
                   ┌───────────────────────────────────────┐
                   │  Layer 1 — Primitives (universal)     │
                   │  Box / Text / Image — typed factories │
                   └───────────────────────────────────────┘
                                    ▲
                                    │ returns trees of
                                    │
                   ┌───────────────────────────────────────┐
                   │  Layer 2 — Widgets (universal)        │
                   │  Button, Label, Icon, Stack, Grid     │
                   │  pure functions: props → primitive    │
                   └───────────────────────────────────────┘
                          ▲                       ▲
                          │ consumed by           │ consumed by
                          │                       │
       ┌──────────────────────────┐   ┌──────────────────────────┐
       │ Layer 3a — canvas        │   │ Layer 3b — DOM           │
       │ tree walker → yoga +     │   │ tree walker → elements   │
       │ paint commands           │   │ via emotion css()        │
       └──────────────────────────┘   └──────────────────────────┘
```

The single layer where the WPT adapter already correctly operates
(box trees with style + content kind) becomes the universal seam.

## Layer 1 — primitives

Three plain factories. The `kind` discriminator IS the type. These
match what the renderer actually needs to handle differently — a
container with children, a glyph-measured text leaf, and a pixel-
measured image leaf. Anything else (icon registries, button styling,
labels) is a higher-level concept that composes these.

```js
// js/lib/pc-ui/primitives.js  (new)
export const Box = (style, ...children) => ({ kind: "box", style, children });
export const Text = (style, value) => ({ kind: "text", style, value });
export const Image = (style, src) => ({ kind: "image", style, src });
```

`Image` carries a resolved URL (or data URL). It is NOT an icon —
icon-name → URL lookup happens at the widget layer. The renderer just
loads the bytes, measures the natural aspect ratio, and paints.

No `h()`. No tag dispatch. No `effect()` wrapping at this layer.
Trees are plain JS objects.

## Layer 2 — widgets

Each widget is a pure function — single export, no `defineWidget`,
no per-backend variant. Returns one primitive tree.

```js
// js/lib/pc-ui/widgets/icon.js
import { Image } from "../primitives.js";
import { resolveIconUrl } from "../recipes/icon.js";

// `Icon` is NOT a primitive — it's a thin widget that resolves a
// name from a registry to a URL and hands that to `Image`. The
// registry concern stays at the widget layer where it belongs.
export function Icon({ name, size = 16, color }) {
  return Image({ width: size, height: size, color }, resolveIconUrl(name));
}
```

```js
// js/lib/pc-ui/widgets/button.js  (replaces canvas/ + dom/ pairs)
import { Box, Text } from "../primitives.js";
import { Icon } from "./icon.js";
import { buttonRecipe } from "../recipes/button.js";

export function Button({ label, icon, variant, active, onClick, span }) {
  const recipe = buttonRecipe({ variant });
  const style = {
    ...recipe,
    ...(active ? { state: "active" } : null),
    ...(span > 1 ? { gridColumn: { span } } : null),
    onClick,
  };
  // A button is a Box wrapping either text or an icon — the wrapper
  // carries the recipe's bg/border/padding; the leaf carries content.
  return Box(style, icon ? Icon({ name: icon }) : Text(null, label));
}

// VStack / HStack / Grid all return Box(style, ...children) — no
// content prop, just children. The "stack" concept is recipe-shaped
// flex/grid styling.
```

Apps stop writing `h(...)`. They call widgets directly:

```js
defineApp(() =>
  VStack(
    { padding: 8, gap: 4 },
    Button({ label: "OK", onClick: ok }),
    Button({ label: "Cancel", onClick: cancel }),
  ),
);
```

## Layer 3 — backends

Each backend's renderer is a primitive-tree walker. No `createRenderer`
from Solid; no `h()`. Walk by `kind`.

```js
// js/lib/pc-ui-canvas/render.js  (replaces renderer.js)
function buildCanvasNode(prim) {
  const node = { kind: prim.kind, style: prim.style, props: {}, yoga: createYogaNode() };
  applyStyleToYoga(node.yoga, prim.style);
  if (prim.kind === "text") node.props.text = prim.value;
  if (prim.kind === "image") node.props.imageSrc = prim.src;
  if (prim.kind === "box") {
    node.children = prim.children.map(buildCanvasNode);
    for (const c of node.children) attachYogaChild(node, c);
  }
  return node;
}

// paintContent dispatches on kind: paint text via Skia font, paint
// image via the image cache + draw-with-mask path that paintIconContent
// already uses. Recurse for box. (Today's paintIconContent collapses
// into paintImageContent — same code path, the registry-name lookup
// just moves up to the widget layer.)
```

```js
// js/lib/pc-ui-dom/render.js  (replaces current renderer)
function buildDomNode(prim) {
  if (prim.kind === "text") {
    const el = document.createElement("span");
    el.className = emotionCss(prim.style);
    el.textContent = prim.value;
    return el;
  }
  if (prim.kind === "image") {
    // DOM Image uses the same mask-image / background-image trick as
    // the current Icon DOM widget, just driven by a URL instead of a
    // registry-resolved class.
    const el = document.createElement("span");
    el.className = emotionCss({
      ...prim.style,
      maskImage: `url(${prim.src})`,
      backgroundColor: "currentColor",
      display: "inline-block",
    });
    return el;
  }
  // box
  const el = document.createElement("div");
  el.className = emotionCss(prim.style);
  for (const c of prim.children) el.appendChild(buildDomNode(c));
  return el;
}
```

## Layer 4 — reactivity (no per-node `h()`)

The audit shows static-structure widgets dominate. The proposed shape:

- **Default: tree built once.** Widget runs once, primitive tree
  constructed, backend walks it once. Fast path, no allocations per
  frame.
- **Reactive prop opt-in:** a prop whose value is a function (signal
  getter) becomes a tracked binding. The widget records `{ prop:
"style", get: fn }`; the backend installs a single effect that
  re-resolves that prop and patches the corresponding node in place.

```js
// reactive variant — the widget records the dependency
Button({
  label: "Apply",
  variant: () => (store.editing ? "primary" : "subtle"), // reactive
});
```

The widget detects the function and emits a "reactive binding" hint
in the primitive: `{ kind: "box", style: ReactiveStyle(fn), ... }`.
The backend's tree walker installs `effect(fn)` at attach time and
re-resolves only that one prop on signal change — same granularity as
today, but the static parts pay no setup cost.

## Migration

Multi-week refactor; staged:

1. **Add the new tree, keep the old.** New `js/lib/pc-ui/` for
   primitives + widgets; canvas/dom renderers grow a second entry
   point that consumes primitive trees, alongside the existing `h()`
   path.
2. **Port one app** (Calc — uses Button, Label, Grid; small surface).
   Verify visual equivalence on both backends. Iterate the primitive
   shape until it covers the real cases.
3. **Port the rest** app-by-app. The recipe layer stays untouched, so
   styles don't change.
4. **Remove the old paths** when every app is on the new shape:
   delete `pc-ui-canvas/{button,label,vstack,hstack,grid,icon}`,
   `pc-ui-dom/...` equivalents, `renderer.js`'s Solid `createRenderer`
   call, and the `h()` export.

## What stays

- `pc-ui-recipes/` — recipes are already the right shape. The
  primitive `style` field IS the recipe output. `resolveIconUrl`
  stays here; `resolveIconClass` retires (DOM uses the URL too).
- `paint.js` — content dispatch is already kind-driven.
  `paintIconContent` rename-collapses into `paintImageContent` (same
  cache + draw path; the only difference is where the URL came from).
- `yoga-bind.js` — layout-property handling. Only `createYogaNode`
  needs to drop the `type === "root" | "#text"` special case; once
  primitives are `box | text | image`, there's no `"#text"` to handle.

## What this fixes

- No more `h("box", ...)` boilerplate in widget files. Widgets become
  one-liner pure functions.
- No more `pc-ui-{canvas,dom}/<widget>/` duplication. One impl per
  widget; backends only see primitives.
- Canvas no longer pays the cost of Solid's universal renderer or
  per-prop `effect()` for static widgets.
- Adding a third backend (WebGL, native, ASCII for tests) means
  writing one tree-walker, not porting every widget.
- The boundary between "what's a renderable kind" (box/text/image)
  and "what's a higher-level concept" (button/label/icon/stack) is
  enforced by the type system — you can't accidentally invent a new
  "kind" at the widget level; you can only compose the three
  primitives. Icon moves where it belongs: a widget over Image plus
  a registry lookup, not a renderer concern.
