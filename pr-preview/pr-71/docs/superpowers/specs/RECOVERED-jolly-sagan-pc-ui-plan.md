# pc-ui plan

> Status: planning document. Decisions herein are commitments from the
> Solid/Preact/React exploration in PR #48; implementation TBD.

## Vision

Build pc-ui: a comprehensive widget library + reactive framework that
becomes the foundation for all pc apps. Apps program against an abstract
widget surface; visuals are owned by the library; the reactive engine is
Solid; and the rendering target is pluggable so the same app code drives
DOM today and at least one non-browser backend (canvas / native / ImGui)
in the future.

Closest analog: Flutter (with Compose Multiplatform's adapter shape) —
widget tree as abstract API, reactive primitives as the state layer,
multiple renderers underneath. Apps don't know which renderer is active.

## Layered architecture

```
        APP CODE
        - Solid function components (createSignal / createMutable / createEffect)
        - Composes pc-ui widgets only (no html``, no createElement directly)
              │
        pc-ui (widget catalog + theme + shell hooks)
        - ~40 widget primitives (props-only call shape via defineWidget)
        - Theme token system (colors, typography, spacing, radius, shadow)
        - Variant grammar (Button variant="op", Label variant="display")
        - Shell hooks (useKeyHandler, useTrayIcon, useDocumentState, …)
              │
        ┌─────┴─────────────────────────┐
        │                               │
   pc-ui-dom                       pc-ui-{native|canvas|imgui}
   - solid-js/universal            - solid-js/universal renderer
     renderer targeting DOM          targeting non-browser surface
   - className/style honored       - className/style ignored (warn-once)
   - Webview = native browser      - Webview = platform webview embed
     (uses host's DOM directly)      (WKWebView / WebView2 / CEF / iframe overlay)
   - css tokens → CSS variables    - tokens → raw rendering values
```

## Foundational decisions

### Reactive engine: Solid

Apps openly use `solid-js`. State via `createMutable` (preferred for
object state) or `createSignal` (for individual values). Effects via
`createEffect`, `onMount`, `onCleanup`. Components run ONCE per
instance; reactive thunks (`() => state.foo`) propagate updates with
fine-grained DOM patching.

Rejected alternatives: Preact + Signals (no first-class custom-renderer
API), React (6× bundle, hooks footguns, async render ceremony with
`flushSync`), Lit (class-based, designed for custom-elements layer not
app reactivity), Van/VanX (tag builders read awkwardly at scale, smallest
ecosystem).

Lit remains a candidate for the existing `cb-*` chrome layer
(`cb-window`, `cb-tabs`, …) — that's a separate decision; not in
pc-ui's app-rendering scope.

### App authoring shape: single-function component + shell config

```js
import { createMutable, onMount, onCleanup } from "solid-js";
import { defineApp, VStack, Label, Button, Canvas, useKeyHandler }
  from "pc-ui";

function MyApp() {
  const state = createMutable({ count: 0 });

  onMount(() => {
    const id = setInterval(() => state.count++, 1000);
    onCleanup(() => clearInterval(id));
  });

  useKeyHandler((e) => {
    if (e.key === " ") { state.count = 0; return true; }
    return false;
  });

  return VStack({ gap: 8, padding: 12 },
    Label({ text: () => `Count: ${state.count}`, variant: "display" }),
    Button({ label: "Reset", onClick: () => state.count = 0 }),
  );
}

export const { create } = defineApp({
  id: "my-app",
  title: "My App",
  size: [240, 200],
  component: MyApp,
});
```

State, effects, keyboard, and view all live in one function. Window
metadata (title, size, etc.) is config on `defineApp` because it
describes the app shell, not the component.

### Widget call shape: props-only, varargs children

```js
Label({ text: "Hello", variant: "display" })
Button({ label: "Click", onClick: handler, variant: "op", active: () => isActive })
VStack({ gap: 8, padding: 12 },
  child1,
  child2,
)
```

JSX-compatible by construction (same shape JSX compiles to). Apps can
later adopt JSX-via-Babel without changing widget bodies — same
`Label({ text, ...})` becomes `<Label text={...}>`.

The `defineWidget` helper in `js/lib/pcfn/widget.js` normalizes:
- varargs children → `props.children` array
- JSX scalar children → wrapped to array

### Reactive thunk pattern

Reactive reads in props pass functions, not values:

```js
Label({ text: () => `Count: ${count()}` })     // ✓ reactive
Label({ text: `Count: ${count()}` })           // ✗ static — count read once
Button({ active: () => state.mode === "x" })   // ✓ reactive boolean
```

This is the cost of Solid's run-once components without JSX. JSX-via-
Babel would compile `{count()}` into the same thunk automatically; until
then, the 6-character tax is the convention.

## Widget catalog

Target: ~40 primitives across these groups. Each is implementable on
DOM (`pc-ui-dom`) and the non-browser renderer.

### Layout (8)
- `VStack`, `HStack` — flex column/row, gap, padding
- `ZStack` — overlay, z-ordered
- `Grid` — CSS-grid-style; cols, rows, gap, span on children
- `ScrollArea` — scrollable region with native-style chrome; virtualization-aware
- `Padding` — uniform/per-edge padding wrapper
- `Spacer` — pushes siblings apart in a Stack
- `Splitter` — draggable divider between two panes

### Text (4)
- `Label` — single-line styled text
- `Heading` — semantic heading levels (h1–h3 equivalents)
- `Paragraph` — multi-line body text
- `Link` — clickable text with `onActivate` (routes to URL handler)

### Input (8)
- `Button` — variants: default, op, eq, primary, danger
- `TextField` — single-line input; bound to a signal/state
- `TextArea` — multi-line input
- `Checkbox` — bound to boolean
- `Radio` / `RadioGroup` — single-selection group
- `Select` — dropdown bound to value
- `Slider` — numeric range; min/max/step
- `ColorPicker`, `DatePicker` — later phase

### Display (6)
- `Image` — DOM `<img>` / native bitmap; src + alt
- `Icon` — references the `px-*` glyph table
- `Progress` — determinate/indeterminate bar
- `Badge` — small inline status marker
- `Avatar` — circular image with fallback initials
- `Divider` — semantic horizontal/vertical separator

### Container (4)
- `Panel` — visually grouped content with optional title
- `Card` — surface with shadow + radius
- `GroupBox` — labeled bordered box (form sections)
- `Frame` — minimal bordered region

### Navigation (5)
- `Tabs` + `Tab` — strip + content area
- `Sidebar` + `SidebarSection` + `SidebarItem` — left-rail nav
- `Tree` + `TreeNode` — collapsible hierarchy
- `Menu` + `MenuItem` + `MenuSeparator` — dropdown / context menus
- `Toolbar` + `ToolButton` + `MenuButton` — strip of tool buttons

### Overlay (5)
- `Dialog` — modal with backdrop, focus trap, Esc
- `Sheet` — slide-up modal (mobile/edge), attached to a parent window
- `Popover` — positioned floating panel; click-outside dismiss
- `Tooltip` — hover/focus brief text
- `ContextMenu` — right-click menu helper

### Data (3)
- `List` — virtualized vertical list of items; `each`, `itemBuilder`, `key`
- `Table` — column-defined tabular data
- `Tree` — hierarchical data (overlaps with Navigation's `Tree` —
  resolve in design)

### Window-shell (3, may live separately from app-level pc-ui)
- `Window`, `Titlebar`, `StatusBar` — pc desktop chrome; possibly stays
  as `cb-*` custom elements and isn't a pc-ui responsibility

### Escape primitives (2)
- `Webview` — universal "browser region"; mount callback receives a DOM
  element on every backend (DOM backend: a div; native backend: a real
  webview embed). The only required primitive for apps that need
  HTML/JS/MediaStream/iframe/WASM.
- `Canvas` — universal "drawing surface"; reactive `draw(ctx)` callback.
  DOM impl uses `HTMLCanvasElement`; native impl uses native canvas.

## Theme & token system

A single token vocabulary, mapped per renderer.

```
Color roles
  fg, fg-muted, fg-disabled, fg-inverse
  bg, bg-elevated, bg-overlay, bg-button
  accent, accent-muted, accent-strong
  danger, warning, success, info
  border, border-strong, divider

Typography
  font-display, font-body, font-ui, font-mono
  text-xs/sm/md/lg/xl/2xl/3xl (size + line-height pairs)

Spacing scale
  space-1 through space-12 (or 0/1/2/3/4/5/6/8/10/12 in pixels)

Radius
  radius-sm, radius-md, radius-lg, radius-pill

Shadow
  shadow-sm, shadow-md, shadow-lg

Animation
  duration-fast, duration-base, duration-slow
  easing-standard, easing-emphasis
```

DOM renderer materializes these as CSS variables on the host shadow
root. Non-DOM renderer reads them as plain JS values when constructing
draw commands. Theme switches (light/dark/high-contrast) update the
token table; widgets re-evaluate via Solid signals.

Apps can override the theme for their window via a `defineApp({ theme })`
config. The pcui's default theme stays uniform across the desktop.

## Variant grammar

Convention: variants are visual tweaks that don't change layout or
interaction. New behavior = new widget.

```js
Button({ label: "C" })                        // default
Button({ label: "÷", variant: "op" })         // operator style
Button({ label: "=", variant: "eq" })         // equals special
Button({ label: "Cancel", variant: "ghost" }) // hollow
```

Each widget declares its supported variants. The library's design
docs list them. Adding a new variant is the encouraged path when an
app needs a new look — it's a 5-minute PR against pc-ui rather than
a per-app CSS rule.

## Escape hatches

Kept, documented, discouraged:

- **`className: string`** — extra CSS class on the rendered DOM element.
  Honored only by `pc-ui-dom`. Non-DOM renderers warn-once in dev,
  ignore in production. App still works on either backend.
- **`style: object`** — inline CSS object. Same treatment as className.

Lint rule (`pc-ui/prefer-variant`) flags both:
> "Prefer a variant. Escape hatches don't survive non-DOM backends. If
> the look you need isn't a variant, propose one in pc-ui."

Per-line opt-out:
```js
// pc-ui-disable-next-line prefer-variant
Label({ text: "...", style: { background: "yellow" } })
```

Stickies-style apps that lean heavily on per-app visuals will reach for
escape hatches more often; that's accepted but the lint message creates
the right gravity.

## Webview as the universal browser region

```js
Webview({
  width: () => state.width,
  height: () => state.height,
  // OR provide src/html for a pure-browser embed (DOM-only convenience):
  src: "https://example.com",
  html: "<canvas>...</canvas>",
  // OR mount: lets the app populate the DOM root directly
  mount: (root) => {
    surf.attachIframe(root);
    return () => surf.detach();  // optional cleanup
  },
  onNavigate: (url) => { /* … */ },   // event hook for embeds with navigation
})
```

**Per renderer:**

- **DOM backend** (`pc-ui-dom`): Webview emits a `<div>` (or `<webview>`
  for isolation). Mount callback gets the div; app does anything DOM.
- **Native / canvas backends**: Webview allocates a platform webview
  embed (WKWebView, WebView2, CEF, or iframe overlay in canvas-only
  mode). The mount callback still receives a DOM element — the browser
  engine provides it inside the embed. Apps don't know the difference.

**Apps that depend on browser features** (Surf, Viewer, Cam, Flick,
Doom, Amp visualizer, Mail's HTML rendering, Paint's drawing surface,
Weave's preview) use `Webview` for that region. They're still pc-ui
apps; only the contents of the webview region are browser-rendered.

**No "browser-only apps" concept.** Every app runs on every renderer
that supports its widgets. An app that uses `Webview` runs anywhere
webview is supported. An app that uses only `Button` / `Label` /
`List` runs on the bare-minimum renderer.

**Capability discovery**: renderers declare what they support.
`pc-ui-canvas-tiny` for embedded contexts might omit Webview;
apps that require it detect at runtime and degrade or refuse to
mount.

## Shell hooks

Inside the app component, apps integrate with the pc shell via hooks:

- `useKeyHandler(fn)` — register a window-key handler
- `useTrayIcon({ icon, onClick })` — system-tray surface
- `useDocumentState({ dirty, path })` — wire into the document-window helpers
- `useWindowTitle(() => derivedTitle)` — reactive title (e.g. dirty marker)
- `useFileOpen(handler)` — file-opener intent for `opens:` manifest apps
- `useUrlScheme(handler)` — `<id>://...` url dispatch
- `useTheme()` — current theme tokens (for advanced widgets)
- `useViewport()` — size of the window content area, reactive

All implemented via Solid's reactive owner scope — registration is once-per-
component-instance, cleanup ties to `onCleanup`.

## Renderer architecture

### pc-ui-dom

- Uses `solid-js/universal`'s `createRenderer({...})` with ~12 DOM
  callbacks (proven in pcfn-solid-universal).
- CSS sheet adopted into each app's cb-body shadow root.
- Tokens exposed as CSS variables on `:host`.
- Pre-existing custom elements (`cb-window`, `cb-tabs`, …) remain on
  Lit (separate decision) and pc-ui-dom uses them for shell chrome.

### pc-ui-canvas (or pc-ui-native, TBD)

- Same `solid-js/universal` createRenderer machinery, different callback
  set: instead of DOM nodes, produces draw-plan tree.
- Frame loop walks the tree, emits draw commands.
- Widget impls are renderer-specific but driven by the SAME widget
  declarations.

The widget catalog is the contract between the abstract API and
each renderer. A renderer is "complete" when it implements every
widget — but partial renderers (no Webview, no DatePicker) are fine for
constrained targets.

### Adding a renderer

1. Implement `solid-js/universal`'s 12 callbacks for the new backend.
2. Implement each widget against the new createElement/setProperty
   primitives (consumed by the widget's `defineWidget(impl)`).
3. Implement the token translator (tokens → renderer values).
4. Declare capabilities (which optional widgets are supported).
5. Apps written against pc-ui run on it without modification.

## Build vs no-build

**Decision: no-build for now.** Apps and the library use Solid's runtime
APIs (`solid-js/h`, `solid-js/html`, or function-call composition via
pc-ui widgets). Reactive thunks (`() => state.x`) are visible.

**Reopen the decision** when one of these becomes true:
- App count grows to where the thunk syntax tax compounds painfully
- A team has a strong JSX preference and is willing to own the build
- The non-browser renderer ships and we want JSX's tree optimization

If/when we add a build step, switch to `babel-preset-solid` with JSX.
App code stays identical except `() => state.x` becomes `{state.x}`
inside JSX — and we get pre-compiled clone templates for better DOM
perf as a bonus.

## App lifecycle integration

`defineApp` continues to wrap `mountWindow` (the existing pc shell API).
That stays — it owns:
- Window placement, sizing, titlebar config
- Singleton/instanceKey caching
- Document-window helpers (for editable file apps)
- Keyboard / tray / shell wiring

The widget tree lives INSIDE the window's cb-body. Solid's `render()`
mounts the component; effects clean up via Solid's owner scope when
the app quits (`onQuit` calls `dispose()`).

## Migration plan

### Phase 0: design spec (2-3 weeks)
- Lock the widget catalog (final names + props for each)
- Lock the token table
- Lock the variant rules
- Document the migration guide for app authors
- Single markdown doc: `docs/pc-ui-spec.md` (this file becomes that)

### Phase 1: foundation (1-2 months)
- Rename `pcfn-solid-universal` → `pc-ui-dom`
- Implement core layout primitives (VStack, HStack, ZStack, Grid, ScrollArea)
- Implement core display primitives (Label, Heading, Button, Icon, Divider)
- Theme + tokens loaded and wired through CSS variables
- Lint rule `prefer-variant`

### Phase 2: pilot app (1-2 months)
- Convert ONE mid-sized app fully to pc-ui. Recommended: **settings-sharing**
  (forms-heavy, varied widgets, real validation, no canvas concerns) or
  **filer** (list + tree + dialogs + statusbar).
- Each missing widget gets added to pc-ui during this phase, with both
  DOM impl AND a stub/placeholder for the eventual canvas/native impl
  signature.
- Surface design problems early; iterate on the catalog.

### Phase 3: expand the widget set + second renderer prototype (3-4 months)
- Implement remaining widgets in pc-ui-dom.
- Start `pc-ui-native` (or `pc-ui-canvas`) with the simpler ~15 widgets
  to prove the multi-backend story end-to-end.
- Pick 3-4 small apps (calc, clock, mines, settings-screensaver) that
  run on BOTH backends as a smoke test.

### Phase 4: app migration (12-18 months, ongoing)
- New apps default to pc-ui.
- Existing apps migrate opportunistically: when touched for features /
  bugfixes, port to pc-ui in the same PR.
- Apps that lean heavily on per-app CSS (Stickies, Butler, Egg) migrate
  later or use heavier escape-hatch volume; their visual identity is
  preserved.
- Media-heavy apps (Surf, Viewer, Cam, Flick, Doom, Paint, Amp) use
  `Webview` for their canvas/iframe/video regions; everything else is
  pc-ui widgets.

### Phase 5: deprecate legacy (TBD)
- Once all apps are migrated, drop the legacy mountWindow-direct path.
- The cb-* component layer may or may not also migrate (separate
  decision around Lit for chrome).

## Open questions / risks

1. **Lit for chrome? Or migrate chrome to Solid components too?**
   The cb-* custom elements (cb-window, cb-tabs, …) work today and are
   independent of app-level reactivity. They could stay as Lit (best
   fit for custom elements) or migrate to Solid (uniformity). Separate
   decision; not blocking pc-ui.

2. **Native renderer: what's the actual target?**
   Options: canvas with our own widget rendering (full control,
   maximum portability, most work); Skia bindings (CanvasKit on web,
   skia-canvas on native); Tauri/native widgets (smallest impl, least
   portable). Decision affects everything downstream.

3. **Virtualized lists.**
   `List` needs to handle 100k+ items efficiently. Solid + fine-grained
   reactivity makes the per-item update cheap, but the virtualization
   itself (computing visible range, recycling DOM nodes) is non-trivial.
   This is one of the hardest widgets to design portably.

4. **Theming for built-in widgets.**
   Some widgets have non-trivial built-in visuals (Dialog backdrop,
   ContextMenu animations, Slider thumb). These need careful theme-
   token vocabulary so apps don't reach for CSS to tweak them.

5. **Capability discovery vs runtime feature detection.**
   Should widgets that aren't supported on a backend throw, render a
   fallback, or be unavailable at import time? Affects how apps reason
   about portability.

6. **Build-step trigger.**
   The no-build constraint is a meaningful commitment. JSX is much
   nicer at scale. We may want to revisit once 10+ apps are on pc-ui.

7. **Animation / transition system.**
   Not in this plan. Will be needed for production-quality widget
   behavior (modal slide-in, hover transitions, list reordering).
   Design decision around imperative vs declarative animations
   (Compose's `animateAsState` vs CSS transitions vs Solid's
   createAnimation).

## What we keep from this branch

- `vendor/solid/` (with `solid-js/universal`) — the foundation.
- `vendor/solid/solid.d.mts` — type-flow fix; applies to all vendors.
- `js/lib/pcfn/widget.js` — `defineWidget` normalization helper.
- `js/lib/pcfn-solid-universal/` — RENAME to `js/lib/pc-ui-dom/` and
  expand into the real library.
- The pattern from `defineApp` + `useKeyHandler` in pcfn-solid-stock.
  Shell hooks expand outward from this.

## What we delete from this branch before merging

- All comparison apps: `calc-van`, `calc-pcui-{lit,solid}`,
  `calc-pcfn-{preact,react,solid-stock}`, `clock-{lit,preact,solid}`,
  `clock-pcfn-{preact,react,solid-stock,solid-universal}`,
  `calc-pcfn-solid-universal`.
- `js/lib/pc-ui-{lit,solid}/` — superseded.
- `js/lib/pcfn-{solid-stock,preact,react}/` — superseded.
- Vendor bundles for `van`, `lit`, `preact`, `react` and their
  associated devDeps. (Solid stays.)

The branch's value going forward is the **architectural proof** (pcfn-
solid-universal's working custom renderer) and the **design lessons**
(this document). The comparison apps were scaffolding for the
exploration — they served their purpose; they don't earn their keep
at runtime.

## Decision summary

| Question | Decision |
|---|---|
| Reactive engine | **Solid** (`solid-js` + `solid-js/universal`) |
| Component shape | Single function component per app |
| Widget API | Props-only, varargs children, `defineWidget` normalized |
| State primitives | Apps openly use Solid (`createMutable`, `createSignal`, …) |
| Effects | Apps openly use Solid (`onMount`, `onCleanup`, `createEffect`) |
| Visual ownership | Library owns; apps select via `variant` |
| Style overrides | `className` / `style` props kept, **discouraged via lint** |
| Browser-region escape | `Webview` widget — universal, not browser-only |
| Drawing surface | `Canvas` widget — universal |
| Renderers | `pc-ui-dom` first; native/canvas second; both via `solid-js/universal` |
| Build step | None for now; revisit when app count justifies JSX |
| Chrome layer (cb-*) | Out of scope; separate decision around Lit |
| Migration cadence | Pilot app fully, then opportunistic per-app |

## References from PR #48 exploration

- `js/lib/pcfn-solid-universal/index.js` — working custom-DOM renderer
  proof-of-concept (~280 lines). The pattern this plan builds on.
- `js/lib/pcfn/widget.js` — `defineWidget` normalization.
- `vendor/solid/entry.mjs` — Solid vendor bundle including
  `solid-js/universal`.
- 4-way clock & calc comparisons (`calc-pcfn-solid-stock`,
  `calc-pcfn-solid-universal`, `calc-pcfn-preact`, `calc-pcfn-react` +
  parallel clocks) — documentation in code form of the framework
  comparison.

This plan is a commitment to the **maximal vision** described in the
PR discussion: Solid as the reactivity layer, pc-ui as a comprehensive
widget library, multi-backend from day one with at least one
non-browser renderer planned, escape hatches available but discouraged,
Webview as the universal browser-region primitive.
