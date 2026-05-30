# pc-ui architecture refactor — proposed shape

Diagnosis from the audit (full report in chat transcript):

- **The tag string in `h("box", ...)` is meaningless at runtime.** `yoga-bind.js` ignores it; `paint.js`'s content dispatch reads `props.text` / `props.icon` / `children` to decide what to draw. Every one of the six canvas widgets passes the literal `"box"`. The dispatch the renderer actually needs is on **content kind**, not tag.
- **The widget impls are ~80% duplicated** across `pc-ui-canvas/` and `pc-ui-dom/`. The shared half is the recipe call and prop marshaling; the divergent half is per-backend resource resolution (icon-URL vs icon-CSS-class) and the element name.
- **Reactivity is per-prop via Solid `effect()`.** Function-valued props get wrapped; static props are set once. Most widgets are fully static — only Button and Label have one reactive prop (the style closure on `variant`).

## Proposed layering

```
                   ┌───────────────────────────────────────┐
                   │  Layer 1 — Primitives (universal)     │
                   │  Box / Text / Icon — typed factories  │
                   └───────────────────────────────────────┘
                                    ▲
                                    │ returns trees of
                                    │
                   ┌───────────────────────────────────────┐
                   │  Layer 2 — Widgets (universal)        │
                   │  Button, Label, Stack, Grid           │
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

Three plain factories matching the three things `paintContent`
already dispatches on. The `kind` discriminator IS the type.

```js
// js/lib/pc-ui/primitives.js  (new)
export const Box  = (style, ...children) => ({ kind: "box",  style, children });
export const Text = (style, value)       => ({ kind: "text", style, value });
export const Icon = (style, name)        => ({ kind: "icon", style, name  });
```

No `h()`. No tag dispatch. No `effect()` wrapping at this layer.
Trees are plain JS objects.

## Layer 2 — widgets

Each widget is a pure function — single export, no `defineWidget`,
no per-backend variant. Returns one primitive tree.

```js
// js/lib/pc-ui/widgets/button.js  (new — replaces canvas/ + dom/ pairs)
import { Box, Text, Icon } from "../primitives.js";
import { buttonRecipe } from "../recipes/button.js";

export function Button({ label, icon, variant, active, onClick, span }) {
  const recipe = buttonRecipe({ variant });
  const style = {
    ...recipe,
    ...(active ? { state: "active" } : null),
    ...(span > 1 ? { gridColumn: { span } } : null),
    onClick,
  };
  return icon ? Icon(style, icon) : Text(style, label);
}

// VStack / HStack / Grid all return Box(style, ...children) — no
// content prop, just children. The "stack" concept is recipe-shaped
// flex/grid styling.
```

Apps stop writing `h(...)`. They call widgets directly:

```js
defineApp(() =>
  VStack({ padding: 8, gap: 4 },
    Button({ label: "OK",     onClick: ok }),
    Button({ label: "Cancel", onClick: cancel }),
  )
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
  if (prim.kind === "icon") node.props.icon = prim.name;
  if (prim.kind === "box") {
    node.children = prim.children.map(buildCanvasNode);
    for (const c of node.children) attachYogaChild(node, c);
  }
  return node;
}

// paintContent already dispatches on props.text / props.icon / children
// — no change needed.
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
  if (prim.kind === "icon") {
    const el = document.createElement("span");
    el.className = `${emotionCss(prim.style)} px-icon ${resolveIconClass(prim.name)}`;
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
  variant: () => store.editing ? "primary" : "subtle",  // reactive
})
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
  primitive `style` field IS the recipe output.
- `paint.js` — content dispatch is already kind-driven. Only the box
  construction in front of it changes.
- `yoga-bind.js` — layout-property handling. Only `createYogaNode`
  needs to drop the `type === "root" | "#text"` special case; once
  primitives are `box | text | icon`, there's no `"#text"` to handle.

## What this fixes

- No more `h("box", ...)` boilerplate in widget files. Widgets become
  one-liner pure functions.
- No more `pc-ui-{canvas,dom}/<widget>/` duplication. One impl per
  widget; backends only see primitives.
- Canvas no longer pays the cost of Solid's universal renderer or
  per-prop `effect()` for static widgets.
- Adding a third backend (WebGL, native, ASCII for tests) means
  writing one tree-walker, not porting every widget.
- The boundary between "what's a renderable kind" (box/text/icon) and
  "what's a higher-level concept" (button/label/stack) is enforced by
  the type system — you can't accidentally invent a new "kind" at the
  widget level; you can only compose the three primitives.
