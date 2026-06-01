# pc-ui v2 — fresh-start design spec

> **Status:** spec / pre-implementation
> **Supersedes:** the in-progress refactor on branch `claude/jolly-sagan-aH8AO` (archived as proof of concept; see "Lessons from v1" section below)
> **Related:** canvas backend → separate spec (`2026-05-31-pc-ui-canvas-design.md`)

## Vision

A web-served desktop SPA where every app is a **pure declarative description** of UI + business logic, composed from a rich widget catalog and a small set of curated services. Apps run inside hardened **SES Compartments** and have no access to DOM globals, network primitives, or storage APIs. The only way an app touches the page is by returning a widget tree; the only way an app touches I/O is by importing curated `pc-os/*` modules whose surface is shaped by the framework.

If this works, "writing an app for pc" looks like writing a Flutter app: import widgets, compose them, no styling boilerplate, no DOM, no perf workarounds. The hosting infrastructure (DOM, Shadow roots, emotion, drag/resize/cluster wiring) becomes invisible to app authors.

**Source language: TypeScript + JSX**, with **no build step**. The repo ships `.ts` / `.tsx` files; a service worker transpiles them on the fly via vendored sucrase WASM. See "Architecture → Source language" for the full mechanism — this lands in Phase 0 before everything else.

## Goals

1. **Rich semantic widget catalog (~63: 10 primitives + 49 universal widgets + 4 DOM-only).** Primitives are thin wrappers over browser-native elements (`Input`, `TextArea`, `Checkbox`, `Radio`, `Range`, `NativeSelect`, `FileInput`, plus `Box`/`Text`/`Image`/`Canvas`) — the browser handles IME, mobile keyboards, accessibility, form submission. Universal widgets compose primitives and work on every backend; only four widgets (`RichTextEditor`, `CodeEditor`, `Video`, `Webview`) are DOM-only because they wrap heavyweight DOM-specific subsystems. Apps almost never need inline `style: {}` because the catalog provides the right shape for the right job (`ListTile`, `FormField`, `Card`, `Sidebar`, `Statusbar`, etc.). When they do need bespoke styling, `styled(Base, {...})` is the escape.
2. **Zero DOM API access in app code.** Apps run in SES Compartments where `document`, `window`, `Element`, `XMLHttpRequest`, `IndexedDB`, etc. are not in scope. Apps physically cannot reach the DOM — not even if they try.
3. **Webview `onLoad` callback is the only DOM seam.** Apps that drive foreign HTML (Surf, Mail body preview, Text markdown preview) get a reference to the iframe's contentWindow inside `onLoad`. The lint + module-map setup carves out exactly this one path; everywhere else, DOM is unreachable.
4. **Lightly-styled apps.** App code reads as widget composition + business logic + service calls. No 50-line `bodyStyle = {...}` objects at module top. No `el.classList.add(...)` for state. No `document.createElement(...)` for structure.
5. **Behavioral parity with the current desktop.** Every window-chrome feature (drag, resize, modal, sheet, dock, cluster, sticky, alwaysOnTop, utility, document-mode, noTitlebar, dragAnywhere) works from day one via the `Window({...})` widget's prop surface.
6. **App-driven catalog rollout.** Build widgets only as apps need them. Filer first, then Calc, Text, Mail, Page+Sheet, Calendar+Viewer, then the long tail. The "what variants does Tabs need" question is answered by which apps actually use Tabs.

### CSS model: widget styles ARE `style: {}` objects

There are no CSS strings inside widgets. Each widget renders `Box` / `Text` / etc. with `style: {}` objects; emotion turns those into hashed class names at runtime. No `injectGlobalCss(WIDGET_CSS)`, no `*Sheet()` exports, no `app-styles.js` adoption plumbing. The widget IS its style objects.

```js
// js/lib/pc-ui/widgets/sidebar.js — illustrative
export function SidebarItem(props) {
  return Box({
    style: {
      padding: "4px 8px",
      cursor: "var(--cursor-pointer)",
      "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
      ...(props.active && { background: "rgb(var(--c-accent) / 0.2)", color: "rgb(var(--c-accent))" }),
    },
    onClick: () => props.onSelect?.(props.value),
  }, props.label);
}
```

The ONLY CSS files in the project are the three globals — `tokens.css` (custom properties), `cursors.css` (URL vars), `reset.css` (universal `*` reset, default font, body-text selectability) — because emotion can't express `:root`-scoped custom properties or `*`-universal selectors. Everything else lives in widget `style: {}` blocks.

### Shadow DOM: kept, but cheap

Per-window Shadow DOM stays — but it costs far less in v2 than it did in v1, because the rich widget catalog removes the things that drove v1's Shadow DOM complexity:

- **No CSS strings → no `*Sheet()` plumbing.** The `chromeSheet()`/`sidebarSheet()`/`toolbarSheet()`/`emptySheet()`/etc. collect-and-adopt pattern from v1's `app-styles.js` is gone. Emotion's per-window instance is configured with the shadow root as its `container`; hashed-class insertion goes directly into the shadow's style cache. No constructable sheets to maintain.
- **No `shadow-selection.js` bridging.** Contenteditable lives inside a `RichTextEditor` widget (wraps its own contenteditable + Selection model + command dispatcher); the code-editing sibling `CodeEditor` widget wraps CodeMirror (carries from `js/code-editor.js`). Both widgets own their selection model internally and synthesize a `SelectionInfo` object for apps; apps don't reach for `document.getSelection()` — and couldn't anyway under SES.
- **No `document.activeElement` quirks for apps.** Apps consume widget-provided `onFocus`/`onBlur` props; they don't query focus state through DOM APIs (which they can't anyway under SES).
- **`composedPath()` walks** survive in ~30 LOC of system code for cross-window drag handlers. Apps never see them.

**Total v2 Shadow DOM cost: ~60 LOC** of `attachShadow` + emotion-instance binding + a few `composedPath` walks in system code. The defense-in-depth benefit (CSS isolation against browser extensions, framework bugs, future third-party widget libs) earns its keep at that price.

The combination: SES blocks JS-level DOM access; emotion-per-shadow scopes CSS; Shadow DOM provides the physical CSS isolation boundary for free.

## Non-goals

- **Canvas-rendering backend** (the renderer that paints every widget to a single canvas surface — the path that lets pc-ui run in a Tauri/native-mobile shell with no DOM). Out of scope; tracked in `2026-05-31-pc-ui-canvas-design.md`. The `Canvas` primitive *is* in this spec — apps that paint their own pixels (Paint surface, Slide stage, Amp viz, Conway, Tetris, …) draw to its Skia surface.
- **Animation primitives beyond CSS.** Apps express animations through emotion `style: {}` using the full CSS animation/transition/transform vocabulary — `transition`, `animation`, `@keyframes`, `transform`, `transform-origin`, `transition-delay`, `animation-iteration-count`, `animation-fill-mode`, `animation-play-state`, hover-triggered transitions, attribute-selector-driven transitions, the works. Reactive style props let signal changes drive CSS animations. A single `Transition` widget handles enter/exit animations for mount/unmount cases (modal fade-out, toast slide-out) where CSS alone can't animate a node that's already gone from the DOM. No `useAnimation()` hook, no JS tweening primitives.
- **Performance optimization.** Explicitly out of scope for v1. The framework prioritizes correctness, ergonomics, and the "no DOM in apps" property over raw speed. SES Compartments add some startup overhead per app; the per-window emotion instance has hash-lookup cost; the catalog's reactive widgets re-render on signal changes. All of these will be revisited only if real-use shows them blocking.
- **Backwards compatibility with current apps.** The current branch's apps are throw-and-replace. Business logic copies over; UI code is rewritten from scratch against the new catalog.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│ index.html + js/system/  (NOT sandboxed; can touch DOM)     │
│  ├─ boot.js                                                 │
│  ├─ sandbox-host.js     ── spawns SES Compartments per app  │
│  ├─ registry.js                                             │
│  ├─ window-manager/     ── focus, modal/sheet, drag, dock   │
│  ├─ desktop/            ── icon layout, marquee             │
│  ├─ taskbar/                                                │
│  ├─ start-menu/                                             │
│  ├─ dialog-host.js                                          │
│  └─ services backing pc-os/* (vfs, network, identity, ...)  │
│                                                             │
│  System chrome BUILT FROM widgets (uses pc-ui catalog).     │
│  Lint rule: `document`/`window`/raw DOM allowed ONLY here.  │
└─────────────────────────────────────────────────────────────┘
                              │ spawns
                              ▼
┌─────────────────────────────────────────────────────────────┐
│ SES Compartment — one per launched app                       │
│  endowments: {}                                              │
│  module map:                                                 │
│    "pc-ui"               → js/lib/pc-ui-dom/index.js         │
│    "pc-os/vfs"           → js/lib/pc-os/vfs.js               │
│    "pc-os/network"       → js/lib/pc-os/network.js           │
│    "pc-os/identity"      → js/lib/pc-os/identity.js          │
│    "pc-os/mail"          → js/lib/pc-os/mail.js              │
│    "pc-os/buddies"       → js/lib/pc-os/buddies.js           │
│    "pc-os/storage"       → js/lib/pc-os/storage.js           │
│    "pc-os/time"          → js/lib/pc-os/time.js              │
│    "pc-os/lifecycle"     → js/lib/pc-os/lifecycle.js         │
│    "pc-os/bus"           → js/lib/pc-os/bus.js               │
│    "pc-os/dialog"        → js/lib/pc-os/dialog.js            │
│    "pc-os/files"         → js/lib/pc-os/files.js             │
│    "pc-os/notifications" → js/lib/pc-os/notifications.js     │
│    "pc-os/clipboard"     → js/lib/pc-os/clipboard.js         │
│    "pc-os/tray"          → js/lib/pc-os/tray.js              │
│    "pc-os/intent"        → js/lib/pc-os/intent.js            │
│    "pc-os/audio"         → js/lib/pc-os/audio.js             │
│    "pc-os/midi"          → js/lib/pc-os/midi.js              │
│    "pc-os/canvas"        → js/lib/pc-os/canvas.js            │
│    "pc-os/window"        → js/lib/pc-os/window.js            │
│    "pc-os/keyboard"      → js/lib/pc-os/keyboard.js          │
│    "pc-os/media"         → js/lib/pc-os/media.js             │
│    "pc-os/menu"          → js/lib/pc-os/menu.js              │
│    "pc-os/wallpaper"     → js/lib/pc-os/wallpaper.js         │
│    "pc-os/screensaver"   → js/lib/pc-os/screensaver.js       │
│    "pc-os/net-fs"        → js/lib/pc-os/net-fs.js            │
│    "pc-os/net-web"       → js/lib/pc-os/net-web.js           │
│    "pc-os/wren"          → js/lib/pc-os/wren.js              │
│    "pc-os/yjs"           → js/lib/pc-os/yjs.js               │
│    "pc-os/pdf"           → js/lib/pc-os/pdf.js               │
│    "pc-os/llm"           → js/lib/pc-os/llm.js               │
│    "pc-os/worker"        → js/lib/pc-os/worker.js            │
│    "pc-os-widgets/files"  → js/lib/pc-os-widgets/files.js    │
│    "pc-os-widgets/collab" → js/lib/pc-os-widgets/collab.js   │
│                                                              │
│  // js/apps/<id>/index.js, loaded into the compartment       │
│  import { Window, Sidebar, ListView } from "pc-ui";          │
│  import { vfs } from "pc-os/vfs";                            │
│  import { onReceive } from "pc-os/intent";                   │
│  import { onBeforeQuit } from "pc-os/lifecycle";             │
│                                                              │
│  export function App() {                                     │
│    onReceive((slot) => /* update reactive open-set */);      │
│    onBeforeQuit(() => persistState());                       │
│    return Window({...}, Sidebar({...}), ListView({...}));    │
│  }                                                           │
└─────────────────────────────────────────────────────────────┘
                              │ returns
                              ▼
┌─────────────────────────────────────────────────────────────┐
│ Widget tree (pure data — emitted by app)                    │
└─────────────────────────────────────────────────────────────┘
                              │ rendered by
                              ▼
┌─────────────────────────────────────────────────────────────┐
│ pc-ui-dom renderer (Solid universal renderer)                │
│  - per-window emotion css() instance, bound to shadow root   │
│  - mounts into Shadow DOM (defense-in-depth CSS isolation)   │
│  - Real DOM under the hood; app never sees it                │
└─────────────────────────────────────────────────────────────┘
```

### Source language: TypeScript + JSX, no build step

The repo ships **`.ts` and `.tsx` source files**, served as-is from disk by GitHub Pages. The browser sees only JS — a **service worker transpiles `.ts` / `.tsx` requests on the fly** via a vendored WASM transpiler (sucrase, ~200 KB). The "no build step" rule is preserved: there is no on-disk compile before commit, before push, before deploy. The transpile happens in the user's browser, once per file, on demand.

This is the **foundational dev-loop decision** and lands in Phase 0 before anything else — every later phase writes `.ts` / `.tsx` directly.

**How it works:**

```js
// sw.js — extends the existing service worker
import { transform } from "/vendor/sucrase/sucrase.mjs";

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.endsWith(".ts") || url.pathname.endsWith(".tsx")) {
    e.respondWith(transpileAndServe(e.request));
  }
});

async function transpileAndServe(req) {
  // Caching is disabled initially — transpile every request.
  // Add a cache layer later (keyed on file mtime via ETag from the
  // dev server, or content hash) once the rest of the system settles.
  const src = await (await fetch(req)).text();
  const out = transform(src, {
    transforms: ["typescript", "jsx"],
    jsxRuntime: "automatic",
    jsxImportSource: "/js/lib/pc-ui",       // resolves /js/lib/pc-ui/jsx-runtime.js
    production: false,                       // keep readable output + inline source maps
  });
  return new Response(out.code, {
    headers: { "Content-Type": "text/javascript" },
  });
}
```

Apps and pc-ui write JSX natively:

```tsx
// js/apps/calc/index.tsx
import { Window, VStack, Button, Label } from "pc-ui";
import { storage } from "pc-os/storage";

export function App() {
  const [display, setDisplay] = createSignal("0");
  return (
    <Window title="Calculator" width={240} height={320} singleton>
      <Label>{display()}</Label>
      {/* ...button grid */}
    </Window>
  );
}
```

**JSX runtime.** `pc-ui` exports a `jsx-runtime.js` module that re-exports Solid's automatic JSX runtime (`jsx`, `jsxs`, `Fragment`). Sucrase emits the `jsxImportSource`-relative import; the browser resolves it the same way it resolves any pc-ui import.

**SW activation gotcha.** First-load: the SW registers but doesn't control the page until the next navigation. Boot script does `if (!navigator.serviceWorker.controller) location.reload()` after registration to ensure the SW intercepts before any `.ts` request fires.

**Caching policy.** Disabled in Phase 0 — every request transpiles fresh. The dev server already sends `Cache-Control: no-store`, so HTTP-level caching is also off in dev. Once the catalog is stable and transpile time becomes noticeable, add a per-file cache keyed on response ETag (or content hash). Until then, transparent re-transpile keeps the dev experience identical to today's "edit + reload" loop.

**Type checking.** `tsconfig.json` replaces `jsconfig.json`. `bunx tsc --noEmit` runs in CI exactly as before — it doesn't emit anything, just verifies types. Apps and pc-ui ship `.tsx` + `.ts`; no `.js` artifacts.

**`bun test`.** Bun natively understands `.ts` / `.tsx`. Tests live next to source as `*.test.ts` and run without the service worker. Same dependency-light rule as before — leaf modules must import cleanly headless.

**Playwright.** Drives a real browser; the SW transpiles transparently. No test-harness changes.

**Transpiler choice.** Vendored under `vendor/sucrase/` per the existing vendor rules (`vendor/build.sh`, `SOURCE.md`, etc.). Sucrase is type-strip only — it doesn't validate types (that's `tsc --noEmit`'s job) and rejects fancy TS features (const enum, decorators, parameter properties, namespaces). For this codebase, where TS is a typed dialect for type safety + JSX syntax, that's exactly the right scope. If we ever genuinely need full TS semantics, swap in `swc-wasm` (~6 MB) or `esbuild-wasm` (~10 MB) at the same SW seam.

**Subpath hosting.** SW scope is path-based — registering at `/pc/sw.js` (and `/pc/pr-preview/pr-<N>/sw.js`) scopes correctly. Already works for the current SW; no change.

### Layers

- **`js/lib/pc-ui/`** — universal layer. Primitives + universal widgets that work on any backend.
- **`js/lib/pc-ui-dom/`** — DOM backend. The renderer (Solid universal renderer + per-window emotion + Shadow DOM mount) plus every widget that's DOM-specific.
- **`js/lib/pc-os/`** — services apps consume via SES module map. **Curated facades over `js/system/services/*` — the services themselves are carried wholesale from v1.** The facade IS the API surface apps see; the implementation behind it is v1's working code (network, identity, mail, buddies, collab/y-session, audio, midi, file-opener, url-schemes, external-drop, window-clusters, dialog hosts, vfs, …). The job of each `pc-os/*` module signature in this spec is **faithful exposure of what v1 already provides**, not invention.
- **`js/lib/pc-os-widgets/`** — optional widget libraries apps import as needed. `files` (PathBar, ViewToggle, FolderView). `collab` (CollabStatus chip + ShareInfoDialog + createCollabController).
- **`js/system/`** — framework code. NOT sandboxed. Builds the boot sequence, registry, taskbar, desktop, start menu, window manager, modal host, sandbox host. Uses pc-ui widgets for its own chrome. **`js/system/services/*` houses the carried-from-v1 implementation behind each `pc-os/*` facade.** The only place lint allows `document.*` access.
- **`js/apps/<id>/`** — each app, loaded into its own SES Compartment when launched.

### Sandboxing

- Endo / SES shim loaded at boot before any app launches.
- `js/system/sandbox-host.js` exposes `loadApp(id) → Promise<AppModule>`:
  1. Fetch `js/apps/<id>/index.js` source.
  2. Create a new Compartment with `endowments: {}` and `moduleMap: { ... }` resolving `pc-ui` / `pc-os/*` / `pc-os-widgets/*` to the host's already-instantiated module records (Endo's `StaticModuleRecord` flow).
  3. Compartment evaluates the app module. The module exports `App`.
  4. Host calls `App()` exactly once per app launch (lifetime = first launch to `quitApp(id)`); the returned widget tree (often a reactive `For` over an open-set, rendering one `<Window>` per item) is passed to the DOM renderer. Subsequent launches + cross-app intents arrive via `pc-os/intent.onReceive` in the already-running compartment.
- Apps cannot escape the compartment via:
  - `eval` (disabled by SES)
  - `Function` constructor (disabled by SES)
  - dynamic `import()` (only resolves to the module map)
  - prototype mutation (frozen built-ins)

### DOM seams

The framework has **exactly one** DOM seam exposed to apps:

- **`Webview.onLoad(frameWin)`** — receives the iframe's `contentWindow` after load. DOM access inside this callback body is permitted by the lint rule. Used by Surf, Mail body preview, Text markdown preview.

The lint rule (custom oxlint check or AST script in CI) flags `document.*`, `window.*`, `Element`, `HTMLElement`, `Node`, `Range`, `Selection`, etc. anywhere in `js/apps/**` and `js/lib/{pc-ui,pc-os,pc-os-widgets}/**` except inside an `onLoad` callback whose enclosing widget call is `Webview(...)`. The carve-out is identified by AST shape, not comment.

There are **no other DOM seams in app surfaces**. Specifically:

- `CodeEditor` does NOT expose the underlying CodeMirror `EditorView`. Advanced needs (linting, LSP) go through the controller (`registerLinter`, future `addExtension(spec)`).
- `customDialog` body is a `WidgetTree`. There is no `onMount(root: HTMLElement)` callback.
- All other widget controllers (`BoxController`, `RichTextController`, `CodeEditorController`, etc.) expose only typed methods over their owned state; they do not return live DOM nodes.

When a new widget is proposed and its API would require a DOM seam, the proposal must justify why a controller method cannot cover it. The default answer is "extend the controller."

### Widget implementation model

Widget signatures exposed to apps via `pc-ui` are **declarative**. The thing that actually runs in the browser is the host-realm implementation. Two realms, same name.

```
[Host realm — full DOM access; js/lib/pc-ui-dom/ runs here]
  Box impl         → host-realm Solid component using <div ref={el => ...}>
  CodeEditor impl  → grabs ref on a Box, calls EditorView.create({ parent: el, ... })
  RichTextEditor   → grabs ref on a Box, instantiates ProseMirror against it
  Spreadsheet      → grabs refs on inner cells for the cell-editor overlay
  Webview impl     → grabs ref on an <iframe>, listens for load, forwards frameWin to app

[App compartment — DOM-blind]
  import { CodeEditor } from "pc-ui";
  CodeEditor({ language: "js", onChange: ... });
  // ↑ returns a WidgetSpec (plain data). Never sees a ref. No DOM identity.
```

Primitives (`Box`, `Canvas`, etc.) accept an internal `ref: (el: HTMLElement) => void` prop in their host-realm implementation. The SES module map's proxy for `pc-ui` strips `ref` (and any other host-only prop) from compartment-originated calls — apps that pass `{ ref: ... }` get it silently dropped, and the lint rule flags it at PR time.

The same model covers embedded third-party libraries: CodeMirror, ProseMirror, the iframe DOM, Skia surfaces (CanvasKit-wasm bound to a `<canvas>`), WebGL contexts inside Webview iframes, FluidSynth's `<audio>` node — every one of these is instantiated inside a host-realm widget impl, captured in a closure variable, and exposed to apps only through the widget's controller surface. The DOM never crosses into the app compartment.

`Webview.onLoad(frameWin)` is the only widget that deliberately forwards a host-realm reference *across* the membrane. Every other widget keeps the reference internal.

### Module imports inside an app

See the "App instance model" section below for the canonical multi-window Filer example. A minimal singleton (Calc) is just:

```js
// js/apps/calc/index.js

import { Window, VStack, Button, Label } from "pc-ui";
import { storage } from "pc-os/storage";

export function App() {
  // ... reactive calc state
  return Window({ title: "Calculator", width: 240, height: 320, singleton: true },
    Label({ text: () => display() }),
    // ... button grid
  );
}
```

## App kinds and registry

The app registry's manifest format gets a `kind` discriminator. Four runtime kinds:

```ts
type AppManifest = {
  id: string,
  title: string,
  icon: string,                          // Icon name — launcher / Start menu glyph
  fileIcon?: string,                     // Icon name — document glyph for files this app creates
                                         //   (classic Mac "doc with creator badge" style; defaults to icon)
  kind: "app" | "game" | "wallpaper" | "screensaver",   // default "app"
  category?: "tool" | "game" | "internet" | "media" | "studio" | "desk" | "setting" | "shell",
                                         // drives /Apps/<Category>/<Label>.app VFS folder placement
  description?: string,                  // one-line summary (Butler's list_apps LLM tool reads this)
  keywords?: string[],                   // fuzzy search hints (Butler / Run dialog)

  // File types this app opens (drives double-click → app resolution
  // via pc-os/intent's appForType reverse lookup). Examples:
  //   opens: ["txt", "md"]                — by file-record type
  //   opens: ["txt", { type: "file", mime: "application/pdf" }]   — type + mime
  opens?: Array<string | { type: string; mime?: string; ext?: string }>,

  // File types this app creates (drives the desktop / Filer "New >"
  // submenu). The system stamps a fresh record with `creator: <this.id>`
  // and the supplied defaults when the user picks "New > Page" etc.
  creates?: Array<{
    label: string;                       // submenu label (e.g. "Page")
    type: string;                        // file-record type (e.g. "page")
    defaultName: string;                 // base name (e.g. "Untitled Page")
    defaultRecord: any;                  // initial body / metadata
  }>,

  // For "app":
  group?: string,                        // shared group key for clustered apps (Amp)
  groupLead?: boolean,                   // anchors reflow + carries task button
  isSystem?: boolean,                    // hide from Start menu / Quit dialog
  defaultShortcut?: string,              // e.g. "mod+1" for first apps in Start menu

  // URL scheme registration. By default an app's id IS its scheme
  // (`filer:`, `paint:`, etc.); these fields override / extend.
  scheme?: string,                       // primary scheme if it differs from id
  schemes?: string[],                    // additional aliases this app claims
                                         // (collisions log a warning; explicit wins over implicit)

  // For "wallpaper" / "screensaver" / "game":
  preview?: string,                      // path to a still preview image (settings UI)
  // wallpaper + screensaver + game share the desktop's full-window
  // canvas (VISUAL_KINDS = game ∪ wallpaper ∪ saver) — only one is
  // mounted at a time. Launching a game unmounts the wallpaper;
  // closing the game restores the previous wallpaper.

  // Tray icon ownership — apps that own multiple tray chips list the
  // extra ids here so the system can route tray-icon-removed events
  // back. Default: the app id is the only tray id it owns.
  trayIds?: string[],

  // Plugins this app contributes to other apps. Gathered by the system at
  // boot from all registered manifests. The function refs resolve against
  // the providing app's compartment exports — Calendar's `previewInvite`
  // export runs in Calendar's compartment, returns a widget tree, which
  // Mail renders inside its own window. No imperative cross-app
  // registration; plugins are declarative and discoverable via grep.
  plugins?: {
    [hostService: string]: {                        // e.g. "pc-os/mail"
      [hookName: string]: string;                   // exported function name
    };
  };
};
```

**Windowed apps** (`kind: "app"`) — the default. `App()` returns a tree of `Window` widgets. Apps appear in the Start menu, get task buttons, can register tray icons, etc.

**Games** (`kind: "game"`) — windowed but mutually exclusive with wallpapers + screensavers (they share the desktop's full-window canvas). Launching a game unmounts the active wallpaper; closing the game restores it. `isGameActive()` gates the desktop's arrow-key handler so games keep keyboard focus. Examples: Doom, Pinball, Tetris, Mines, Solitaire, Hearts.

**Wallpapers** (`kind: "wallpaper"`) — render BEHIND the desktop. `App()` returns a single root widget (typically a Canvas or animated Box tree); the system mounts it as the desktop background, behind windows. Only one wallpaper is active at a time. No task button, no Start-menu entry — accessed only via Settings. Examples: Conway, Mandelbrot, Sonar, Starfield, Pipes.

**Screensavers** (`kind: "screensaver"`) — render as a full-screen overlay during idle. Like wallpapers, the App returns a single root widget. The system mounts it covering everything when idle-trigger fires. Mutually exclusive with other screensavers; mutually exclusive with windows (any user input closes the saver and restores the desktop). Examples: Snow, Matrix, Flying Toasters.

```js
// js/apps/conway/index.js — wallpaper example
import { Canvas } from "pc-ui";

export function App() {
  // The system mounts this Canvas as the desktop background, behind windows.
  // The Canvas's draw callback runs at canvas-grid layer z-index 0.
  return Canvas({
    draw: (sk) => { /* Conway's Game of Life paint via Skia */ },
  });
}
```

The system exposes wallpaper/screensaver control via `pc-os/wallpaper` and `pc-os/screensaver` services for the Settings apps to switch them:

```ts
// pc-os/wallpaper
list(): Array<{ id: string; title: string; preview?: string }>;
getActive(): string | null;
setActive(id: string | null): Promise<void>;

// pc-os/screensaver (similar)
list(): Array<{ id: string; title: string; preview?: string }>;
getActive(): string | null;
setActive(id: string | null): Promise<void>;
getIdleSeconds(): number;
setIdleSeconds(seconds: number): Promise<void>;
preview(id: string, durationMs?: number): Promise<void>;
```

Apps' `App()` functions for wallpapers/screensavers are otherwise identical to windowed apps — they import from `pc-ui` and `pc-os/*` the same way, but their returned widget tree is mounted in a different system slot.

**Manifest plugins** let one app contribute a behavior to another without imperative cross-app registration. Example: Calendar contributes an invite previewer that Mail uses to render calendar-invite envelopes inside its preview pane.

```js
// js/apps/calendar/manifest.js
export const manifest = {
  id: "calendar",
  title: "Calendar",
  icon: "calendar",
  kind: "app",
  plugins: {
    "pc-os/mail": {
      previewRenderer: "renderInvitePreview",   // exported by calendar's index.js
    },
  },
};

// js/apps/calendar/index.js
export function renderInvitePreview(mail) {
  if (mail.body.kind !== "calendar-invite") return null;   // unmatched → fall through
  return Card({ title: mail.body.summary }, /* ...widgets... */);
}
```

The system gathers all `plugins[<service>]` entries at boot and exposes the merged list to the host service. Mail's preview pane reads `mail.getPreviewRenderers()` (each entry carries the providing `appId` + `render` callable) and invokes the first one that matches. The renderer is called in Calendar's compartment; its widget-tree return is rendered inside Mail's window.

## App instance model

**One app instance per launched id. The app is internally responsible for its own multi-window state.**

- The system spawns ONE SES Compartment per app, on first launch, lifetime until `quitApp(id)`.
- `App()` runs **once** in that compartment. No `slot` arg. Returns a widget tree.
- For singleton apps (Calc, Clock, Mail, Calendar): the tree contains one `<Window>`.
- For multi-document apps (Filer per folder, Buddies per peer, Text/Page/Sheet/Paint per file, Amp cluster): the tree contains a reactive `For` over the app's own open-set, rendering one `<Window>` per item. The app owns the open-set; the system never spawns or destroys windows on its own.
- Subsequent launches and cross-app intents arrive via `pc-os/intent.onReceive((slot) => ...)`. The app decides whether to add a window, focus an existing one (via the `<Window>` widget's IDL setter for activation), or do nothing.

```js
// js/apps/filer/index.js — runs ONCE per app launch

import { createSignal, For } from "solid-js";
import { Window, Sidebar, SidebarSection, SidebarItem, Toolbar, Statusbar } from "pc-ui";
import { vfs } from "pc-os/vfs";
import { onReceive } from "pc-os/intent";
import { onBeforeQuit } from "pc-os/lifecycle";
import { PathBar, ViewToggle, FolderView } from "pc-os-widgets/files";

export function App() {
  const [openFolders, setOpenFolders] = createSignal(new Map());

  // Initial launch + every subsequent intent.open("filer", slot) call.
  // The initial intent is queued by the system until the handler registers.
  onReceive((slot) => {
    if (slot.kind === "openFolder") {
      const path = slot.path ?? "/";
      const next = new Map(openFolders());
      if (!next.has(path)) next.set(path, { key: path });
      setOpenFolders(next);
    }
  });

  onBeforeQuit(() => /* persist last-open folders, flush state */ {});

  return For({ each: () => [...openFolders().values()] }, (entry) =>
    Window(
      { title: basename(entry.key), width: 720, height: 480, instanceKey: entry.key,
        onClose: () => {
          const next = new Map(openFolders()); next.delete(entry.key); setOpenFolders(next);
        }
      },
      Toolbar({}, /* ... */),
      Sidebar({}, /* ... */),
      FolderView({ path: entry.key }),
      Statusbar({}, /* ... */),
    )
  );
}
```

### App lifecycle

The system controls the app's lifetime — launch, hide, restore, quit. Apps participate via:

- **`App()` runs once** in the app's SES Compartment on first launch. Apps receive no DOM references, no window object, no host context — they have only their imported `pc-ui` / `pc-os/*` modules.
- **Solid's reactive lifecycle** handles per-widget mount/unmount and effect/cleanup automatically. A `<Window>` widget that unmounts (because the app removed it from its open-set) triggers cleanups for everything inside it.
- **`pc-os/lifecycle` hooks** for cross-cutting app-wide concerns:
  - `onBeforeQuit(handler)` — fired once before the system tears the app down via `quitApp(id)`. App-wide.
  - `onPageHide(handler)` — fired on browser `pagehide`; app flushes state.
- **`Window({ onClose?: () => void })`** is the per-window close hook. Apps drive their own multi-window state in response.
- **`Window({ onBeforeClose?: () => boolean | Promise<boolean> })`** — return `false` to abort the close (used by document apps for "unsaved changes" prompts). Receives no args; the close target is the window itself.
- **`DocumentWindow` widget** owns save/draft/dirty/rename/recents for document apps. Apps describe the file type and supply the editor body; the widget handles the rest, including the unsaved-changes flow.

## Widget catalog (63: 10 primitives + 49 universal widgets + 4 DOM-only)

### Scrolling

Scrolling uses native browser scrollbars throughout. Apps don't style `::-webkit-scrollbar` directly.

- A scrollable Box: `Box({ style: { overflow: "auto" } }, ...)`. Default scrollbar width comes from `--cb-scrollbar-width`.
- Slim variant: `Box({ scrollbar: "slim" | "default" | "none", style: { overflow: "auto" } }, ...)`. Resolves to the right `::-webkit-scrollbar` / `scrollbar-width` style.
- Widgets that scroll internally (ListView, Sidebar, Tree, Toolbar overflow, Statusbar's selectable text) own their scrollbar styling and adopt the active chrome tokens (so they go slim automatically inside `utility` Windows).

Chrome custom properties for scrollbars:

```
--cb-scrollbar-width            // 16px default; 10px in utility windows
--cb-scrollbar-track-bg
--cb-scrollbar-thumb-bg
--cb-scrollbar-thumb-hover-bg
--cb-scrollbar-button-display   // "block" default; "none" hides chevron buttons
```

App-wide override (Amp making all scrollbars slim regardless of window kind):
```ts
AppRoot({ id: "amp", theme: { "--cb-scrollbar-width": "10px" } }, ...)
```

### Standard event props on primitives

`Box` and its layout descendants (`VStack`, `HStack`, `Grid`) accept the following event props. These are the only events apps can listen for — there is no `addEventListener` under SES.

```ts
{
  onClick?: (e: MouseEvent) => void,
  onDoubleClick?: (e: MouseEvent) => void,
  onContextMenu?: (e: MouseEvent) => void,

  // Pointer events — required for drag, paint, custom interactions
  onPointerDown?: (e: PointerEvent) => void,
  onPointerMove?: (e: PointerEvent) => void,
  onPointerUp?: (e: PointerEvent) => void,
  onPointerCancel?: (e: PointerEvent) => void,
  onPointerEnter?: (e: PointerEvent) => void,
  onPointerLeave?: (e: PointerEvent) => void,
  onLostPointerCapture?: (e: PointerEvent) => void,

  // Wheel (Paint zoom, Sheet scroll)
  onWheel?: (e: WheelEvent) => void,

  // Drag-and-drop (Filer file moves, Slide object reorder, cross-app drag).
  // The system projects a sanitized DragPayload over the underlying
  // DataTransfer — apps can't reach the live DataTransfer (would expose
  // foreign realm DOM refs across compartments).
  onDragStart?: (payload: DragPayload, point: { x: number, y: number }) => void,
  onDragOver?:  (payload: DragPayload, point: { x: number, y: number }) => void,
  onDrop?:      (payload: DragPayload, point: { x: number, y: number }) => void,

  // Keyboard (Page/Sheet/Text — anything with focus)
  onKeyDown?: (e: KeyboardEvent) => void,
  onKeyUp?: (e: KeyboardEvent) => void,

  // Focus
  onFocus?: (e: FocusEvent) => void,
  onBlur?: (e: FocusEvent) => void,

  // Methods on the controller (apps reach via `controllerRef`)
  controllerRef?: (c: BoxController) => void,
}

type BoxController = {
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
  focus(opts?: FocusOptions): void;
  blur(): void;
  scrollIntoView(opts?: ScrollIntoViewOptions): void;
  getBoundingClientRect(): DOMRect;          // safe: just a struct, no live ref
};
```

The Event objects passed to handlers are projections — the system synthesizes a typed event object from the underlying browser event but does NOT pass the live DOM event (no `target` element references). Apps get a controller for the few imperative operations needed (pointer capture, scroll-into-view, focus, geometry reads).

`DragPayload` is the projected DataTransfer for drag events:

```ts
type DragPayload = {
  setData(mime: string, data: string | Blob): void;
  getData(mime: string): string | Blob | null;
  hasType(mime: string): boolean;
  types: string[];
  effectAllowed?: "none" | "copy" | "move" | "link" | "copyMove" | "copyLink" | "linkMove" | "all";
  dropEffect?:    "none" | "copy" | "move" | "link";
  consumed?: boolean;                   // set by drop targets; read by source onDragEnd
                                        // to distinguish "drop accepted" from "dropped on
                                        // nothing" (Desktop reads this for "reposition vs
                                        // move" — v1's consumeUncaughtDropFlag).
};
```

`onDragStart` is **synchronous-only** — Native DataTransfer's `effectAllowed`/`dropEffect` must be set inside the dragstart handler; `await` inside loses them. The lint rule rejects `onDragStart: async (payload, point) => ...`.

#### Canonical MIME conventions

The system uses a small fixed set of MIMEs across apps. Apps targeting these targets MUST use the canonical names — Filer's tile drag is `application/x-grid-path`, not `application/x-vfs-path`, and Trash inspects `application/x-grid-icon` to reject system icons.

```
application/x-grid-path     // VFS file drag — newline-separated absolute paths,
                            // natively multi-select. The system widget that
                            // emits this is the Desktop icon, the Filer tile,
                            // the Folder-View row, the file Quick Look tile.
                            // Drop targets that accept it: Folder, Trash, app-
                            // window onFileDrop, Mail attach, Page image drop.

application/x-grid-icon     // Reposition-only sentinel for built-in desktop
                            // icons (PC, Trash, Network — these aren't VFS-
                            // backed). Trash + Folder targets reject this so a
                            // desktop reposition can't accidentally move them
                            // to a folder.

application/x-cb-ql-reorder  // Quick-Launch strip — pin path payload, intra-
                            // strip move only. Effect: "move".

application/x-cb-task-reorder // Taskbar buttons — task id payload (randomUUID),
                            // intra-strip reorder of task buttons. In-memory
                            // only; not persisted.

"Files"                     // Browser-native MIME for OS file drops (External-
                            // drop pipeline). Detected via
                            // pc-os/intent.dataTransferHasFiles(payload). Apps
                            // typically don't read this directly — Window's
                            // onFileDrop prop hands them already-VFS-imported
                            // paths.

DownloadURL                 // Chromium drag-OUT to host OS — the format is
                            //   "<mime>:<filename>:<absolute-blob-URL>"
                            // The system prefetches the blob URL on
                            // pointerenter/pointerdown (so dragstart can set
                            // it synchronously) and revokes it 60s after
                            // dragend. App code can opt-in by setting
                            // dragOutBlob on the source via the system widget
                            // (Filer + Quick Look do; new apps rarely need this).
```

App-specific MIMEs should follow the `application/x-cb-<feature>` prefix convention. The system lint warns on unregistered `application/x-cb-…` MIMEs at first emit so apps don't silently collide.

#### Multi-item payload encoding

`application/x-grid-path` packs N paths into one newline-separated string. The system provides parsing helpers (no app rolls its own):

```ts
// In a drop handler:
const paths = pcOsIntent.readDragPaths(payload);   // string[] — newline-split, trimmed
// In a drag-start handler:
payload.setData("application/x-grid-path", paths.join("\n"));
// payload.effectAllowed = paths.length > 1 ? "copyMove" : "move";
```

#### Drop policy

The system widget for "folder drop target" handles the internal-move policy (from v1's `dropOnFolder`):

```
same folder              → no-op
same backend             → vfs.move (rename)
cross-backend            → vfs.copy
write fails (EROFS/EXDEV) → toast "<Filer> is read-only" + cancel
name collision           → suffix with " (2)", " (3)", ... via uniqueName
```

Apps don't reimplement this — they use the system widget `Folder` drop target (in `pc-os-widgets/files`) or call `pc-os/intent.dropOnFolder(srcPath, destFolder)` directly for custom drop areas.

#### Trash semantics

Trash is a distinct drop target — `{ kind: "trash", onAcceptDrop: (paths) => vfs.moveToTrash(...) }`. It sets `dropEffect: "move"`. Tilles dragged to Trash get `moveToTrash` (which writes to `/Home/Trash/` and stamps a deletion timestamp; not a permanent delete). Trash explicitly rejects `application/x-grid-icon` (won't trash PC/Network icons).

#### Drag-OUT to host OS (DownloadURL)

Filer's tile drag supports drag-out — drop the tile onto your real Desktop or another browser/app and the system writes the file. v1 wires this via Chromium's `DownloadURL` MIME — synchronous access during `dragstart` requires the blob URL prefetched. Apps don't manage this directly; the file-tile widget (in `pc-os-widgets/files`) handles the prefetch + revoke lifecycle. New apps that need drag-OUT for non-file payloads can opt-in via the system widget's `dragOutMime` + `dragOutFilename` + `dragOutBlob` props.

#### Drag visuals

The system applies `.dragging` to source elements (with a configurable CSS-variable opacity dim) and `.drop-target` to live targets during `dragover`. `setDragImage(node, x, y)` is **not** exposed — v1 doesn't use it (relies on the browser's default source-element ghost) and adding it would break the no-DOM-refs rule. Multi-drag visual state (the "carrying 12 items" visual) is the responsibility of the source widget (Filer dims sibling selected tiles via the same `.dragging` class).

#### Pointer-based DnD (card games)

`DragPayload` is for HTML5 DnD only. Card games (Solitaire, Hearts), Slide's slide reorder, Sheet's cell-range drag, Paint's color-swap — anything that needs sub-cell pixel precision or live drag-cancel — use pointer events on Box primitives directly (`onPointerDown` + `setPointerCapture` + `onPointerMove` + `onPointerUp`). The card-engine helper (`js/card-engine/dnd.js`) wraps the pattern for cards specifically.

#### System-installed document handlers

The system installs document-level `dragover`/`drop` suppressors at boot — they kill the browser's snap-back animation on any drop outside a registered target, and they set the `consumed` flag on the DragPayload when a registered target accepts a drop. Apps don't install document-level handlers (SES blocks `document.addEventListener` anyway); the system owns the cross-window coordination.

### `js/lib/pc-ui/primitives.js` — primitives (10 + styled factory)

Primitives are thin wrappers over native browser elements. The browser handles IME, mobile keyboards, accessibility, form submission, native validation. **The primitive layer is the per-backend port surface** — pc-ui-dom maps each primitive to its native element; a future pc-ui-canvas backend re-implements them on Skia (paint the input rect + caret, drive key events, etc.).

| Primitive | Native | Use |
|---|---|---|
| `Box` | `<div>` | flex container, drop zone, drag source; standard event props (click/pointer/wheel/drag/key/focus) |
| `Text` | `<span>` | inline / block text node |
| `Image` | `<img>` | mask-able image (icons, glyphs); also used as the Skia-painted result of `Canvas` |
| `Canvas` | `<canvas>` + Skia | drawing surface; `draw(skCanvas)` callback runs against an `SkCanvas`. See "Key widget signatures → Canvas". |
| `Input` | `<input>` | `type`: text / password / email / url / tel / search / number. Props: `value`, `onChange`, `placeholder`, `autofocus`, `readOnly`, `disabled`, `inputMode`, `autocomplete`, `name` |
| `TextArea` | `<textarea>` | Props as Input plus `rows`, `wrap` |
| `Checkbox` | `<input type=checkbox>` | Props: `checked`, `onChange`, `disabled`, `name` |
| `Radio` | `<input type=radio>` | Props: `checked`, `onChange`, `disabled`, `name`, `value` (group via shared `name`) |
| `Range` | `<input type=range>` | Native range slider — drag + arrow keys + accessible value text. Props: `value`, `min`, `max`, `step`, `onChange` |
| `NativeSelect` | `<select>` | Native dropdown (mobile OS-correct picker). Props: `value`, `onChange`, `options: Array<{value, label, disabled?}>`. Distinct from the `Select` widget below, which renders a custom-styled Button + Menu. |
| `FileInput` | `<input type=file>` | OS file picker (hidden, triggered programmatically). Props: `accept`, `multiple`, `onPick(files: File[])`. Distinct from `pc-os/files.pickPath` (VFS-aware). |

Plus the `styled(Base, {...})` factory in `styled.js` for one-off variant helpers.

### `js/lib/pc-ui/widgets/` — universal widgets (49)

Composed from primitives. Identical interface on every backend. The DOM backend's widget impls live in `js/lib/pc-ui-dom/widgets/`; a future canvas backend's would live in `js/lib/pc-ui-canvas/widgets/`.

**Layout (3)**

| Path | Exports |
|---|---|
| `stack.js` | `VStack`, `HStack`, `Grid` (thin Box variants with flex/grid defaults) |

**Foundation (4)**

| Path | Exports |
|---|---|
| `label.js` | `Label` (variants: `default`/`muted`/`caption`/`heading`/`code`/`link`/`value`/`error`; sizes `sm`/`md`/`lg`) |
| `button.js` | `Button` (variants: `default`/`primary`/`subtle`/`ghost`/`link`/`toolbar`/`mini`/`iconOnly`/`help`; sizes `sm`/`md`/`lg`) — `help` is the small round "?" button standard in classic dialog corners |
| `icon.js` | `Icon` (props: `name`, `size`, `color`) |
| `tooltip.js` | `Tooltip` (declarative wrapper) |

**Form (9)**

| Path | Exports |
|---|---|
| `text-field.js` | `TextField` — wraps `Input` primitive with border chrome, prefix/suffix slots, clear button. Variants: `default`/`search`/`inline`/`numeric`/`password`; sizes `sm`/`md` |
| `slider.js` | `Slider` — wraps `Range` primitive with optional value display + tick marks. Variant: `compact` |
| `select.js` | `Select` — Button anchoring a `Menu` (custom-styled dropdown). Variants: `default`/`inline`. Distinct from the `NativeSelect` primitive (which is the native `<select>` for mobile / OS-correct cases). |
| `color-picker.js` | `ColorPicker` — hue wheel + sliders + hex `Input`. Custom UI; native `<input type=color>` chrome is too inconsistent. |
| `date-picker.js` | `DatePicker` — calendar grid + month/year nav; compose with `TimePicker` for date+time |
| `time-picker.js` | `TimePicker` — 12/24h, minute granularity |
| `autocomplete.js` | `Autocomplete` — `Input` + Popover-anchored filtered list + arrow-key navigation. Mail recipient picker, Run dialog commands, Wire search history, Sheet formula functions, Buddies @ mentions. |
| `token-field.js` | `TokenField` — `Autocomplete` that displays selected items as inline removable `Chip`s. Mail "To:" field, tag editors, multi-select inputs. NSTokenField on Mac. |
| `form-field.js` | `FormField` (label + slot + helper + error wrapper) |

**Content (4)**

| Path | Exports |
|---|---|
| `identicon.js` | `Identicon` (seeded geometric pattern from a pubkey/hash) |
| `badge.js` | `Badge` (count or dot) |
| `banner.js` | `Banner` (read-only, unsaved, info, warning) |
| `chip.js` | `Chip` (tag/filter/status pill) |

**Layout / chrome (8)**

| Path | Exports |
|---|---|
| `card.js` | `Card` — bordered panel. Optional `title?: string \| WidgetTree` prop renders a label in the top border (Settings sections, dialog groupings, About box subsections — covers what classic frameworks called GroupBox / GtkFrame / BBox). Without `title`, plain bordered card. |
| `expander.js` | `Expander` — collapsible section with a disclosure triangle. Wire wishlist drawer, Settings "advanced options", Internals collapsible info groups. Props: `title`, `expanded`, `onExpandedChange`. Mac Disclosure Triangle / GTK GtkExpander. |
| `splitter.js` | `Splitter` (draggable divider; horizontal/vertical) |
| `divider.js` | `Divider` (static rule) |
| `sidebar.js` | `Sidebar`, `SidebarSection`, `SidebarItem` (variants: `default`/`compact`; densities `default`/`tight`) |
| `toolbar.js` | `Toolbar`, `ToolButton`, `MenuButton` (variants: `default`/`floating`/`card`; densities `default`/`compact`) |
| `statusbar.js` | `Statusbar` (densities `default`/`compact`; `selectable` flag) |
| `app-bar.js` | `AppBar` (top action bar; used by document apps and full-page apps) |

**Navigation / selection (8)**

| Path | Exports |
|---|---|
| `tabs.js` | `Tabs` (variants: `default`/`subtle`/`segmented`/`pills`; sizes `sm`/`md`; optional `reorderable?: boolean` for drag-to-reorder — Surf tabs, Wire panes) |
| `menu.js` | `Menu` (declarative popup) |
| `context-menu.js` | `ContextMenu` (right-click) |
| `popover.js` | `Popover` — anchored floating UI. Props: `anchor`, `placement` (12 positions), `open`, `onClose`, `arrow?`, `closeOnFocusLoss?`, `closeOnClickOutside?`, `closeOnEsc?`. See "Popup lifecycle and coordination" for cascade defaults. |
| `list-tile.js` | `ListTile` (leading + title + subtitle + trailing) |
| `list-view.js` | `ListView` — virtualized list. Props: `layout: "list" \| "grid"` (the grid mode covers Glyphs's 2000-tile 2D virtualization), `tail?: boolean` (auto-pin to bottom on append — ChatLog in Buddies / Wire lobby), `reorderable?: boolean` + `onReorder(from, to)` (drag-to-reorder — Amp playlist, Surf bookmarks). |
| `virtual-grid.js` | `VirtualGrid` — alias / specialized export. ListView in grid mode is the underlying engine. Exists for discoverability + Glyphs-style 2D scrolls. |
| `tree.js` | `Tree` (data-driven, expand/collapse + selection) |

**Data (4)**

| Path | Exports |
|---|---|
| `table.js` | `Table` — TanStack-backed data grid; variants `default`/`compact`/`comfortable`. Renders as a `Box` tree with ARIA roles (`role="table"`/`"rowgroup"`/`"row"`/`"cell"`/`"columnheader"`), NOT real `<table>` elements — matches AG Grid / MUI DataGrid / TanStack-React examples and is the only way virtualization + column resize + sticky headers cooperate cleanly. TanStack's engine is headless; only Box-based row rendering is per-backend. Sorting, column drag-reorder, column resize, sticky thead. |
| `spreadsheet.js` | `Spreadsheet` — editable 2D grid with formula bar, cell-editor overlay (wraps `Input`), column/row resize, multi-cell selection, image-overlay layer. The editable counterpart to `Table`. Used by Sheet. See "Key widget signatures → Spreadsheet" |
| `empty.js` | `Empty` (variants: `default`/`overlay`; sizes `sm`/`md`/`lg`) |
| `progress.js` | `Progress` (variants: `default`/`thin`/`spinner`/`indeterminate-pulse`/`level`) — `level` is a discrete tick indicator (low/medium/high colored segments) for signal strength, audio levels, capacity gauges |

**Window / app root (4)**

| Path | Exports |
|---|---|
| `app-root.js` | `AppRoot` — optional wrapper for apps that need theme overrides on chrome CSS custom properties or want to scope app-level Solid context. Props: `id: string` (matches registry), `theme?: ThemeOverride`. Children: Window(s) + Effects widgets. If an app's `App()` returns a `Window` (or `For`/`Canvas`) directly, the system wraps it in an implicit `AppRoot({ id: <manifestId> })` — so AppRoot is only authored explicitly when overrides are needed (Stickies, Amp, Butler). |
| `window.js` | `Window` (full chrome opts via props — see "Window chrome" section) |
| `document-window.js` | `DocumentWindow` (save/draft/dirty/rename/recents/exporter for Page/Sheet/Text/Paint) |
| `dialog.js` | `Dialog` (base; used by `pc-os/dialog` imperative functions internally) |

**Media (2)**

| Path | Exports |
|---|---|
| `img.js` | `Img` — image presentation with object-fit, lazy-load, fallback. Wraps the `Image` primitive on DOM, paints via `skCanvas.drawImage(skImage)` on canvas. |
| `audio.js` | `Audio` — invisible widget; emits no DOM. Wraps `pc-os/audio` for declarative lifecycle: mount plays, unmount stops, prop changes update source/volume/loop. The system service owns the actual `<audio>` element (for streaming) or `AudioBufferSourceNode` (for short sounds) — apps and the widget itself never see either. |

**Effects (3)** — widgets that contribute side effects rather than visible DOM inside the parent

| Path | Exports |
|---|---|
| `transition.js` | `Transition` — enter/exit animations for mount/unmount cases (`in`, `duration`, `enterFrom`/`enterTo`/`exitFrom`/`exitTo` style objects). DOM backend uses CSS transitions; canvas backend tweens the same style values in JS per-frame against the same prop shape. |
| `tray-icon.js` | `TrayIcon` — declarative wrapper over `pc-os/tray`. Mount → `register({...})`; reactive prop change → `update`; unmount → `unregister`. Renders no DOM inside the parent; the chip is painted by the system taskbar observing the tray service. |
| `keyboard-shortcut.js` | `KeyboardShortcut` — declarative wrapper over `pc-os/keyboard`. Props: `{ keys: string \| string[], scope?: "window" \| "app" \| "global", when?: boolean \| (() => boolean), action: (e: KeyboardEvent) => boolean \| void, preventDefault?: boolean }`. `action` may return `true` to consume the event (stops cascade to lower-priority shortcuts / browser default). For whole-keyboard apps (Doom, Tetris, Pinball), pair with `Window({ captureKeyboard: true })` to grab capture-phase first. |

### `js/lib/pc-ui-dom/widgets/` — DOM-only widgets (4)

These four wrap heavyweight DOM-specific subsystems (third-party editors, native media elements, the iframe seam). A canvas backend would either skip them or substitute a custom impl (e.g. a Skia-painted code editor) when needed; importing them on canvas raises a clear "DOM-only widget not available on this backend" error.

| Path | Exports |
|---|---|
| `rich-text-editor.js` | `RichTextEditor` — wraps ProseMirror. Renders ONLY the editing surface; apps compose their own toolbar using `Toolbar` + `Button` + the editor's controller. Used by Page. Owns its Selection internally so apps don't bridge through shadow boundaries. |
| `code-editor.js` | `CodeEditor` — wraps CodeMirror. Renders ONLY the editing surface. Used by Text (plain), Weave (dev). |
| `video.js` | `Video` — `<video>` element with media controls + frame events. |
| `webview.js` | `Webview` — `<iframe sandbox>`; `onLoad: (frameWin) => {...}` is the framework's sole app-visible DOM seam — see "DOM seams" in Architecture. |

**System chrome widgets are NOT in pc-ui.** Taskbar, Desktop, StartMenu, BootCurtain, etc. live in `js/system/widgets/` and are not exported through the `pc-ui` module specifier. The system imports them directly. Apps that try to import them get a module-not-found error (and shouldn't need to — system chrome is system business).

See "System chrome widgets" section below for the listing.

### `js/lib/pc-os/` — services (31 modules)

Exposed to app compartments via SES module map. NOT widgets — these are imperative service APIs.

| Module | Surface |
|---|---|
| `pc-os/vfs` | `stat`, `list`, `readBlob`, `readURL`, `write`, `mkdir`, `moveToTrash`, `pathFor`, `statById`, `subscribe`, `followById` (inode-keyed rename/move/delete tracking) |
| `pc-os/network` | `ensureOnline`, `isOnline`, `onConnectionChange`, `joinRoom`, `broadcastPresence`, `getPresence`, `openWebSocket` (WebSocket-shaped channel over Trystero, used by WASM apps like Doom) |
| `pc-os/identity` | `current`, `loadOrCreate`, `setScreenName`, `setProfile`, `setPref`, `getPref`, `onChange`, `sign`, `verify` |
| `pc-os/mail` | `sendEnvelope`, `listInbox`, `get`, `markRead`, `archive`, `moveToTrash`, `TOPIC_RECEIVED`, `getPreviewRenderers` (gathered from app manifests' `plugins['pc-os/mail']`) |
| `pc-os/buddies` | Roster (`getRoster`, `findPeerByPubkey`, `getStatus`, `TOPIC_PRESENCE_CHANGED`), local presence (`setStatus`, `setRoomList`, `beginAutoAway`/`endAutoAway`, `announceGoodbye`/`signOff`), IM channel (`sendIm`/`onIm` + ack/read/typing/invite/warn), chat rooms (`joinChatRoom` returning `ChatRoom` with topic/kick/backfill/meta moderation), crypto (`sign`/`verify`, `encryptForPeer`/`decryptFromPeer`, `passwordKey`), sounds. See detailed signature for the full surface. |
| `pc-os/storage` | typed key/value (localStorage facade with namespacing per app); `get`/`set`/`getJson`/`setJson`/`remove`/`clear`/`subscribe(key, handler)` |
| `pc-os/time` | mockable wall clock + timers: `now()`, `setTimeout`/`clearTimeout`, `setInterval`/`clearInterval` (tests can swap impl to advance time deterministically) |
| `pc-os/lifecycle` | `onBeforeQuit(handler)`, `onPageHide(handler)`, `quit()` — all scoped to the calling app's compartment. Per-window close hooks live on the `Window` widget (`onClose`/`onBeforeClose` props), not here. |
| `pc-os/bus` | `on(topic, handler)`, `emit(topic, payload)` |
| `pc-os/dialog` | imperative: `alertDialog`, `confirmDialog`, `promptDialog`, `customDialog`, `aboutDialog` |
| `pc-os/files` | imperative: `pickPath`, `showProperties`, `openQuickLook` |
| `pc-os/notifications` | `showToast`, `showSnackbar` |
| `pc-os/clipboard` | `readText`, `writeText`, `read`, `write`, `readImage`/`writeImage`, `readHtmlOrText`, `readFiles`, `hasType` |
| `pc-os/tray` | `register({id, icon, label, onClick, onContextMenu, attention?, badge?})`, `update(id, partial)`, `unregister(id)`, `flashActivity(id)`, `has(id)` (Amp, Buddies, Mail, Wire) |
| `pc-os/intent` | `open(appId, slot)` for cross-app launch (Calendar → `intent.open("mail", { kind: "compose", to, subject })`); `onReceive(handler)` to receive intents directed at the calling app; `dispatchUrl(url)` for scheme-routed deep links |
| `pc-os/audio` | `getAudioCtx()` returns a managed AudioContext (one per page; resumed on first user gesture); `getMasterGain()`; `loadScript(url)` / `loadWorklet(url)` (Amp, Flick, Groove, Tetris — anything that produces sound) |
| `pc-os/midi` | `createFluidSynth(opts?)` — the shared FluidSynth engine. Amp + Tetris instantiate independent instances on top of the same loaded soundfont. |
| `pc-os/canvas` | Skia factories paired with the `Canvas` primitive: `loadFont`, `makeImage`, `parseSvg`, `makePaint`, `makePath`, `makeLinearGradient`, `makeRadialGradient`, `readPixels`, `writePixels`, `parseColor`, `resolveFontFamily`. CanvasKit init is host-only. |
| `pc-os/window` | `bringToFront(instanceKey)`, `close(instanceKey)`, `listOpen()`, `getCluster(group)` (reactive read-only cluster state: lead, members, dockLayout — Amp queries this to drive its dock-target chain) |
| `pc-os/keyboard` | `register({keys, scope, when, action, preventDefault})` returning an unregister function. Global/window/app-scoped keyboard shortcuts. Wrapped by the `KeyboardShortcut` widget for declarative use. |
| `pc-os/media` | `getUserMedia(constraints)`, `enumerateDevices()`, `getDisplayMedia()` — facade over `navigator.mediaDevices` (which SES blocks). Required by Cam, future video chat features. |
| `pc-os/menu` | `openMenu({x, y, items, onClose?})`, `openContextMenu(x, y, items)`, `closeAllMenus()` — imperative entry for the same renderer the declarative `Menu` / `MenuButton` / `ContextMenu` widgets use. Apps reach for this when items are computed dynamically at trigger time (tray right-click, custom click handlers in a Canvas, etc.). |
| `pc-os/wallpaper` | `list`, `getActive`, `setActive`, `getObstacleMask` (reactive list of window-occupied rects), `gridCellSize` (10), `onObstaclesChange(handler)` — used by Settings to pick wallpapers, by wallpaper apps themselves to avoid painting over windows, and by toy-shell wallpapers (Snake, Arkanoid, etc.) to align entities to the desktop grid. |
| `pc-os/screensaver` | `list`, `getActive`, `setActive`, `getIdleSeconds`, `setIdleSeconds`, `preview` |
| `pc-os/net-fs` | P2P file share — `publish(folderPath, opts)`, `subscribe(peerPubkey)`, `transfer(opts)`, `cancel(id)`, `progress(id)`, `library`/`partials` queries. Backs Wire. |
| `pc-os/net-web` | P2P web-site publishing — `publish(siteId, files)`, `resolve(siteId)`, `fetch(siteId, path)`, `config`. Backs Weave and Surf. |
| `pc-os/wren` | WASM Wren VM — `createVM(opts?)` returns `{ interpret(source), call(receiver, signature, args), bindForeign(...), dispose() }`. Backs Weave's plugin model. |
| `pc-os/yjs` | Yjs facade — exposes `Y` (Doc/Text/Array/Map), `awareness` namespace, and `joinSession({...})` (the host/server-model collab session that owns Trystero room + sync + awareness presence). Apps construct `new Y.Doc()` / `new Y.Text()` / `new awareness.Awareness(doc)` and pass to `RichTextEditor` / `CodeEditor` / app-built shapes (Sheet's Y.Map, Slide's Y.Array). Backs Text / Page / Sheet / Paint / Slide collab. |
| `pc-os/pdf` | PDF facade over pdfjs — `loadDocument(blob): Promise<PdfDoc>`, `PdfDoc.getPage(n)`, `page.render(skCanvas, scale)`, `getOutline`, `getText`. Backs Viewer. |
| `pc-os/llm` | LLM facade over web-llm — `createEngine(modelId)`, `engine.streamText(prompt, opts) → AsyncIterable<string>`, model registry, progress events. Backs Butler. |
| `pc-os/worker` | Worker spawn for compute-heavy app code — `spawn(scriptUrl, opts): WorkerProxy` returns a structured-clone RPC channel (post/onMessage/terminate). Apps cannot create raw `Worker`s (SES disables); this is the seam. Backs Butler (LLM inference) and any future heavy-compute app. |

### `js/lib/pc-os-widgets/` — optional widget libs (4 widgets across 2 libs)

| Path | Exports |
|---|---|
| `pc-os-widgets/files` | `PathBar`, `ViewToggle`, `FolderView` |
| `pc-os-widgets/collab` | `CollabStatus` (statusbar chip — was ShareStatus on v1 branch), `ShareInfoDialog` (participant list + Copy-link + Stop/Leave; lifecycle-child of its document window, toggled by clicking the chip), `createCollabController` (factory that returns a reactive `{ status, participants, role, link, stop }` API the chip + dialog bind to — wraps `pc-os/yjs.createDocCollab`). |

### `js/system/widgets/` — system chrome (NOT exposed to apps)

Used only by system code to compose the desktop chrome. The SES module map does not expose `js/system/*` to app compartments; apps that try to import these get a module-not-found error.

| Path | Exports |
|---|---|
| `taskbar.js` | `Taskbar`, `TaskButton`, `TrayChip` (visual tray-icon chip painted from the registry; apps register chips via the `TrayIcon` Effects widget, not by composing this), `Clock`, `StartButton`, `ShowDesktopButton`, `QuickLaunchIcon` |
| `desktop.js` | `Desktop`, `DesktopIcon` |
| `start-menu.js` | `StartMenu` |
| `boot-curtain.js` | `BootCurtain` |
| `dialog-host.js` | `DialogHost` (mounts modal `<dialog>` elements that wrap app Dialogs) |
| `broken-app-frame.js` | `BrokenAppFrame` (rendered by the error boundary that wraps each app's Solid root; shown when a widget throws) |
| `bsod.js` | `Bsod` — full-screen overlay for system-level faults (uncaught throws in `js/system/*`). Different from `BrokenAppFrame` which is per-app. |
| `network-modal.js` | `NetworkDialUpModal` — system-mounted modal shown during `ensureOnline()` while signaling/relay handshake is in progress. |
| `toast-host.js` | `ToastHost` — mounts `pc-os/notifications.showToast` / `showSnackbar` calls in a body-mounted stack. |

## Window chrome

`Window({...})` accepts every option today's `mountWindow` takes. Behavioral parity from day one.

```ts
Window({
  // Identity
  title: string,                              // also the window's "name" — unique per app;
                                              // identifies the window for cluster topology
                                              // (cb-docks:<group>/cb-open:<group> keying) and
                                              // for pc-os/window's listOpen/getCluster output
  label?: string,                             // display label if it differs from title
  labelSuffix?: string,
  group?: string,
  groupLead?: boolean,

  // Geometry
  width: number, height: number,
  minWidth?: number, minHeight?: number,
  center?: boolean,
  persistPosition?: boolean | string,         // remember last x/y/w/h; string = storage key suffix

  // Caching
  singleton?: boolean,
  instanceKey?: string | number,

  // Chrome opts
  modal?: boolean,
  sheet?: WindowRef,
  utility?: boolean,                          // bundles: compact ~19px titlebar, tight body padding, slim scrollbars, narrower resize handle. Used by Amp subordinates, system dialogs (Info, Preferences).
  sticky?: boolean,
  alwaysOnTop?: boolean,
  noClose?: boolean,
  noMinimize?: boolean,
  noMaximize?: boolean,
  noTitlebar?: boolean,
  noResize?: boolean,
  resizeY?: boolean,
  dragAnywhere?: boolean,
  noActivate?: boolean,
  noTaskButton?: boolean,
  trayId?: string,
  minimized?: boolean,
  minId?: string,

  // Cluster + dock
  dockTo?: string,
  dockSide?: "top" | "bottom" | "left" | "right",
  dockAlign?: "start" | "center" | "end",
  userClosed?: boolean,

  // Lifecycle — no host/DOM refs passed in
  onClose?: () => void,
  onBeforeClose?: () => boolean | Promise<boolean>,   // return false to abort the close (unsaved-changes prompt)
  // Drag-drop into this window (system parses the drop, app gets the result)
  onFileDrop?: (files: Array<{ path: string, name: string, blob: Blob }>) => void,
  // Window focus state (replaces v1's activeWin globals)
  onActivate?: () => void,                       // this window became the focused window
  onDeactivate?: () => void,                     // focus moved off this window

  // Keyboard
  captureKeyboard?: boolean,                     // when true and the window is focused, this window's
                                                 // KeyboardShortcuts run capture-phase and can consume
                                                 // (return true from action). Used by whole-keyboard apps
                                                 // — Doom takes WASD before browser scroll; Page/Sheet
                                                 // /Paint trap Cmd+S etc. before the browser save prompt.
}, ...children)
```

The detailed semantics of every option are inherited from the current `js/components/cb-window.js` + `js/app-mount.js` behavioral spec. The new implementation lives in `js/lib/pc-ui-dom/widgets/window.js` and is rewritten from scratch, but the prop surface + observable behavior matches today's parity.

### Window cluster + dock behavior

The cluster algorithm (drag-together math, edge-snap, reflow, persistence, cycle guard) lives in `js/window-clusters.js` (~321 LOC, carried wholesale from v1). The Window widget's impl wires it to props + reactive cluster signals. Amp is the canonical consumer — 4+ subordinate windows (Player, Playlist, Viz, EQ) docked into one logical cluster with mobile-stack reflow.

**Grouping.** Windows with the same `group` attribute form a cluster. Exactly one member declares `groupLead: true` — the lead anchors the reflow root, carries the task button, and its close cascades to the whole cluster. Subordinate members declare `dockTo: <leadOrSiblingTitle>` + `dockSide: "top" | "bottom" | "left" | "right"` + `dockAlign: "start" | "center" | "end"`.

**Drag-together.** Pointerdown on any member collects its dock subtree (lead + all docked descendants). The whole subtree drags with a shared delta; `data-detached` is set during drag so reflow skips them. On pointerup, the system calls `findDockTarget(droppedWindow)` — looks for the nearest cluster edge within `CELL*2` distance with `CELL*3` overlap and snaps. If a snap target is found, the dropped window's `dockTo`/`dockSide`/`dockAlign` get updated and `cb-docks:<group>` localStorage persists. If no target, the member loses `dockTo` and floats free.

**Cycle guard.** `isDescendantOf(A, B)` prevents docking A onto its own descendant (would cause an infinite reflow loop). The system rejects such drops silently — the member snaps back to its previous dock.

**Reflow.** `reflowCluster(group)` does a BFS from the lead, placing each subtree node via `placeDocked` (top/bottom + `align: "start"` inherits parent width; left/right doesn't inherit height; `center`/`end` keep child's own size). Triggered automatically on: window resize, dock topology change, `onLayout` pass, `TOPIC_WINDOWS_CHANGED`, post-restore.

**Cluster bring-to-front.** Clicking ANY member raises the whole cluster. The window manager sorts member z-indices by `offsetLeft + offsetTop` so drop shadows paint correctly. Per-window `onActivate`/`onDeactivate` fire on the cluster lead; subordinates fire `onActivate` only when individually clicked.

**userClosed persistence.** Per-window X clicks stamp `userClosed: true` (subsequent `showWindowGroup(group)` calls skip them). Closing the cluster lead via its X closes the WHOLE cluster — every member also gets `userClosed`. Per-cluster open-state lives at `cb-open:<group>` keyed by window `name`. A `userClosed: true` member is *still mounted* (the widget tree is unchanged), just visually hidden + skipped by reflow — `showWindowGroup` un-hides everyone whose `userClosed` is false.

**Close cascade.** Lead close → all members close + `userClosed` everywhere. Subordinate close → just that node stamps `userClosed`; its children stay docked but become orphans visually (still rendered, just lost their parent). The user re-shows the cluster via the task button (lead window's task button).

**Mobile.** Default rule: hide non-lead group members on mobile (the global CSS rule). Apps that want a custom mobile stacker opt out by adding a class to the lead window's body and implementing `onLayout` for vertical stacking. Amp does this — its `:not([group="amp"])` exception in cb-window.js disables the default hide, and Amp's `onLayout` splits remaining height between subs.

**Persistence keys.**
```
cb-docks:<group>         // topology: { name: { dockTo, dockSide, dockAlign } }
cb-open:<group>          // visibility: { name: { userClosed } }
```
Both keyed by window `name` (set by the manifest's `title`).

**Default chain.** `ensureDefaultDocks(group)` fills missing `dockTo` as a bottom-chain sorted by y (legacy fallback, idempotent). New cluster apps that always set `dockTo` explicitly never hit this path; older apps relying on auto-chain inherit the legacy behavior.

**No other v1 consumers.** Despite earlier spec mentions, no app besides Amp uses `group=` clustering in v1. Buddies IM windows are `instanceKey: <peerPubkey>` (per-peer cache), not group members. Filer uses neither. The cluster algorithm is single-app at present; the spec's `pc-os/window.getCluster(group)` API is forward-compatible if other apps adopt it.

## System code (`js/system/`)

Framework code that is NOT sandboxed. The lint rule allows `document.*` / `window.*` / raw DOM here.

```
js/system/
├── boot.js                 # entrypoint; loads SES shim, mounts boot curtain
├── sandbox-host.js         # spawns SES Compartments per app
├── registry.js             # app registry + launch
├── window-manager/         # focus stack, modal/sheet host, drag, resize, cluster, dock
├── desktop/                # icon layout, marquee, multi-select
├── taskbar/                # consumes pc-ui Taskbar widget; manages tray + task buttons
├── start-menu/             # consumes pc-ui StartMenu widget; menu data
├── dialog-host.js          # backs pc-os/dialog imperative functions
├── modal-host.js           # mounts <dialog> for modal windows
└── services/               # implementations behind pc-os/* facades
    ├── vfs/                # was js/vfs/
    ├── network/            # was js/network/
    ├── mail/               # was js/mail/
    ├── buddies/            # was js/buddies/
    ├── identity.js         # was js/identity.js
    ├── time.js             # was js/time.js
    └── bus.js              # was js/bus.js
```

System chrome (taskbar, desktop, start menu) is **built FROM pc-ui widgets** — the consistency win is that the framework itself uses the same catalog apps use. Lint allows DOM access here for the bits that aren't widget-expressible (Trystero room subscriptions, IndexedDB connections, the SES sandbox spawn itself).

## Test strategy

### Per-widget tests
Every widget in the catalog ships with:
1. **Unit test** (bun test) against a fake DOM (likely jsdom or a tiny custom shim). Asserts output structure + variant behavior + reactive prop updates.
2. **Spec page entry** in a dedicated "Widget Spec" system app (`/Settings/Widget Spec` or similar). Each entry renders the widget across all variants × sizes × states. This serves both as living documentation for app authors and as the visual diff baseline.

### Apps
- **Playwright smoke** per app — opens the app via the registry, asserts no console errors, asserts a few key DOM nodes are present.
- **Visual diff** — Playwright screenshots every shipped app + every spec-page entry on every PR; pixel-diffs against the baseline. The diff harness is reused from this branch's `scripts/visual/`.

### Integration
- **`bunx tsc --noEmit`** clean on every commit (against `tsconfig.json`).
- **Lint rule for the DOM ban**: oxlint or custom AST checker that flags `document.*`/`window.*`/`Element` references outside `js/system/` and outside `Webview` `onLoad` callbacks.
- **Lint rule for app imports**: app files (`js/apps/**/*.js`) may import only from `pc-ui`, `pc-os/*`, `pc-os-widgets/*`, and bare ES standard libs. No `../../system/...` or similar.

## Rollout (app-driven)

Build widgets driven by app needs, not by spec completeness. Each phase ends with a real, shipping app.

### Phase 0 — Bootstrap (1 sprint)
- **`.ts` / `.tsx` via service worker.** Vendor sucrase under `vendor/sucrase/`. Extend `sw.js` to intercept `.ts` / `.tsx` requests and transpile via sucrase (caching disabled — every request transpiles fresh). Add `/js/lib/pc-ui/jsx-runtime.js` re-exporting Solid's automatic runtime. Replace `jsconfig.json` with `tsconfig.json`. One-time-reload-after-SW-register on first load. **This lands before anything else** — every subsequent phase writes `.ts` / `.tsx` directly. See "Architecture → Source language" for full details.
- Endo / SES shim loaded at boot.
- `js/system/sandbox-host.js` minimal: spawn a Compartment, load a hello-world app, mount its widget tree.
- Solid renderer + per-window emotion + Shadow DOM plumbing (carried from current branch as-is).
- Lint rule wiring (DOM ban enforced; app-import allowlist enforced).
- A hello-world app: one Window containing one Label, written in `.tsx`.

### Phase 1 — Foundation (1 sprint)
- Primitives: Box, Text, Image, Canvas, Input, TextArea, Checkbox, Radio, Range, NativeSelect, FileInput, plus the `styled()` factory.
- Foundation widgets: VStack/HStack/Grid, Label, Button, Icon, Tooltip.
- Window widget with full chrome opt prop surface.
- Spec page app skeleton.

### Phase 2 — Filer (1-2 sprints)
- Drives: Sidebar, Toolbar (+ToolButton/MenuButton), Statusbar, Tree, ListTile, ListView, ContextMenu, Dialog, FormField.
- Plus `pc-os-widgets/files`: PathBar, ViewToggle, FolderView.
- Plus `pc-os/vfs`, `pc-os/dialog`, `pc-os/files`.
- End: Filer fully working, no DOM access from app code, no inline `style: {}` beyond ~3 incidental cases.

### Phase 3 — Calculator (1 day)
- Tiny app. Drives Button variants × sizes definitively.
- Demonstrates a singleton app with simple reactive state.

### Phase 4 — Text editor (1 sprint)
- Drives: DocumentWindow, TextField, `TextArea` primitive, CodeEditor (Text is plain-language), CollabStatus + ShareInfoDialog + createCollabController (from pc-os-widgets/collab), Webview (markdown preview pane).
- `Window.onBeforeClose` for dirty-prompt; `pc-os/vfs.followById` for inode-based rename tracking.
- **First collab-enabled app — exercises the full `pc-os/yjs` pipeline end-to-end**: `Y.Doc` + `Y.Text` + `Awareness`, `joinSession` host + peer, invite minting (`randomSecret` + `buildJoinUrl`), invite parsing (`parseJoinParams`), host verification (`signRoomNonce` + `verifyRoomNonce`), `CodeEditor.collab` binding (y-codemirror.next + `UndoManager`), cursor color resolver. The "join" intent slot kind drives peer entry. Phase 4 is where the whole collab architecture gets real.

### Phase 5 — Mail (1-2 sprints)
- Drives: Table, FormField, Webview (HTML body render with `onLoad` callback for link interception), Identicon, Banner.
- `pc-os/mail`, `pc-os/identity`, `pc-os/notifications`.
- Multi-window: compose opens a separate Window.

### Phase 6 — Page + Sheet (2 sprints)
- Drives: RichTextEditor with `insertCustomBlock` (Page's fancytext + clipart), Spreadsheet (Sheet's editable grid + formula bar + image overlays), more form widgets, possibly AppBar.
- Document apps fully exercise DocumentWindow.
- **Collab variants beyond Y.Text**: Page extends Phase 4's CodeEditor binding to `RichTextEditor.collab` (y-prosemirror). Sheet exercises `pc-os/yjs.createDocCollab` + `snapshotUnits`/`pushUnits`/`readUnits` model-diff helpers against Y.Map(s) — the keyed-collection collab pattern.

### Phase 7 — Calendar + Viewer + Hearts + Solitaire (2-3 sprints)
- Validates Tabs (all 4 variants — Calendar `segmented`, Viewer `subtle`).
- Hearts / Solitaire validate CSS-keyframe-based card animation.
- Viewer validates Canvas primitive (for PDF page render) and ListView for thumbnails.

### Phase 8 — Long tail (open-ended)
- The remaining 30+ apps. Should be mechanical at this point — catalog is settled, patterns are established.
- Visual-regression apps that don't go through this branch's POC: Notes, Tasks, Groove, Settings, etc.
- Net apps (Wire / Weave / Surf) port to `pc-os/net-fs` / `pc-os/net-web` / `pc-os/wren`.
- Wallpapers (Conway, Pipes, Mandelbrot, Sonar, etc.) port through `pc-os/wallpaper`'s obstacle-mask + grid surface; toy-shell wallpapers (Snake, Arkanoid, Chomp, Invaders, Walls, Turing) port at the same time.

### Canvas-rendering apps
Doom, Pinball, Mines, Tetris, toy shells, the Paint canvas, the Slide stage canvas, the Amp viz — all wait for the canvas spec (`2026-05-31-pc-ui-canvas-design.md`).

## Key widget signatures

A handful of widgets have non-trivial prop surfaces worth pinning in the spec. The rest are conventional (Button, Card, etc.) and need no spec beyond their variant list.

### `AppRoot`

```ts
AppRoot({
  id: string,                    // matches the app's registry id
  theme?: {
    [cssVarName: string]: string;  // overrides applied to this app's window roots
  },
  // Plus app-level Solid context (id, theme) available to all descendants
}, ...children: Array<WindowTree | EffectsWidget>)
```

**AppRoot is optional.** Apps that don't need theme overrides simply return their `Window` (or `For` over windows, or `Canvas` for wallpapers/screensavers) directly from `App()`. The system wraps the return in an implicit `AppRoot({ id: <manifestId> })` so app-level Solid context is always available. Apps author an explicit `AppRoot` only when they need to pass `theme` or otherwise override the implicit root.

**Chrome customization happens through `theme` overrides on CSS custom properties.** v1 apps that styled their own window chrome (Stickies's note-paper colors, Amp's compact subordinates, Butler's hidden collapse button + extended title width) did it by injecting global CSS targeting `cb-window[app="x"]`. In v2 the Window widget reads from a defined set of chrome custom properties; apps override them by passing `theme` to `AppRoot`. No global CSS injection, no per-app `cb-window[app=...]` selectors.

Defined chrome custom properties (all default to `tokens.css` values):

```
--cb-titlebar-bg          --cb-titlebar-fg          --cb-titlebar-border
--cb-titlebar-height      --cb-titlebar-font        --cb-titlebar-padding
--cb-close-tint           --cb-close-hover-bg
--cb-minimize-tint        --cb-maximize-tint
--cb-collapse-display     // "none" hides the collapse button for that app
--cb-body-bg              --cb-body-border
--cb-resize-tint
--cb-statusbar-bg         --cb-statusbar-fg         --cb-statusbar-border
--cb-window-shadow        --cb-window-border-radius
```

Stickies example: `AppRoot({ id: "stickies", theme: { "--cb-titlebar-bg": "rgb(255 224 100)", "--cb-titlebar-fg": "rgb(60 50 0)", "--cb-window-shadow": "0 2px 4px rgba(0,0,0,0.2)", "--cb-close-tint": "rgb(60 50 0 / 0.7)" } }, ...)` — no global CSS, no `injectGlobalCss`, no chrome variant prop.

### `Window`

(See "Window chrome" section above for the full prop surface.)

### `DocumentWindow`

Wraps `Window` and owns the save/draft/dirty/rename/recents flow that every document app needs. Apps describe the file type + supply the editor body; the widget handles the rest, including the unsaved-changes prompt on close.

**v2 vs v1 lifecycle.** v1's document-window helper exposed an imperative `open(path)` callback in the manifest; v2 inverts this. Apps subscribe to file-open intents via `pc-os/intent.onReceive((slot) => ...)`, push the path into their own reactive open-set, and the `DocumentWindow`'s `path` prop reads from that signal. Same end behavior; the model is now reactive and declarative rather than imperative.

```ts
DocumentWindow({
  // Identity
  type: string,                            // file-record type ("page", "sheet", "txt", "image", ...)
  appLabel: string,                        // human-cased folder segment under /Home/Library/<AppLabel>/Drafts
  fileIcon: string,                        // Icon name for the title-bar file glyph
  folderIcon?: string,                     // fallback for some flows (default: fileIcon)

  // Window pass-throughs — DocumentWindow proxies these to its internal Window
  width: number, height: number,
  minWidth?: number, minHeight?: number,
  instanceKey: string | number,            // typically the file inode (id)

  // Document model
  path: string | (() => string | null),    // current path; reactive; null while draft is unnamed
  dirty: boolean | (() => boolean),        // reactive — flips close prompt + red close button
  onDirtyChange?: (dirty: boolean) => void,

  // Lifecycle hooks
  onSave: () => Promise<void> | void,      // called on auto-save + manual Save
  onSaveAs?: (newPath: string) => Promise<void> | void,
  onDuplicate?: () => Promise<void> | void,
  onRevert?: () => Promise<void> | void,

  // Draft body (used when a new draft is created from the document menu)
  draftBody: WriteBody | (() => WriteBody),

  // Export hooks (Print/Export sub-menu)
  exporter?: {
    formats: Array<"pdf" | "png" | "html" | "md" | string>,
    build(format: string): Promise<Blob | string>,
  },

  // Extra menu items appended to the document menu (Collab, App Settings, etc.)
  extraMenuItems?: Array<MenuItem | (() => MenuItem | null)>,

  // Imperative controller — apps call from input/change handlers to flip
  // dirty on the first local edit (subsequent calls are no-ops within
  // a save cycle). The widget owns the draft-promotion + close-prompt
  // logic that keys on this state.
  controllerRef?: (c: DocumentWindowController) => void,

  // Body — the editor itself. DocumentWindow renders it inside its Window.
  body: WidgetTree,
});

type DocumentWindowController = {
  markEdited(): void;                       // flip dirty on first local edit
  isDirty(): boolean;
  currentPath(): string | null;             // resolves the inode → path on demand
  promoteToFile(newPath: string): Promise<void>;
  revertToDisk(): Promise<void>;
};
```

### `Webview`

```ts
Webview({
  src?: string,                          // URL to load (mutually exclusive with html)
  html?: string,                         // raw HTML to load via srcdoc (mutually exclusive with src)
  sandbox?: string,                      // sandbox token list; default "" (most restricted)
  referrerPolicy?: string,
  allow?: string,                        // permission policy

  // The single DOM seam. Receives the iframe's contentWindow once loaded.
  // Inside this callback, DOM access (frameWin.document, addEventListener,
  // etc.) IS permitted by the lint rule. The frameWin is from the iframe's
  // realm — different from the app's compartment realm.
  onLoad?: (frameWin: Window) => void,
  onError?: (error: Error) => void,
  onNavigate?: (url: string) => void,    // fires when the iframe internally navigates

  ariaLabel?: string,
  hidden?: boolean,
})
```

### `RichTextEditor`

Renders ONLY the editing surface. Toolbar is the app's responsibility — apps compose `Toolbar` + `Button` widgets and call into the controller for command execution and active-state queries.

```ts
RichTextEditor({
  // Content
  value: string | (() => string),                  // HTML canonical
  onChange: (html: string, plain: string) => void,
  format?: "html" | "markdown",                    // serialization on onChange. Default "html".

  // Engine config
  placeholder?: string,
  autofocus?: boolean,
  spellcheck?: boolean,
  readOnly?: boolean,
  height?: number | "auto",                        // "auto" = grow with content; number = fixed scrollable

  // Enabled commands — gates the command dispatcher. Apps that only
  // expose a subset in their toolbar may still want all enabled here
  // for keyboard shortcuts. Default: full set.
  commands?: Array<
    | "bold" | "italic" | "underline" | "strike" | "code"
    | "h1" | "h2" | "h3"
    | "bulletList" | "orderedList" | "indent" | "outdent"
    | "link" | "image" | "blockquote" | "horizontalRule"
    | "alignLeft" | "alignCenter" | "alignRight" | "alignJustify"
    | "color" | "highlight" | "clearFormat"
  >,

  // Custom-block escape hatch — apps insert their own inline/block content
  // (Page's fancytext SVGs, clipart images, drag-resizable graphics). The
  // editor stores the payload as opaque data inside the document; whenever
  // it needs to render that block it calls `onRenderCustomBlock(payload)`
  // and mounts the returned widget tree at the block's position. The
  // tree's lifecycle is owned by the editor (re-renders when payload
  // changes; unmounts when the block is removed). Payload must be JSON-
  // serializable so the editor can round-trip it through save/undo/collab.
  onRenderCustomBlock?: (payload: any) => WidgetTree,

  // Events
  onFocus?: () => void,
  onBlur?: () => void,
  onSelectionChange?: (sel: SelectionInfo) => void,
  onPaste?: (items: ReadableClipboardItem[]) => boolean | Promise<boolean>,
  onDrop?: (items: ReadableClipboardItem[]) => boolean | Promise<boolean>,
  onCommand?: (cmd: string, payload?: any) => boolean,

  // Collab
  // Collab — when set, the editor wires its native Yjs binding
  // (y-prosemirror for RichTextEditor, y-codemirror.next for CodeEditor).
  // Apps construct the Y types via pc-os/yjs and pass them in;
  // the editor handles content sync, awareness cursor rendering, and
  // (when undoManager is supplied) per-user undo scoped to local edits.
  collab?: {
    yDoc: YDoc;
    yText: YText;
    awareness?: Awareness;
    undoManager?: YUndoManager;     // scoped to local origin so Ctrl+Z only undoes own edits
    cursorColor?: (pubkey: string) => string;  // default: pc-os/yjs.cursorColorForPubkey
  },

  // Imperative controller — the app's seam for toolbar/menu commands
  controllerRef?: (c: RichTextController) => void,
});

type SelectionInfo = {
  empty: boolean;
  text: string;
  html: string;
  formats: Record<string, boolean>;        // {bold: true, italic: false, ...}
  rect: { x: number, y: number, width: number, height: number } | null;
};

type RichTextController = {
  getHtml(): string;
  getText(): string;
  getSelection(): SelectionInfo;

  setHtml(html: string): void;
  setText(text: string): void;

  execCommand(cmd: string, payload?: any): void;
  isCommandActive(cmd: string): boolean;       // for ToolButton's active state
  isCommandEnabled(cmd: string): boolean;      // for disabled state

  // Inserts a custom block at the current selection. Payload is opaque to
  // the editor and is round-tripped through `onRenderCustomBlock` whenever
  // the block needs to render. Page uses this for fancytext SVGs and
  // clipart inserts.
  insertCustomBlock(payload: any): void;

  focus(): void;
  blur(): void;
  selectAll(): void;
  selectRange(start: number, end: number): void;

  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;

  find(query: string, opts?: { caseSensitive?: boolean; whole?: boolean }): number;
  findNext(): boolean;
  findPrev(): boolean;
  replace(replacement: string): void;
  replaceAll(replacement: string): number;
};
```

**Usage pattern** (Page builds its own toolbar):

```js
import { Toolbar, ToolButton, MenuButton, Icon, RichTextEditor, VStack } from "pc-ui";

function Page() {
  let controller;
  const [html, setHtml] = createSignal("<p>Hello</p>");

  return VStack({},
    Toolbar({},
      ToolButton({
        onClick: () => controller.execCommand("bold"),
        active: () => controller.isCommandActive("bold"),
        ariaLabel: "Bold",
      }, Icon({ name: "bold" })),
      ToolButton({
        onClick: () => controller.execCommand("italic"),
        active: () => controller.isCommandActive("italic"),
      }, Icon({ name: "italic" })),
      // ... more buttons
      MenuButton({
        items: [
          { label: "Heading 1", onClick: () => controller.execCommand("h1") },
          { label: "Heading 2", onClick: () => controller.execCommand("h2") },
          { label: "Body",      onClick: () => controller.execCommand("clearFormat") },
        ],
      }, "Format"),
    ),
    RichTextEditor({
      value: html,
      onChange: setHtml,
      controllerRef: (c) => { controller = c; },
    }),
  );
}
```

### `CodeEditor`

Renders ONLY the editing surface. Same toolbar-is-app's-job principle.

```ts
CodeEditor({
  value: string | (() => string),
  onChange: (text: string) => void,

  language?: "plain" | "html" | "css" | "javascript" | "typescript"
           | "markdown" | "json" | "yaml" | "xml" | "sql"
           | string,                              // pass-through to CodeMirror loader
  theme?: "default" | "dark" | "light",

  showLineNumbers?: boolean,                     // default true
  wordWrap?: boolean,
  tabSize?: number,                              // default 2
  readOnly?: boolean,
  placeholder?: string,
  autofocus?: boolean,
  height?: number | "auto",

  // Events
  onFocus?: () => void,
  onBlur?: () => void,
  onSelectionChange?: (sel: CodeSelectionInfo) => void,
  onPaste?: (items: ReadableClipboardItem[], event: PasteEvent) => boolean | Promise<boolean>,

  // Collab — y-codemirror binding
  // Collab — when set, the editor wires its native Yjs binding
  // (y-prosemirror for RichTextEditor, y-codemirror.next for CodeEditor).
  // Apps construct the Y types via pc-os/yjs and pass them in;
  // the editor handles content sync, awareness cursor rendering, and
  // (when undoManager is supplied) per-user undo scoped to local edits.
  collab?: {
    yDoc: YDoc;
    yText: YText;
    awareness?: Awareness;
    undoManager?: YUndoManager;     // scoped to local origin so Ctrl+Z only undoes own edits
    cursorColor?: (pubkey: string) => string;  // default: pc-os/yjs.cursorColorForPubkey
  },

  controllerRef?: (c: CodeEditorController) => void,
});

type CodeSelectionInfo = {
  empty: boolean;
  text: string;
  ranges: Array<{ from: number; to: number; head: number; anchor: number }>;
  line: number; column: number;             // primary head
};

type CodeEditorController = {
  getValue(): string;
  setValue(text: string): void;
  insertAtCursor(text: string): void;

  getSelection(): CodeSelectionInfo;
  setSelection(from: number, to: number): void;
  selectAll(): void;

  focus(): void;
  blur(): void;

  undo(): void;
  redo(): void;

  setLanguage(language: string): void;
  setTheme(theme: string): void;

  // Linting / diagnostics. Apps register a linter that returns a list of
  // diagnostics; the editor renders them as gutter markers + underline.
  // No raw CodeMirror types — diagnostic ranges are doc-position pairs.
  registerLinter(linter: (doc: string) => Promise<Diagnostic[]>): () => void;
};

type Diagnostic = {
  from: number; to: number;          // doc positions
  severity: "info" | "warning" | "error";
  message: string;
  source?: string;                   // human label, e.g. "eslint"
};
```

### `Spreadsheet`

Editable 2D grid with formula bar, cell-editor overlay, column/row resize, multi-cell selection, and an optional image-overlay layer. The editable counterpart to `Table` (which is read-oriented). Used by Sheet.

```ts
type CellAddress = { col: number; row: number };
type CellRange = { from: CellAddress; to: CellAddress };

type CellSpec = {
  value: string;                 // raw cell value (formula starts with "=")
  display?: string | (() => string);   // computed display (formula result, formatting)
  format?: {
    align?: "left" | "center" | "right";
    bold?: boolean; italic?: boolean;
    color?: string; bg?: string;
    numberFormat?: string;       // e.g. "0.00", "$#,##0", "0%"
  };
  readOnly?: boolean;
};

Spreadsheet({
  // Data — reactive 2D map. Sparse: undefined cells render blank.
  cells: Map<string, CellSpec> | (() => Map<string, CellSpec>),   // key = "A1", "B2", ...
  onCellChange: (addr: CellAddress, value: string) => void,

  // Dimensions
  columns: number,                                    // total column count
  rows: number,                                       // total row count
  columnWidths?: Map<number, number>,                 // px; defaults to 80
  rowHeights?: Map<number, number>,                   // px; defaults to 22
  onColumnResize?: (col: number, width: number) => void,
  onRowResize?: (row: number, height: number) => void,

  // Selection
  selection?: CellRange | (() => CellRange | null),
  onSelectionChange?: (range: CellRange | null) => void,

  // Formula bar — Spreadsheet renders it inside its frame, but apps can
  // hide it (Settings, dashboards) and roll their own.
  showFormulaBar?: boolean,                           // default true

  // Image overlays — sit on top of cells without occupying them
  overlays?: Array<{
    id: string;
    cell: CellAddress;
    offset?: { x: number; y: number };
    size: { width: number; height: number };
    body: WidgetTree;                                 // typically Img or Box
    onDrag?: (cell: CellAddress, offset: { x: number; y: number }) => void;
    onResize?: (size: { width: number; height: number }) => void;
  }>,

  // Frozen panes
  frozenColumns?: number,                             // default 0
  frozenRows?: number,                                // default 0 (1 if column headers shown)

  readOnly?: boolean,
  controllerRef?: (c: SpreadsheetController) => void,
});

type SpreadsheetController = {
  getCell(addr: CellAddress): CellSpec | null;
  setCell(addr: CellAddress, spec: CellSpec): void;
  selectCell(addr: CellAddress): void;
  selectRange(range: CellRange): void;
  startEdit(addr?: CellAddress): void;                // open the cell editor on the focused cell
  commitEdit(): void;
  cancelEdit(): void;
  focus(): void;
};
```

### `Canvas`

The Canvas primitive draws via Skia. Apps' `draw` callback receives an `SkCanvas`; supporting Paint/Path/Image/Shader/Font objects come from `pc-os/canvas`.

```ts
Canvas({
  width?: number | string,                       // CSS dimension; "100%" on a Stack child
  height?: number | string,

  // Reactive draw callback. SkCanvas surface — drawRect, drawPath,
  // drawText, drawImage, save/restore, translate/scale/rotate, clip.
  // Re-runs whenever any reactive source it reads changes, plus on
  // resize. The renderer manages frame scheduling.
  draw: (skCanvas: SkCanvas) => void,

  // Hit-testing — apps that paint interactive regions implement this to
  // map a point to a hit token. The renderer routes pointer events to
  // onPointer* with the resolved token; apps don't ray-trace from
  // pointer events.
  hitTest?: (point: { x: number, y: number }) => string | null,
  onPointerDown?: (e: PointerEvent, hitToken: string | null) => void,
  onPointerMove?: (e: PointerEvent, hitToken: string | null) => void,
  onPointerUp?: (e: PointerEvent, hitToken: string | null) => void,
})
```

CanvasKit-wasm is vendored at `vendor/canvaskit/`. The same Skia surface backs the future canvas-rendered backend (separate spec) — one paint API, regardless of backend. Pure draw work (Paint's brush strokes, Slide's stage, Amp's spectrum viz, Cam's filter pipeline, Conway's painter, Tetris's playfield, …) goes through this API; `readPixels` / `writePixels` cover per-frame image manipulation.

Bitmaps load via `pc-os/vfs.readBlob` → `pc-os/canvas.makeImage(blob)`. Fonts register via `pc-os/canvas.loadFont(family, url)`. See `pc-os/canvas` in the service signatures for the full Paint/Path/Shader/font factory surface.

Hardware acceleration is automatic — Skia picks WebGL or software internally. Apps that genuinely need raw WebGL (Doom's WASM) live behind `Webview.onLoad` and bring their own canvas inside the iframe.

### SVG rendering

The framework does not expose SVG primitives (`Svg`, `Path`, `Rect`, etc.). Apps render SVG content through two existing primitives:

**Static SVG → `Image` primitive.** Whether the SVG is a file on disk, a vendored asset, or a generated string, it's passed to Image as a `src` URL or `data:image/svg+xml,...` URI. The DOM backend renders an `<img>` whose browser-native rendering rasterizes the SVG; the canvas backend decodes the SVG via CanvasKit's `MakeSVGFromString` and paints via `skCanvas.drawImage`. Covers icons (CSS mask-image points at SVG files), identicons (generated SVG strings → data URI), clipart picker (Write/Page), Glyphs app's icon grid, anything where the SVG is an opaque image.

**Dynamic / animated / interactive vector graphics → `Canvas` widget.** When the app needs to mutate paths frame-by-frame, hit-test individual shapes, or animate without re-encoding (game sprites, custom diagrams, visualizations), it draws to a `Canvas` via `pc-os/canvas.makePath()` + `skCanvas.drawPath(path, paint)`. Skia's path API is full SVG-path-equivalent (moveTo/lineTo/quadraticTo/cubicTo/arcTo/close). For apps that already have an SVG string and want to manipulate it, `pc-os/canvas.parseSvg(str)` returns a list of paths the app can transform and paint individually.

```ts
// Static icon — Image primitive with mask
Icon({ name: "px-folder" });           // → Image with mask-image: url('img/icons/pixelarticons/folder.svg')

// Generated identicon — Image primitive with data URI
const svg = await identiconSvg(pubkey, 48);
Image({ src: `data:image/svg+xml,${encodeURIComponent(svg)}`, width: 48, height: 48 });

// Custom shape — Canvas widget with Skia path
Canvas({
  draw: (sk) => {
    const path = pcOsCanvas.makePath();
    path.moveTo(50, 0);
    path.lineTo(100, 100);
    path.lineTo(0, 100);
    path.close();
    sk.drawPath(path, pcOsCanvas.makePaint({ color: "#888", style: "fill" }));
  },
});
```

The Icon widget uses the Image-primitive path: on DOM it's a `Box` with `mask-image: url(...)` + `background-color`. On canvas, it loads the SVG via CanvasKit, paints the silhouette with the tint color. Same widget, two impls, same `name`/`size`/`color` props.

### Real-time collaboration

Document apps (Text, Page, Sheet, Paint, Slide) collaborate via Yjs CRDTs over Trystero. The pieces:

```
                            invite link (in-app URL)
   <scheme>:join?s=<secret>&k=<hostPubkey>
                            │
                            ▼ host mints / peer parses
   ┌────────────────────────────────────────────────────────────┐
   │ pc-os/yjs.{randomSecret, buildJoinUrl, parseJoinParams}    │
   │ pc-os/yjs.{signRoomNonce, verifyRoomNonce}                 │
   └────────────────────────────────────────────────────────────┘
                            │
                            ▼
   ┌────────────────────────────────────────────────────────────┐
   │ pc-os/yjs.joinSession({appId, roomId, password, role,      │
   │                        ydoc, awareness, expectHostPubkey,  │
   │                        hooks})                             │
   │                                                            │
   │  - opens Trystero room (encrypted by `password`)            │
   │  - runs y-protocols sync (state-vector handshake +          │
   │    incremental updates) on a `y-sync` channel              │
   │  - runs y-protocols/awareness on a `y-aware` channel       │
   │  - tracks member list via installPresenceProtocol          │
   │  - for peers with expectHostPubkey: nonce challenge/        │
   │    response on `hv-chal` + `hv-resp`                       │
   │  - fires onStatusChange / onTeardown                       │
   └────────────────────────────────────────────────────────────┘
                            │            ▲
              local updates │            │ remote updates
                            ▼            │
                  ┌──────────────────────┐
                  │   Y.Doc (the CRDT)   │
                  │   - Y.Text           │ ← editor content (Text, Page)
                  │   - Y.Map(s)         │ ← cell/card data (Sheet, Slide)
                  │   - Y.Array          │ ← stroke list (Paint)
                  │                      │
                  │   + Awareness        │ ← peer cursor / selection / user
                  └──────────────────────┘
                            │
                            ▼
   ┌────────────────────────────────────────────────────────────┐
   │ Editor binding (in the widget impl, NOT in app code):      │
   │  RichTextEditor ↔ y-prosemirror                             │
   │  CodeEditor     ↔ y-codemirror.next yCollab                 │
   │  Sheet / Slide  ↔ pc-os/yjs.{snapshotUnits, pushUnits,      │
   │                                readUnits} via createBinding │
   │  Paint          ↔ bespoke stroke-array observer             │
   └────────────────────────────────────────────────────────────┘
                            │
                            ▼
   ┌────────────────────────────────────────────────────────────┐
   │ UI from pc-os-widgets/collab:                              │
   │  CollabStatus chip (statusbar)                             │
   │  ShareInfoDialog (participants, Copy link, Stop)           │
   │  createCollabController (binds reactive status →           │
   │                          chip + dialog props)              │
   └────────────────────────────────────────────────────────────┘
```

**Trust model.** Whoever holds the invite link holds the capability. The `secret` is the Trystero room password (signaling is encrypted → MITM-resistant) AND seeds the (unguessable) `roomId`. The `hostPubkey` from the link is verified via nonce challenge/response, so a fellow secret-holder can't spoof the host. Peers stay read-only until a verified host is present.

**Connection state.** Hosts are always `connected`. Peers move `connecting → connected` (host present + verified within 8s) or `connecting → disconnected` (timeout). Host going away flips peers to `disconnected`; host returning flips them back to `connected` (auto-recover).

**One session per app, by design.** Both `pc-os/yjs.createDocCollab` and v1's bespoke text/paint share modules enforce at-most-one active session per app — starting a second window's share leaves the first. This is intentional (simpler reasoning about identity + member counts); apps that want multi-doc collab would build their own session manager on `joinSession` directly.

**App entry point.** Apps register their scheme (= their app id) for invite URLs via `pc-os/intent`. Receiving `<scheme>:join?s=...&k=...` triggers `onReceive({ kind: "join", inviteUrl })`; the app passes `inviteUrl` to `parseJoinParams`, opens the relevant document window, and calls `startPeer(entry, descriptor)`.

**Widgets that consume Yjs.** `RichTextEditor` and `CodeEditor` accept `collab: { yDoc, yText, awareness, undoManager?, cursorColor? }` — the editor instantiates `y-prosemirror` or `y-codemirror.next` internally. Sheet/Slide/Paint don't have a single Y.Text — they bind app-defined shapes (Y.Map, Y.Array) through the `createDocCollab({ createBinding })` hook.

### Popup lifecycle and coordination

Every popup has an **owner** recorded by the system at open time. Apps don't manage this — the framework tracks it through Solid context (the per-window render scope identifies which window is mounting the popup). On window focus loss / close / app quit / Esc / click-outside, the system cascades close events to owned popups.

**Ownership rules:**

| Popup origin | Owner |
|---|---|
| `Popover` / `Menu` / `MenuButton` / `ContextMenu` / `Autocomplete` / `Tooltip` rendered inside an app's `Window` tree | That `Window` |
| `pc-os/menu.openMenu()` / `openContextMenu()` called from an app's event handler | The currently-focused `Window` of the calling app |
| `pc-os/dialog.{alert,confirm,prompt,custom}Dialog()` from an app | App-level (modal — focus-trapped against the calling app's windows) |
| Tray-icon right-click menu | The tray service (system-owned) |
| Start menu | The system |
| Toast / Snackbar | The system (body-mounted, window-independent) |

**Cascade rules:**

- **Window loses focus** → close menus + MenuButton dropdowns + ContextMenus + Autocompletes; hide tooltips. **Popovers stay** by default — Page's link editor survives a brief focus change. Apps that want focus-loss close set `Popover({ closeOnFocusLoss: true })`. Modal dialogs aren't affected (focus-trapping).
- **Window closes** → ALL popups owned by it close immediately. Modal dialogs reject as `"parent-closed"`.
- **App quits** → ALL popups owned by any of the app's windows close. Tray context menu (if this app's) closes. Toasts persist (system-owned).
- **Esc** → closes the topmost layer: open ContextMenu → open Menu → open MenuButton dropdown → open Autocomplete → open Popover (where `closeOnEsc !== false`) → top modal Dialog. Stops after the first close.
- **Click outside** → closes just that popup (where `closeOnClickOutside !== false`); doesn't cascade up the chain unless click is outside ancestors too.

**Nested popups** (Menu → submenu Popover; Autocomplete inside a modal Dialog): the system records the parent chain. Closing a parent closes descendants. Esc unwinds one layer at a time.

**Modal stacking**: opening a dialog inside an already-open dialog inerts the parent and pushes the new modal. LIFO unwind. `js/system/dialog-host.js` manages the stack.

**App escape hatch** for popups that persist through focus changes (non-modal tool palettes, peek panels):
```ts
Popover({
  closeOnFocusLoss: false,    // default false for Popover; true for menus/autocomplete
  closeOnClickOutside: false,
  closeOnEsc: false,
}, ...)
```

Apps almost never need this; defaults match user expectation.

**Implementation:** every popup widget reads the `__WindowContext` Solid context on mount to discover its owner, then registers with `js/system/popup-registry.js` (system-internal — not exposed via the SES module map). The registry maintains the parent chain + cascades close events. Apps see none of it.

### Slot — canonical `kind` values

Apps may define their own `kind` values, but should prefer these standard ones for cross-app intent dispatch:

| `kind` | Meaning | Common payload |
|---|---|---|
| `"show"` | Just bring the app up (default Start-menu launch) | — |
| `"openFile"` | Open this specific file | `{ path: string }` |
| `"openFolder"` | Open this folder | `{ path: string }` |
| `"openUrl"` | Route a URL/scheme | `{ url: string }` |
| `"compose"` | Open compose UI (Mail, Buddies IM) | `{ to?: string, subject?: string, body?: string, attachments?: Blob[] }` |
| `"edit"` | Open editor for an item | `{ id: string | number, ... }` |
| `"join"` | Join a collab session | `{ inviteUrl: string }` |

App-defined `kind`s should be prefixed with the app id to avoid collisions: `"amp:add-to-playlist"`, `"buddies:add-friend"`.

## Sandbox failure modes

Apps run inside SES Compartments and can fault in three ways. The system handles each with a uniform recovery path; apps' own widget trees should never see other apps' faults.

| Failure point | System response |
|---|---|
| Module load throws (syntax error, import resolution fail, top-level throw) | Sandbox-host catches, logs to console, surfaces a system-level `showSnackbar` to the user (`"<App label> failed to load"`); app is not added to the registry's running set. |
| `App()` throws synchronously | Sandbox-host catches, tears down the compartment, shows the snackbar; the failed launch attempt is discarded (registry stays clean). |
| A widget inside the app's tree throws during render or in a Solid effect | The Solid root running that app's tree has an error boundary at the top. Caught errors render an in-window error placeholder (a system `BrokenAppFrame` widget — sad-face icon + "Something went wrong" + a "Reload" button that re-runs `App()`). Other apps' windows are unaffected. |

The system code is NOT inside SES and is held to a higher bar — uncaught throws there boot the BSOD overlay (carried from v1's `js/bsod.js`).

## Service module signatures

Detailed surface for each `pc-os/*` module. Types are TypeScript-flavored pseudo-code; actual implementation is plain JS with JSDoc. Where a return type is `Promise`, the implementation may resolve synchronously when nothing async is needed.

### `pc-os/vfs`

```ts
type Entry = {
  id: number;           // stable inode (survives rename/move)
  path: string;         // current path
  name: string;         // basename
  type: "folder" | "alias" | "note" | "image" | "music" | "movie" | "file";
  size: number;         // bytes; 0 for folders
  mtime: number;        // ms since epoch
  meta?: Record<string, unknown>;  // type-specific extras (image dims, audio bitrate, etc.)
};

type WriteBody =
  | { type: "folder" }
  | { type: "note"; body: string }
  | { type: "image" | "music" | "movie" | "file"; blob: Blob; meta?: Record<string, unknown> }
  | { type: "alias"; target: string };

type VfsEvent =
  | { kind: "write";  path: string; entry: Entry }
  | { kind: "delete"; path: string; id: number }
  | { kind: "move";   from: string; to: string; id: number }
  | { kind: "rename"; from: string; to: string; id: number };

stat(path: string): Promise<Entry>;
list(path: string): Promise<Entry[]>;
readBlob(path: string): Promise<Blob>;
readURL(path: string): Promise<string>;          // managed object URL; revoked by VFS on timeout
write(path: string, body: WriteBody): Promise<Entry>;
mkdir(path: string): Promise<Entry>;
moveToTrash(path: string): Promise<void>;
pathFor(id: number): Promise<string | null>;
statById(id: number): Promise<Entry | null>;
subscribe(handler: (event: VfsEvent) => void): () => void;

// Inode-keyed lifecycle subscription. Document apps (Text/Page/Sheet/Paint/
// Slide) use this to track the file currently open in a window — `onPath`
// fires when an external rename/move changes the path; `onGone` fires when
// the file is deleted (window should hide). Returns an unsubscribe fn.
followById(
  id: number,
  hooks: { onPath?: (path: string) => void; onGone?: () => void }
): () => void;
```

### `pc-os/network`

Facade over `js/network/{index,presence,sounds}.js` (~1,374 LOC carried wholesale). Owns Trystero singleton, the dial-up modal lifecycle, the WebRTC + relay reachability probes, the presence protocol helper, the instrumented `joinRoom` (peer-event fan-out + tx/rx counters + message log), the tray icon, the mock-net for tests, and the diagnostics API the Internals app consumes.

```ts
import type { Room } from "@trystero-p2p/core";  // shape only; actual import inside service

// ── Connection state machine ────────────────────────────────────────
//
// v1's three-state machine (offline / connecting / online) + last
// error code. `online` is the "ready to joinRoom" state; `connecting`
// is shown while the dial-up modal is up; `offline` is the initial /
// disconnected state.

type ConnectionState = "offline" | "connecting" | "online";
type ConnectionError =
  | "webrtc-blocked"            // local WebRTC unavailable / disabled
  | "relays-unreachable"        // none of the configured signaling relays answered
  | "cancelled"                 // user pressed Cancel on the modal
  | "network-down"              // browser reported offline
  | null;

ensureOnline(opts?: { silent?: boolean }): Promise<void>;
                                              // resolves when state === "online"
                                              // opts.silent: don't auto-open the modal
                                              // (caller will render its own UI)
isOnline(): boolean;
getConnectionState(): ConnectionState;
getLastError(): ConnectionError;
disconnect(): void;                           // user-initiated; flips to "offline"
onStateChange(handler: (state: ConnectionState, lastError: ConnectionError) => void): () => void;

// Bus topics fired by the network service. Apps that want the broker
// pattern subscribe via pc-os/bus.on(TOPIC_*, handler):
readonly TOPIC_NETWORK_STATE: string;         // (state, lastError) payload
readonly TOPIC_NETWORK_PEER_STATS: string;    // per-room aggregate (peer count, tx/rx)
readonly TOPIC_NETWORK_MESSAGE: string;       // per-message log entry (Internals consumer)

// ── Trystero room factory ────────────────────────────────────────────
//
// Instrumented wrapper around `trystero.joinRoom`. Adds:
//   - peer-event fan-out (multiple subscribers can call onPeerJoin/
//     onPeerLeave on the same room without clobbering each other —
//     v1 plain Trystero is last-writer-wins)
//   - per-room TX/RX byte counters (drives Internals' diagnostics)
//   - message log ring buffer (the network service tags every
//     send/recv with the room id + action, ring caps at 200 entries)
//   - SELF loopback symbol (sends addressed to SELF re-enter the
//     room's recv side locally — used by mail self-addressed envelopes)
//   - TURN/relay config pre-injected (no per-call config)

joinRoom(config: { appId: string; password?: string }, roomId: string): Room;

readonly SELF: symbol;                        // pass as peerId target for self-loopback

// Direct access to the Trystero module (the raw `joinRoom`,
// `getRelaySockets`, etc.) for advanced diagnostic use cases.
// Internals + collab/y-session use this for socket-level introspection;
// the lint allowlist permits it inside `js/system/services/*` and
// inside any `pc-os/*` consumer that explicitly requests it via the
// manifest `requires: ["pc-os/network/trystero"]` flag.
getTrystero(): typeof Trystero;

// ── Presence protocol helper ─────────────────────────────────────────
//
// `installPresenceProtocol` is the proven pattern: send your local
// state targeted to every peer on join, retry N times with backoff
// in case of mid-room churn, and heartbeat every `heartbeatMs` so
// long-lived rooms don't drift. Apps supply `build()` (compute the
// current state to broadcast) and `recv(payload, peerId)` (apply
// remote state into the app's roster). Returns a `{ stop }` handle.
//
// Consumed by: collab/y-session.js, buddies, mail, doom, wire, net-fs,
// net-web. Without this helper, each app re-implements the dance.

installPresenceProtocol(room: Room, opts: {
  action: string;                             // Trystero action name (e.g. "presence")
  heartbeatMs?: number;                       // default 15_000
  retryDelays?: number[];                     // default [1_000, 3_000, 6_000]
  build: () => any | null;                    // your local state; null skips broadcast
  recv: (payload: any, peerId: string) => void;
}): { stop(): void };

// ── Convenience presence ─────────────────────────────────────────────
//
// Thin wrapper around installPresenceProtocol for the simple case
// (single per-room state, no custom retry/heartbeat). Apps that need
// finer control use installPresenceProtocol directly.
broadcastPresence(state: { roomId: string; payload?: any }): void;
getPresence(roomId: string): Promise<Array<{ peerId: string; payload: any }>>;

// ── Activity / tray ──────────────────────────────────────────────────
//
// noteActivity() pulses the tray icon's signal-strength glyph briefly
// when network traffic flows. Throttled — frequent calls coalesce into
// one pulse per ~200ms. Tray icon registration + click + context-menu
// (Reconnect / Disconnect / Status…) are owned by the network service,
// not by user apps.
noteActivity(): void;

// ── Mock-net (test harness) ──────────────────────────────────────────
//
// When `?mocknet=1` is on the URL, the WebRTC + relay reachability
// probes short-circuit to success and `ensureOnline()` resolves
// immediately. Visual-regression + Playwright runs use this so the
// dial-up modal's post-connect UI is reachable without real signaling.
readonly MOCK_NET: boolean;                   // matches `?mocknet=1`

// ── Diagnostics (Internals app) ──────────────────────────────────────
//
// Used by the Internals app's Network tab. Reactive read-only state.
getConnections(): Array<{ roomId: string; appId: string; peerCount: number; txBytes: number; rxBytes: number }>;
getPeerStats(roomId: string): Array<{ peerId: string; rtt?: number; txBytes: number; rxBytes: number; lastSeen: number }>;
getMessageLog(): Array<{ ts: number; roomId: string; action: string; dir: "tx" | "rx"; peerId: string | null; bytes: number }>;
clearMessageLog(): void;

// ── WebSocket-shaped channel over Trystero ──────────────────────────
//
// Used by WASM apps (Doom) that bundle code expecting `globalThis.WebSocket`.
// Under SES the app cannot mutate the global; the WASM shim binds to
// instances returned by this factory. The returned object satisfies
// the WebSocket interface (EventTarget + readyState constants + send/
// close + the four on* handler properties) so the WASM glue's
// prototype-shimming works. Multiplexed across one Trystero room per roomId.
openWebSocket(roomId: string, opts?: { protocols?: string[] }): NetWebSocket;

interface NetWebSocket extends EventTarget {
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
  readonly readyState: 0 | 1 | 2 | 3;
  readonly url: string;
  binaryType: "arraybuffer" | "blob";
  send(data: string | ArrayBuffer | Blob | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  onopen: ((e: Event) => void) | null;
  onmessage: ((e: MessageEvent) => void) | null;
  onclose: ((e: CloseEvent) => void) | null;
  onerror: ((e: Event) => void) | null;
}

// Class statics (so app shims can mirror them):
NetWebSocket.CONNECTING: 0;
NetWebSocket.OPEN: 1;
NetWebSocket.CLOSING: 2;
NetWebSocket.CLOSED: 3;
```

**TURN config.** v1's `TURN_SERVERS` const (`js/network/index.js`) lists the public free Metered openrelay endpoints. The service injects this into every Trystero `joinRoom` call so apps don't think about TURN. Apps that pass their own `turnConfig` to `joinRoom` win; otherwise the central list is used. Lives in system code, not in app surface.

**Dial-up modal.** The network service owns the modal — its mount, show/hide, the Connect / Cancel / Retry / Disconnect buttons, the "Reaching relays (N/M)…" progress text, the live stats panel (peers / rooms / relays / tx / rx), the modem screech + DTMF audio pacing, and the error banner ("Last attempt failed: <error>"). Apps trigger it implicitly via `ensureOnline()`; the modal is system-mounted and owned. See `NetworkDialUpModal` in the system-widgets section.

**WebRTC + relay probes.** v1's `probeWebrtc` (multi-STUN with `onHost` + `onSrflx` callbacks) and `probeRelays` (parallel reachability checks against each signaling URL) run during `connecting`. These are system-internal — the only app-visible result is the connection-state transition + `lastError` code.

### `pc-os/identity`

```ts
type Identity = {
  pubkey: string;        // 64-hex Ed25519
  xpub: string;          // 64-hex X25519 (for encryption)
  screenName: string;
  profile: Profile;
  prefs: Record<string, unknown>;
};

type Profile = {
  bio?: string;
  avatar?: string;       // path to image in VFS, or null
  away?: { message: string; since: number };
};

current(): Identity;
loadOrCreate(): Promise<Identity>;
setScreenName(name: string): Promise<void>;
setProfile(p: Partial<Profile>): Promise<void>;
setPref<T>(key: string, value: T): Promise<void>;
getPref<T>(key: string, fallback: T): T;
onChange(handler: (id: Identity) => void): () => void;

// Crypto seam (apps that sign things — Calendar invites, Buddies messages)
sign(message: Uint8Array): Promise<Uint8Array>;
verify(message: Uint8Array, signature: Uint8Array, pubkey: string): Promise<boolean>;
```

### `pc-os/mail`

```ts
type Mail = {
  id: string;
  from: { pubkey: string; screenName: string };
  to: string[];          // pubkeys
  subject: string;
  body: string;          // markdown
  attachments?: Array<{ name: string; size: number; blob: Blob }>;
  received: number;      // ms epoch
  read: boolean;
  flags?: { archived?: boolean; flagged?: boolean };
};

type Envelope = Omit<Mail, "id" | "received" | "read" | "flags"> & { draftId?: string };

sendEnvelope(envelope: Envelope): Promise<{ id: string }>;
listInbox(opts?: { unreadOnly?: boolean }): Promise<Mail[]>;
get(id: string): Promise<Mail | null>;
markRead(id: string): Promise<void>;
archive(id: string): Promise<void>;
moveToTrash(id: string): Promise<void>;

readonly TOPIC_RECEIVED: string;  // pc-os/bus topic — Mail fires this when a new envelope arrives

// Preview renderers contributed by other apps via their manifest's
// `plugins["pc-os/mail"]`. Mail iterates this list when rendering an
// inbox row, calling each renderer until one returns non-null. Each
// renderer is invoked in its providing app's compartment, returns
// either a widget tree (rendered by Mail in its preview pane) or null
// (unmatched — Mail tries the next renderer).
type MailPreviewRenderer = {
  appId: string;                                          // providing app id
  render: (mail: Mail) => WidgetTree | null;
};
getPreviewRenderers(): MailPreviewRenderer[];
```

### `pc-os/buddies`

Facade over `js/buddies/{net,presence,protocol,sounds,debug}.js` (~835 LOC carried wholesale). Owns the lobby (the always-on peer-to-peer presence room), the IM channel, the chat-room registry, the per-buddy crypto helpers (Ed25519 signing, X25519 ECDH encryption, PBKDF2 room keys), and the chime sounds.

```ts
// ── Roster shape ─────────────────────────────────────────────────────
//
// The roster is the set of peers in the lobby right now. There's no
// stored "friends list" — roster is who's online. (Apps like Cards
// that want a persistent friends list build it on top via
// pc-os/storage.)

type BuddyStatus = "available" | "idle" | "away" | "offline";  // v1 uses "available", not "online"

type Buddy = {
  peerId: string;                             // Trystero peer id (per-tab)
  pubkey: string;                             // Ed25519 signing pubkey (per-identity, 64-hex)
  ecdhPubkey: string;                         // X25519 encryption pubkey (per-identity, 64-hex)
  screenName: string;
  status: BuddyStatus;
  awayMsg?: string;                           // when status === "away"
  profile?: { bio?: string; avatar?: string };
  rooms?: string[];                           // chat rooms this peer claims to be in (gossiped)
  nowPlaying?: { app: string; title?: string };  // Amp publishes here
  playingGame?: { app: string; label?: string }; // Doom/Chopper/Cards/Hearts publish here
  ts: number;                                 // last update epoch ms
};

// Bus topic — fires whenever any roster record changes. v1 apps
// (Cards, Mail address book, Buddies UI) subscribe via pc-os/bus.on.
readonly TOPIC_PRESENCE_CHANGED: string;      // "cb.buddies.presence.changed"

// ── Roster access ────────────────────────────────────────────────────
getRoster(): Buddy[];
findPeerByPubkey(pubkey: string): Buddy | null;
getRecord(peerId: string): Buddy | null;
getStatus(pubkey: string): BuddyStatus;
getAwayMessage(pubkey: string): string | null;
onRosterChange(handler: (roster: Buddy[]) => void): () => void;  // convenience around TOPIC_PRESENCE_CHANGED

// ── Local presence broadcast ─────────────────────────────────────────
//
// Sets THIS user's status. The service handles broadcasting via the
// lobby's presence protocol (installPresenceProtocol from pc-os/network).
// `setRoomList(rooms)` advertises which chat rooms you're in — Doom uses
// this to publish "🎮 DOOM" so the lobby sees the match without joining.

setStatus(status: BuddyStatus, opts?: { awayMsg?: string }): void;
setRoomList(rooms: string[]): void;
broadcastPresence(): void;                    // force-broadcast (rarely needed)

// Screensaver auto-away bridge — call begin when idle starts, end when
// user activity resumes. Maintains the prior status to restore on end.
beginAutoAway(awayMsg?: string): void;
endAutoAway(): void;

// Cleanly leave the lobby on app quit. Emits a goodbye broadcast so
// peers see you go offline without waiting for the heartbeat to lapse.
announceGoodbye(): Promise<void>;
signOff(): Promise<void>;                     // announceGoodbye + leave lobby

// ── Lobby lifecycle ──────────────────────────────────────────────────
//
// joinLobby / rejoinLobby are normally invoked by the Buddies app on
// boot; other apps don't call these directly. listed for completeness.
joinLobby(): Promise<void>;
rejoinLobby(): Promise<void>;
getLobby(): Room | null;                      // the underlying Trystero room

// ── IM channel (lobby DMs) ───────────────────────────────────────────
//
// Direct messages run over the lobby room (not per-pair rooms). Each
// payload is envelope-signed and X25519-encrypted to the recipient's
// ecdhPubkey. The IM channel also carries control messages (typing,
// read receipts, warn, invite).

type IncomingIM = {
  from: string;                               // sender pubkey
  msgId: string;
  body: string;
  at: number;
};

sendIm(toPubkey: string, body: string): Promise<{ msgId: string }>;
onIm(handler: (msg: IncomingIM) => void): () => void;
sendAck(toPubkey: string, msgId: string): Promise<void>;          // delivery acknowledgement
onAck(handler: (e: { from: string; msgId: string }) => void): () => void;
sendRead(toPubkey: string, msgId: string): Promise<void>;         // read receipt
onRead(handler: (e: { from: string; msgId: string }) => void): () => void;
sendTyping(toPubkey: string, isTyping: boolean): void;            // throttled internally
onTyping(handler: (e: { from: string; isTyping: boolean }) => void): () => void;
sendInvite(toPubkey: string, invite: { scheme: string; url: string; label?: string }): Promise<void>;
onInvite(handler: (e: { from: string; invite: { scheme: string; url: string; label?: string } }) => void): () => void;
sendWarn(toPubkey: string, level: number): Promise<void>;          // legacy warn level
onWarn(handler: (e: { from: string; level: number }) => void): () => void;

// ── Chat rooms ───────────────────────────────────────────────────────
//
// Rooms are peer-gossiped — you discover them by seeing other peers'
// `rooms[]` arrays in the lobby (presence broadcasts) and joining ones
// you want. There is no central registry. Each room has its own
// Trystero room id derived from the room name (+ password if any).

type ChatRoom = {
  name: string;
  members: Buddy[];
  topic: string;
  // Send a chat message to everyone in the room.
  send(message: string): Promise<{ msgId: string }>;
  onMessage(handler: (msg: { from: string; body: string; msgId: string; at: number }) => void): () => void;
  // Topic, kick, backfill, room metadata — moderation primitives.
  sendTopic(topic: string): Promise<void>;
  onTopic(handler: (e: { from: string; topic: string }) => void): () => void;
  sendKick(targetPubkey: string, reason?: string): Promise<void>;
  onKick(handler: (e: { from: string; target: string; reason?: string }) => void): () => void;
  sendBackfillReq(since?: number): Promise<void>;          // request recent message log
  sendBackfillResp(toPubkey: string, messages: Array<{ body: string; from: string; at: number }>): Promise<void>;
  onBackfill(handler: (e: { from: string; messages: any[] }) => void): () => void;
  sendRoomMeta(meta: Record<string, unknown>): Promise<void>;     // arbitrary room-wide settings
  onRoomMeta(handler: (e: { from: string; meta: Record<string, unknown> }) => void): () => void;
  leave(): void;
};

joinChatRoom(name: string, opts?: { password?: string }): Promise<ChatRoom>;
leaveChatRoom(name: string): Promise<void>;
listJoinedRooms(): string[];
getJoinedRoom(name: string): ChatRoom | null;

// ── Crypto helpers ───────────────────────────────────────────────────
//
// Ed25519 sign / verify and X25519 encrypt / decrypt operate on the
// local identity by default; verify takes a pubkey for cross-peer
// verification. passwordKey/encryptWithKey/decryptWithKey are for
// password-protected chat rooms.

sign(message: Uint8Array): Promise<Uint8Array>;
verify(message: Uint8Array, signature: Uint8Array, pubkey: string): Promise<boolean>;
encryptForPeer(toEcdhPubkeyHex: string, plaintext: Uint8Array): Promise<Uint8Array>;
decryptFromPeer(fromEcdhPubkeyHex: string, ciphertext: Uint8Array): Promise<Uint8Array | null>;
passwordKey(password: string, salt: Uint8Array): Promise<CryptoKey>;
encryptWithKey(key: CryptoKey, plaintext: Uint8Array): Promise<Uint8Array>;
decryptWithKey(key: CryptoKey, ciphertext: Uint8Array): Promise<Uint8Array | null>;
newMsgId(): string;                           // for de-duping receipts

// ── Sounds ───────────────────────────────────────────────────────────
//
// The classic AOL-era chimes — gated on a per-event throttle so a
// busy lobby doesn't machine-gun your speakers. Apps that want to
// trigger these explicitly (e.g. a notification on app-specific
// events) can call them; otherwise they fire automatically from the
// presence protocol (door open/slam) and IM channel (ding/knock).

sounds: {
  doorOpen(): void;                           // a buddy came online
  doorSlam(): void;                           // a buddy went offline
  messageDing(): void;                        // incoming IM
  knock(): void;                              // attention attempt (sendWarn high level)
};
```

**Apps consuming pc-os/buddies beyond the Buddies app:**
- **Cards** subscribes to `TOPIC_PRESENCE_CHANGED` for the online-dot indicator on roster entries; uses `getRoster()` + `findPeerByPubkey` to map game players to roster records.
- **Doom** publishes the "🎮 DOOM" sentinel via `setRoomList(["🎮 DOOM"])` so the lobby announces an open match. Soft-imports (catches if Buddies isn't installed).
- **Mail** uses `findPeerByPubkey` for incoming-mail sender display + `encryptForPeer` for sealed envelopes.
- **Chopper / Hearts / Solitaire / Cards** — game lobby publishing follows Doom's pattern.

**What's NOT here:**
- A persistent friends-list store (v1 has none; `addBuddy`/`removeBuddy` from the earlier draft were invented and have been removed). Apps that want a friends list build one on top via `pc-os/storage`.
- A central `listRooms()` endpoint. Room discovery is peer-gossiped — you see other peers' `rooms[]` arrays in their presence broadcasts. Building a "rooms in the lobby right now" view is `getRoster().flatMap(b => b.rooms || []).filter(unique)` — a one-liner, not a service method.

### `pc-os/storage`

```ts
// All keys are namespaced under the calling app id automatically.
// No cross-app key collision possible — `storage.get("foo")` from filer
// and `storage.get("foo")` from amp are different storage slots.

get<T>(key: string, fallback: T): T;
set<T>(key: string, value: T): void;
getJson<T = unknown>(key: string): T | null;
setJson(key: string, value: unknown): void;
remove(key: string): void;
clear(): void;
subscribe(key: string, handler: (value: unknown) => void): () => void;
```

### `pc-os/time`

```ts
// Mockable wall clock. Tests can swap out the impl to make
// deterministic time-based assertions work.
now(): number;                  // ms since epoch
setTimeout(fn: () => void, ms: number): number;
clearTimeout(id: number): void;
setInterval(fn: () => void, ms: number): number;
clearInterval(id: number): void;
```

### `pc-os/lifecycle`

```ts
// Handlers fire once for the calling app (which is a singleton compartment).
onBeforeQuit(handler: () => void | Promise<void>): () => void;
onPageHide(handler: () => void): () => void;

// Self-quit. Closes all of this app's windows, runs onBeforeQuit handlers,
// then tears down the compartment. Used by app "Quit" menu items.
quit(): Promise<void>;
```

### `pc-os/bus`

```ts
on(topic: string, handler: (payload: any) => void): () => void;
emit(topic: string, payload?: any): void;
```

**Standard topic constants** — each service exports its own `readonly TOPIC_*` strings rather than centralizing them here, so apps subscribe via service-relative names:

| Topic constant | Exported by | Payload |
|---|---|---|
| `TOPIC_NETWORK_STATE` | `pc-os/network` | `(state, lastError)` |
| `TOPIC_NETWORK_PEER_STATS` | `pc-os/network` | per-room peer/byte aggregates |
| `TOPIC_NETWORK_MESSAGE` | `pc-os/network` | per-message log entry |
| `TOPIC_PRESENCE_CHANGED` | `pc-os/buddies` | roster delta |
| `TOPIC_RECEIVED` | `pc-os/mail` | inbound envelope |
| `TOPIC_WINDOWS_CHANGED` | `pc-os/window` | open-window-set delta |

Apps' own topics should be namespaced: `cb.<app-id>.<event>` (matching v1's `cb.buddies.presence.changed` convention).

### `pc-os/dialog`

```ts
type DialogOpts = { title?: string; okLabel?: string; cancelLabel?: string };

alertDialog(message: string, opts?: { title?: string; okLabel?: string }): Promise<void>;
confirmDialog(message: string, opts?: DialogOpts): Promise<boolean>;
promptDialog(message: string, opts?: DialogOpts & { defaultValue?: string; trim?: boolean }): Promise<string | null>;

type CustomDialogOpts<T> = {
  title?: string;
  body: WidgetTree;             // arbitrary widget tree rendered inside the dialog
  buttons?: Array<{ label: string; value: T; primary?: boolean }>;
  windowClass?: string;         // CSS class on the dialog window for app-specific sizing
  // Optional autofocus target inside the body — by name, e.g. "primary".
  // Widgets opt-in by passing { autoFocusName: "primary" } so the dialog
  // host knows which one to focus when the dialog mounts. Replaces v1's
  // hand-rolled focus-an-input-on-open pattern; no DOM ref required.
  autoFocus?: string;
};
customDialog<T>(opts: CustomDialogOpts<T>): Promise<T | null>;

// Standard About dialog — every app gets a consistent layout
aboutDialog(opts: {
  appName: string,
  version: string,
  icon?: string,                // Icon name (resolved through Icon registry)
  copyright?: string,
  credits?: string | WidgetTree,
  license?: string,
  url?: string,
}): Promise<void>;
```

### `pc-os/files`

```ts
type PickPathOpts = {
  title?: string;
  mode: "directory" | "file" | "any" | "save";
  startPath?: string;           // default "/"
  okLabel?: string;             // default "Choose"
  filter?: (entry: Entry) => boolean;  // hide entries that fail
  // For mode: "save"
  defaultName?: string;
};
pickPath(opts: PickPathOpts): Promise<string | null>;

showProperties(entry: Entry): void;        // opens Properties window
openQuickLook(entry: Entry): void;         // opens Quick Look preview
```

### `pc-os/notifications`

```ts
type ToastOpts = { duration?: number; kind?: "info" | "warn" | "error" };

showToast(message: string, opts?: ToastOpts): void;
showSnackbar(message: string, action?: { label: string; run: () => void }): void;
```

### `pc-os/clipboard`

```ts
// === Simple text (90% of cases) ===
readText(): Promise<string>;
writeText(text: string): Promise<void>;

// === Rich content ===
type WritableClipboardItem = {
  [mime: string]: Blob | (() => Promise<Blob>);
};
type ReadableClipboardItem = {
  types: string[];
  getType(mime: string): Promise<Blob>;
};
read(): Promise<ReadableClipboardItem[]>;
write(items: WritableClipboardItem | WritableClipboardItem[]): Promise<void>;

// === Convenience ===
readImage(): Promise<Blob | null>;           // image/png, image/jpeg, image/webp
writeImage(blob: Blob): Promise<void>;
readHtmlOrText(): Promise<{ html: string | null; text: string }>;
readFiles(): Promise<File[]>;                // Windows-style "Copy file" from Explorer
hasType(mime: string): Promise<boolean>;     // for enabling/disabling Paste buttons

// Paste interception is NOT here — it's a widget prop:
//   TextField({ onPaste(items, event) {...} })
//   TextArea({ onPaste(items, event) {...} })
//   RichTextEditor({ onPaste(items, event) {...} })
```

### `pc-os/tray`

```ts
type TraySpec = {
  id: string;                          // unique within the app (only one tray slot per id)
  icon: string;                        // resolved through Icon's name registry
  label: string | (() => string);      // reactive — re-renders chip on change
  onClick?: () => void;
  onContextMenu?: (anchor: { x: number; y: number }) => void;
  attention?: boolean | (() => boolean); // pulses the chip when true
  // Optional cosmetic theming the system honors:
  iconColor?: string | (() => string);
  badge?: string | number | (() => string | number | null);
};

register(spec: TraySpec): () => void;     // returns an unregister fn
update(id: string, partial: Partial<TraySpec>): void;
unregister(id: string): void;
flashActivity(id: string): void;          // brief animation; app-internal "you have new mail" flicker
has(id: string): boolean;
```

### `pc-os/intent`

Facade over `js/file-opener.js`, `js/url-schemes.js`, `js/external-drop.js`, and `js/app-registry.js` (~1,500 LOC carried wholesale). Owns the full cross-app dispatch surface: file-type → app resolution, URL scheme routing, external file drop sniffing, and the launch / intent-broadcast protocol.

```ts
// ── Slots (the canonical intent payload) ─────────────────────────────

type Slot = {
  kind: string;                         // app-defined: "show" | "openFile" | "openFolder" | "compose" | ...
  instanceKey?: string | number;        // stable id when the slot maps to a cached window
  [key: string]: unknown;               // app-defined payload (path, url, draftId, to, subject, body, ...)
};

// ── App launch / intent dispatch ─────────────────────────────────────

// Launch another app (or this one again — "show me"). The system
// loads the target app's compartment if not already running, queues
// the slot, fires onReceive in the target.
open(appId: string, slot: Slot): Promise<void>;

// Subscribe to intents arriving at the calling app. The initial launch
// intent is queued and fires once the first handler registers.
onReceive(handler: (slot: Slot) => void): () => void;

// ── File opening (the resolver chain) ────────────────────────────────
//
// Given a VFS path, route to the right app by examining the file
// record's type / creator / mime / extension. The full resolver chain
// (from js/file-opener.js) handles every record type:
//
//   1. Alias indirection — resolve `target` recursively
//   2. App / game / wallpaper / saver records — launch via openApp,
//      NOT open-as-file
//   3. Shortcut records — dispatch to URL (http → window.open;
//      internal scheme → dispatchUrl; VFS path → recurse)
//   4. Generic file records — try mime/extension sniff (PDF →
//      Viewer, etc.) → fall back to object URL in new tab
//   5. Typed records — use `creator` field if set (overrides
//      type-based lookup), otherwise `appForType(type)` reverse
//      lookup walks the registry for a manifest whose `opens` array
//      matches the type
//   6. Failure — show the "Can't open" dialog with the file's type
//      and a hint about which apps might handle it

openFile(path: string): Promise<void>;
openEntry(entry: Entry): Promise<void>;       // when caller already has the stat record

// Find apps that handle a given type (drives "Open With…" submenus
// when v2 adds that feature). Returns the registered apps whose
// `opens` array matches, in registry order.
appsForType(type: string, mime?: string): AppManifest[];

// ── URL scheme routing ───────────────────────────────────────────────
//
// Schemes are an implicit `id = scheme` claim — Filer claims `filer:`
// by being id "filer", Paint claims `paint:`. Apps can override or
// add aliases via manifest `scheme` / `schemes[]`. The two-pass index
// build (explicit-first, implicit-second) means explicit always wins
// on collisions; collisions log a warning at boot.

parseSchemeUrl(url: string): { scheme: string; path: string; params: URLSearchParams } | null;
schemeIndex(): Record<string, string>;         // scheme → app id
appForScheme(scheme: string): AppManifest | null;
listSchemes(): string[];                       // for diagnostics + Internals

// Route a URL through the scheme dispatcher. Equivalent to
// `open(<resolvedAppId>, { kind: "openUrl", url, params })`. The
// target app's onReceive handler sees the standard "openUrl" slot kind.
dispatchUrl(url: string): Promise<void>;

// ── Portable web-link wrapper (#link=...) ────────────────────────────
//
// Internal URLs like `paint:join?s=...&k=...` aren't shareable — they
// won't open in a browser. The web-link wrapper encodes an internal
// URL into a real `https://…/#link=<base64url>` carrier the system
// unwraps on boot. The collab-invite flow depends on this — the host
// generates the internal URL, the link sharer copies the wrapped form,
// the peer's browser navigates to the carrier, boot unwraps and
// dispatches.

toExternalLink(internalUrl: string): string;   // wraps in #link=
fromExternalLink(url: string): string | null;  // unwraps, returns internal URL
consumeLinkOnBoot(): void;                     // system calls this once at boot to drain location.hash

// ── External file drop pipeline (OS files onto desktop / app windows) ─
//
// The system mounts document-level dragover/drop suppressors to kill
// the browser's default snap-back. When a real file drop lands on a
// drop target (desktop, Filer folder, Trash, an app's onFileDrop), the
// pipeline runs:
//
//   1. extractDropFiles(dt) — synchronously pull File[] from the
//      DataTransfer. Chromium also gets FileSystemFileHandle for the
//      "Save to original location" later.
//   2. For each File: magic-byte sniff (NOT extension) via js/magic.js
//      to classify as text / raster / audio / video / generic.
//   3. Build a typed record:
//        text  → { type: "txt",   creator: "text",  body }
//        raster → { type: "image", creator: "paint", blob, meta }
//        audio  → { type: "music", creator: "amp",   blob }
//        video  → { type: "movie", creator: "flick", blob }
//        other  → { type: "file",  blob, icon: <type hint> }
//   4. importDropFilesInto(records, destFolder) — writes the records
//      into the VFS, returns the new VFS paths.
//   5. Routes to the appropriate app via openFile.
//
// Most apps don't call this directly — Window's `onFileDrop` prop
// hands the already-imported VFS paths to the app. But apps that need
// to handle raw OS file drops on Box-level targets (Filer, Mail
// compose attach-file, Paint open-as-layer) can invoke the pipeline.

dataTransferHasFiles(payload: DragPayload): boolean;
importDroppedFiles(payload: DragPayload, destFolder: string): Promise<string[]>;
                                              // returns array of new VFS paths

// ── Failure UX ───────────────────────────────────────────────────────
//
// Standard "Can't open <name>" dialog. The system shows this from the
// resolver chain when no app matches; apps can also invoke it explicitly
// when an opener fails partway through.
showOpenError(opts: { name: string; type?: string; hint?: string }): void;
```

**Canonical slot kinds** (from "Slot — canonical kind values" table earlier):
- `"show"` — bring app to front, no other args
- `"openFile"` — `{ path }` — open this file
- `"openFolder"` — `{ path }` — open this folder (Filer)
- `"openUrl"` — `{ url, params? }` — route a scheme URL
- `"compose"` — `{ to?, subject?, body?, draftId?, attachments? }` — Mail / Buddies compose
- `"edit"` — `{ id, ... }` — open editor for an item
- `"join"` — `{ inviteUrl }` — collab session join (Text/Page/Sheet/Paint/Slide)

App-defined kinds prefix with the app id to avoid collisions: `"amp:add-to-playlist"`, `"buddies:add-friend"`.

### `pc-os/audio`

```ts
// Managed AudioContext — one per page, lazy-created, resumed on first
// user-gesture call. The first call may show a "click to start audio"
// affordance if no gesture has happened yet. The returned AudioContext
// is the real Web Audio context (no membrane proxy); apps call its
// decodeAudioData, createBufferSource, createOscillator, createGain,
// createBiquadFilter, createAnalyser, etc. directly.
getAudioCtx(): Promise<AudioContext>;

// Master gain node — apps connect their output here, not to ctx.destination.
// The system mixes all app outputs through this single chain so the volume
// slider in the taskbar tray acts as a global mute/level.
getMasterGain(): Promise<GainNode>;

// Master analyser — taps the master bus for app-wide spectrum/waveform
// access. Used by Amp's tray EQ chip and the Amp spectrum visualizer,
// future wallpaper-mode visualizers (sonar), and the system-wide
// volume meter widget.
getMasterAnalyser(opts?: { fftSize?: number; smoothing?: number }): Promise<AnalyserNode>;

// Helpers for apps that need to bring in script-tag-style audio dependencies.
loadScript(url: string): Promise<void>;        // loaded once, cached
loadWorklet(url: string): Promise<AudioWorkletNode>;

// Streaming media playback (Amp MP3s, Flick drum-machine samples). The
// system owns the underlying <audio> element + MediaElementAudioSourceNode
// connected to the master bus; the app gets only a typed controller.
// The `Audio` widget wraps this for declarative lifecycle.
playMedia(opts: { src: string; loop?: boolean; volume?: number }): MediaController;

type MediaController = {
  play(): void;
  pause(): void;
  stop(): void;
  seek(seconds: number): void;
  setVolume(v: number): void;       // 0..1
  setLoop(loop: boolean): void;
  isPlaying(): boolean;
  currentTime(): number;
  duration(): number;
  onEnded(handler: () => void): () => void;
  onTimeUpdate(handler: (seconds: number) => void): () => void;
  onError(handler: (e: Error) => void): () => void;
  dispose(): void;                  // tear down the element + source node
};

// Global volume (taskbar slider drives this; apps may read for display)
getMasterVolume(): number;                     // 0-1
setMasterVolume(value: number): void;
isMuted(): boolean;
setMuted(muted: boolean): void;
onVolumeChange(handler: (v: number) => void): () => void;
```

### `pc-os/midi`

```ts
type FluidSynth = {
  loadSoundfont(url: string): Promise<void>;
  noteOn(channel: number, note: number, velocity: number): void;
  noteOff(channel: number, note: number): void;
  programChange(channel: number, program: number): void;
  controlChange(channel: number, controller: number, value: number): void;
  pitchBend(channel: number, value: number): void;
  panic(): void;                                // all notes off
  output: AudioNode;                            // connect to your gain or to getMasterGain()
  dispose(): void;
};

createFluidSynth(opts?: { soundfont?: string }): Promise<FluidSynth>;
```

### `pc-os/canvas`

Skia factories paired with the `Canvas` primitive's `draw(skCanvas)` callback.

```ts
// Color + font parsing (pure; no async)
parseColor(css: string): [r: number, g: number, b: number, a: number] | null;
resolveFontFamily(css: string): string | null;       // picks first non-generic family

// Paint factory — fill, stroke, color, anti-alias, blend mode, dash, shadow.
makePaint(opts: {
  color?: string;
  style?: "fill" | "stroke";
  strokeWidth?: number;
  antiAlias?: boolean;
  blendMode?: "src-over" | "multiply" | "screen" | "overlay" | string;
  shader?: SkShader;
  imageFilter?: SkImageFilter;
}): SkPaint;

// Path factory — paths are mutable; build then draw.
makePath(): SkPath;                                  // SkPath has moveTo/lineTo/quadTo/cubicTo/arcTo/close/addRect/addOval

// Image factory — decode a VFS blob into a Skia image.
makeImage(blob: Blob): Promise<SkImage>;

// Live-video-frame ingest — Cam's per-frame filter pipeline, future
// effects (video chat). Returns an SkImage of the current frame; cheap
// to call per-frame because Skia can sample directly from a
// VideoFrame / HTMLVideoElement texture without a CPU readback.
makeImageFromVideoStream(stream: MediaStream): VideoSource;

type VideoSource = {
  currentFrame(): SkImage | null;   // null until first frame arrives
  onFrame(handler: (img: SkImage) => void): () => void;  // called per RAF
  dispose(): void;
};

// SVG parser — turn an SVG string into a list of paths the app can
// transform and paint individually. For static SVG that's just shown
// as-is, pass the SVG as a data: URI to the Image primitive instead.
parseSvg(svg: string): { paths: SkPath[]; viewBox: { x: number, y: number, width: number, height: number } };

// Shader factories
makeLinearGradient(p0: Point, p1: Point, colors: string[], stops?: number[]): SkShader;
makeRadialGradient(center: Point, radius: number, colors: string[], stops?: number[]): SkShader;

// Font / typeface — register a custom font once; widgets and Canvas
// draws using `font-family` resolve through this registry.
loadFont(family: string, url: string): Promise<void>;
hasFont(family: string): boolean;

// Per-frame pixel I/O — for filter pipelines, flood fills, etc.
readPixels(skCanvas: SkCanvas, rect: { x: number, y: number, width: number, height: number }): Uint8ClampedArray;
writePixels(skCanvas: SkCanvas, rect: { x: number, y: number, width: number, height: number }, data: Uint8ClampedArray): void;

type Point = { x: number, y: number };
```

### `pc-os/menu`

```ts
// The shared MenuItem shape. Used by pc-os/menu's imperative API AND by
// the declarative `Menu` / `MenuButton` / `ContextMenu` widget `items`
// props — same type, same renderer.
type MenuItem = {
  label: string;
  icon?: string;                              // Icon registry name; rendered as leading mask-image
  shortcut?: string;                          // Display-only accelerator (e.g. "⌘S" or "Ctrl+S"); pair with pc-os/keyboard.register for actual binding
  onClick?: () => void;
  submenu?: MenuItem[];                       // nested menu (Popover-anchored)
  separator?: boolean;                        // when true, renders as a horizontal separator (other fields ignored)
  disabled?: boolean | (() => boolean);
  kind?: "default" | "checkbox" | "radio";    // default: "default"
  checked?: boolean | (() => boolean);        // shows ✓ or • indicator for checkbox/radio
  radioGroup?: string;                        // groups radio items so only one is checked at a time
};

openMenu(opts: {
  x: number;
  y: number;
  items: MenuItem[];
  onClose?: () => void;
  anchorWidth?: number;                       // for "match anchor width" cases (autocomplete dropdowns)
}): void;

openContextMenu(x: number, y: number, items: MenuItem[]): void;   // shim around openMenu
closeAllMenus(): void;
```

### `pc-os/window`

```ts
// Window identity — both methods accept either an instanceKey (for
// instanceKey-cached windows) or the literal "singleton" sentinel
// (for singleton windows). `null` matches when an app has exactly one
// non-cached window. The system resolves to the calling app's own
// open-set; cross-app focus requires pc-os/intent.open instead.
type WinId = string | number | "singleton" | null;

// Tells the system to focus an already-open window of the calling app
// (matched by id on the <Window> widget). Returns false if no
// matching window is open.
bringToFront(id: WinId): boolean;

// Programmatic close — same flow as user clicking the close button
// (runs onBeforeClose; honors return value).
close(id: WinId): Promise<boolean>;

// Read-only — which windows the app currently has open. `id` matches
// the window's identity for bringToFront / close above.
listOpen(): Array<{ id: WinId; minimized: boolean; focused: boolean }>;

// Reactive read-only cluster state — Amp queries this to drive its dock
// chain (Player → main → Playlist → Viz, etc.). The returned signal
// reflects current group membership and dock layout for the given
// `group` attribute. Members are identified by window `name` (which
// equals the window's manifest `title` field — see Window props).
//
// Today only Amp uses group= clustering; the API is forward-compatible
// for any future multi-window app that opts in.
getCluster(group: string): () => ClusterState;

type ClusterState = {
  lead: { name: string } | null;                // window name (= manifest title)
  members: Array<{
    name: string;                               // window name (= manifest title)
    dockTo?: string;                            // refs another member's name
    dockSide?: "top" | "bottom" | "left" | "right";
    dockAlign?: "start" | "center" | "end";
    rect: { x: number; y: number; width: number; height: number };
    focused: boolean;
    minimized: boolean;
  }>;
};
```

### `pc-os/keyboard`

```ts
type ShortcutSpec = {
  // Accelerator string(s). Modifier order: "ctrl+alt+shift+meta+key".
  // Use "mod" as a portable alias for ctrl on Linux/Win and meta on macOS.
  // Examples: "mod+s", "mod+shift+z", "esc", "arrow-down".
  keys: string | string[];

  // Where this shortcut is live:
  //   "window" — only when one of this app's windows is focused (default)
  //   "app"    — when ANY of this app's windows is focused
  //   "global" — fires from anywhere on the desktop (system limits these
  //              to reserved combos; reject if conflict)
  scope?: "window" | "app" | "global";

  // Reactive — shortcut only fires when this returns true
  when?: boolean | (() => boolean);

  // Handler. Receives a projected KeyboardEvent (key/code/modifier
  // booleans only — no DOM refs). Return `true` to consume the event
  // and stop cascade to lower-priority shortcuts / browser default.
  // Return `false`/undefined to let cascade continue.
  action: (event: KeyboardEvent) => boolean | void;

  // Whether to call event.preventDefault() on a match (default true)
  preventDefault?: boolean;
};

// Register a shortcut. Returns an unregister function (call it to remove).
register(spec: ShortcutSpec): () => void;
```

### `pc-os/wallpaper`

```ts
// Manage which wallpaper is mounted as the desktop background. Used by
// Settings (Wallpaper picker) and by wallpaper apps themselves.
list(): Array<{ id: string; title: string; preview?: string }>;
getActive(): string | null;
setActive(id: string | null): Promise<void>;

// Reactive obstacle mask + grid coords — used by wallpaper apps (Conway,
// Pipes, Sonar, Mandelbrot) to avoid painting over windows, and by
// toy-shell wallpapers (Snake, Arkanoid, Chomp, Invaders, Walls, Turing)
// to align entities to the desktop's 10px grid. The mask is a list of
// occupied rects (cb-windows, dock icons, the desktop watermark).
getObstacleMask(): () => Array<{ x: number; y: number; width: number; height: number }>;
readonly gridCellSize: number;                          // 10
onObstaclesChange(handler: () => void): () => void;
```

### `pc-os/screensaver`

```ts
list(): Array<{ id: string; title: string; preview?: string }>;
getActive(): string | null;
setActive(id: string | null): Promise<void>;

getIdleSeconds(): number;
setIdleSeconds(seconds: number): Promise<void>;
preview(id: string, durationMs?: number): Promise<void>;
```

### `pc-os/net-fs`

P2P file sharing. Backs Wire. Apps build their own sharing UI; the service owns the transfer protocol, partial-file resume, library/manifest exchange.

```ts
type ShareEntry = { path: string; size: number; mtime: number; sha?: string };
type Library = { peer: string; entries: ShareEntry[] };

publish(folderPath: string, opts?: { name?: string }): Promise<{ shareId: string }>;
unpublish(shareId: string): Promise<void>;
listPublished(): Array<{ shareId: string; folderPath: string; name: string }>;

subscribe(peerPubkey: string): Promise<() => void>;     // start exchanging libraries
getLibrary(peerPubkey: string): Library | null;

type TransferOpts = { peerPubkey: string; remotePath: string; localPath: string };
transfer(opts: TransferOpts): Promise<{ id: string }>;
cancel(id: string): Promise<void>;
progress(id: string): { received: number; total: number; rate: number };
onTransferEvent(handler: (e: { id: string; kind: "progress" | "done" | "error" }) => void): () => void;
```

### `pc-os/net-web`

P2P web-site publishing + retrieval. Backs Weave (publisher) and Surf (browser).

```ts
type Site = { id: string; title: string; author: string; updated: number };

publish(siteId: string, files: Array<{ path: string; blob: Blob }>): Promise<void>;
unpublish(siteId: string): Promise<void>;
listPublished(): Site[];

resolve(siteId: string): Promise<Site | null>;
fetch(siteId: string, path: string): Promise<Blob | null>;

getConfig<T>(key: string, fallback: T): T;              // site-wide settings
setConfig<T>(key: string, value: T): Promise<void>;
```

### `pc-os/wren`

WASM Wren VM. Used by Weave for user-authored plugins. Apps create a VM, optionally bind foreign methods, then interpret source.

```ts
type WrenVM = {
  interpret(module: string, source: string): { ok: true } | { ok: false; error: string };
  call(receiver: string, signature: string, args?: any[]): any;
  bindForeign(module: string, className: string, isStatic: boolean, signature: string, fn: (...args: any[]) => any): void;
  defineModule(module: string, source: string): void;
  dispose(): void;
};

createVM(opts?: { stdout?: (line: string) => void; stderr?: (line: string) => void }): Promise<WrenVM>;
```

### `pc-os/media`

Facade over `navigator.mediaDevices` (which SES blocks). Required by Cam and any future video-chat / screen-capture feature.

```ts
getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
getDisplayMedia(opts?: DisplayMediaStreamOptions): Promise<MediaStream>;
enumerateDevices(): Promise<MediaDeviceInfo[]>;
onDeviceChange(handler: () => void): () => void;
```

`MediaStream` returned to apps is the real stream object (apps need it to pipe into `pc-os/canvas.makeImageFromVideoStream`). The stream's tracks are real `MediaStreamTrack`s — apps can call `track.stop()` etc. The membrane policy lets `MediaStream` and its tracks cross because they expose no DOM-traversal API.

### `pc-os/yjs`

Yjs is the collab CRDT used by every document-and-shared app: Text, Page, Sheet, Paint, Slide. This service owns the entire collab pipeline — the Yjs library surface, the Trystero-backed session lifecycle, the invite-link minting/parsing crypto, the diff helpers app bindings build on, the cursor-color resolver. Distilled from v1's `js/collab/` directory.

```ts
// ── Yjs library surface ──────────────────────────────────────────────
//
// The Y namespace re-exports the vendored y.js library: data types,
// undo manager, encoding/decoding for raw protocol use. Apps construct
// their own Y.Doc and the shapes their document needs.

const Y: {
  Doc: typeof YDoc;
  Text: typeof YText;
  Array: typeof YArray;
  Map: typeof YMap;
  XmlFragment: typeof YXmlFragment;
  XmlElement: typeof YXmlElement;
  XmlText: typeof YXmlText;
  UndoManager: typeof YUndoManager;
  encoding: typeof lib0Encoding;          // for raw protocol writes (rarely needed)
  decoding: typeof lib0Decoding;
};

class Awareness {
  constructor(doc: YDoc);
  clientID: number;
  setLocalState(state: any | null): void;
  setLocalStateField(field: string, value: any): void;
  getLocalState(): any | null;
  getStates(): Map<number, any>;            // clientID → state
  on(event: "update" | "change", handler: (changes: AwarenessChanges, origin: any) => void): void;
  off(event: string, handler: Function): void;
  destroy(): void;
}

// ── Session lifecycle (low-level) ───────────────────────────────────
//
// Joins a Trystero room, runs the state-vector handshake on peer-join,
// broadcasts local Y.Doc updates, runs the awareness protocol,
// maintains the member list, fires status callbacks. Apps own the
// editor↔Y.Doc binding (cursor rendering, content sync — see editor
// widgets' `collab` prop which wires y-codemirror / y-prosemirror).

joinSession(opts: {
  appId: string;                            // app's registry id (Trystero appId)
  roomId: string;                           // derived from secret via roomIdForSecret
  password: string;                         // shared secret from the invite (room encryption)
  role: "host" | "peer";
  ydoc: YDoc;
  awareness: Awareness;
  expectHostPubkey?: string;                // peer-only: required for host verification
  docName?: string;                         // host-only: surfaced to peers via status
  hooks?: {
    onStatusChange?: (s: CollabStatus) => void;
    onTeardown?: () => void;                // fires on remote disconnect / network drop
  };
}): Promise<{ leave(): Promise<void> }>;

type CollabStatus = {
  state: "connecting" | "connected" | "disconnected";
  role: "host" | "peer";
  memberCount: number;
  hostName: string;                         // verified host's screen name (peer only)
  hostDocName: string;                      // verified host's document name (peer only)
  participants: Array<{ name: string; role: "host" | "peer"; isSelf: boolean }>;
};

// ── High-level helper (recommended for document apps) ────────────────
//
// Wraps joinSession with the common pattern Sheet/Slide/Page use:
// one session per app, app supplies the binding factory, helper owns
// the Y.Doc + Awareness + lifecycle + teardown + host-key check. Text
// and Paint have bespoke variants for editor-bound + cursor-overlay
// needs; new collab apps build on createDocCollab.

createDocCollab(opts: {
  appId: string;
  scheme: string;                           // url scheme (= app id), for buildJoinUrl
  createBinding: (ctx: { ydoc: YDoc; awareness: Awareness; entry: any }) => DocCollabBinding;
}): {
  isSharing(entry: any): boolean;
  startHost(entry: any, hooks?: CollabHooks): Promise<string>;     // returns invite link
  startPeer(entry: any, descriptor: { roomId: string; secret: string; hostPubkey: string }, hooks?: CollabHooks): Promise<void>;
  pushLocal(entry: any): void;
  stopSharing(entry: any): Promise<void>;
  stopActive(): Promise<void>;              // for app onQuit
};

type DocCollabBinding = {
  seed?(): void;                            // host: copy entry's model into the Y types
  push?(): void;                            // local → shared: diff entry's model into the Y doc
  observe?(): void;                         // wire Y observers; called once on start
  unobserve?(): void;                       // detach observers on stop
};

type CollabHooks = {
  onStart?: (inviteLink: string) => void;
  onStop?: () => void;
  onStatus?: (s: CollabStatus) => void;
};

// ── Invite-link crypto (capability-based; secret-holder = collaborator) ─
//
// An invite is an internal URL `<scheme>:join?s=<secret>&k=<hostPubkey>`.
// The secret is the Trystero room password (encrypts signaling →
// MITM-resistant) and seeds an unguessable roomId. The host pubkey
// authenticates the host via signed-nonce challenge/response — defeats
// a fellow secret-holder spoofing the host.

randomSecret(): string;                                          // 32 random bytes, b64url
randomNonce(): string;                                           // 16 random bytes, b64url
roomIdForSecret(secret: string): Promise<string>;                // SHA-256("cb-room|" + secret)
buildJoinUrl(opts: { scheme: string; secret: string; hostPubkey: string }): string;
parseJoinParams(url: URL): { secret: string; hostPubkey: string } | null;
signRoomNonce(privateKey: CryptoKey, roomId: string, nonce: string): Promise<Uint8Array>;
verifyRoomNonce(hostPubkeyHex: string, roomId: string, nonce: string, sig: Uint8Array): Promise<boolean>;

// ── Text-diff helpers (string-backed bindings) ──────────────────────
//
// For apps whose document is a string they push into a Y.Text on
// debounced save (Page's contenteditable HTML, any string-snapshot
// model). The diff is the minimal single-splice between two strings.

computeTextDiff(prev: string, next: string): { start: number; delLen: number; insStr: string } | null;
applyTextDiff(yText: YText, prev: string, next: string): void;
adjustCaretAcrossDelta(selStart: number, selEnd: number, delta: any[]): [number, number];

// ── Model-diff helpers (keyed-collection bindings) ──────────────────
//
// For apps with structured documents (Sheet cells, Slide cards). The
// document is one or more Y.Maps holding plain-JSON units keyed by
// stable id. On each local mutation, the binding diffs current model
// vs last-pushed snapshot and writes only changed/removed keys —
// concurrent edits to different units merge, same-unit edits are
// last-writer-wins.

stableStringify(value: unknown): string;
snapshotUnits(units: Record<string, unknown>): Record<string, string>;
diffSnapshots(prev: Record<string, string>, next: Record<string, string>): { set: string[]; del: string[] };
pushUnits(ymap: YMap, prevSnap: Record<string, string>, units: Record<string, unknown>): Record<string, string>;
readUnits(ymap: YMap): Record<string, unknown>;

// ── Cursor colors ────────────────────────────────────────────────────
//
// Deterministic per-peer color from a pubkey. Same pubkey → same color
// across windows + sessions. Used by the y-prosemirror / y-codemirror
// remote-cursor renderers (the `cursorColor` prop on editor `collab`
// configs falls back to this).

cursorColorForPubkey(pubkey: string): string;                    // CSS color
```

**Why one big service:** the Y library, the session lifecycle, the invite crypto, the diff helpers, and the cursor-color helper are all only useful together. Splitting them across services would force apps to import from 4-5 places for one feature. Keeping them in `pc-os/yjs` matches v1's `js/collab/` directory shape and the way apps use it.

**What's NOT here:**
- `y-codemirror` and `y-prosemirror` bindings — these live INSIDE the `CodeEditor` and `RichTextEditor` widget impls, hidden behind the editor's `collab` prop. Apps never call `yCollab(yText, awareness)` directly; they pass `collab: { yDoc, yText, awareness }` and the editor wires its native binding.
- UI chrome — the share-status chip and the share-info dialog live in `pc-os-widgets/collab` (`CollabStatus`, `ShareInfoDialog`). See the widget-lib section.
- App-specific business logic (host/peer entry points keyed to a Filer file, etc.) — apps own that.

### `pc-os/pdf`

PDF rendering. Wraps the vendored pdfjs. Backs Viewer.

```ts
type PdfDoc = {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  getOutline(): Promise<Array<{ title: string; dest: any; items: any[] }>>;
  destroy(): void;
};

type PdfPage = {
  width: number;
  height: number;
  render(skCanvas: SkCanvas, scale: number): Promise<void>;
  getTextContent(): Promise<{ items: Array<{ str: string; transform: number[] }> }>;
};

loadDocument(blob: Blob, opts?: { password?: string }): Promise<PdfDoc>;
```

### `pc-os/llm`

LLM facade over web-llm. Backs Butler.

```ts
type LlmEngine = {
  streamText(prompt: string, opts?: { temperature?: number; maxTokens?: number; system?: string }): AsyncIterable<string>;
  generate(prompt: string, opts?: { temperature?: number; maxTokens?: number; system?: string }): Promise<string>;
  unload(): void;
};

listModels(): Promise<Array<{ id: string; size: number; loaded: boolean }>>;
createEngine(modelId: string, opts?: { onProgress?: (loaded: number, total: number) => void }): Promise<LlmEngine>;
```

The service owns the underlying Web Worker (Web LLM inference runs off the main thread); the engine returned to the app is a typed proxy. Apps never construct a `Worker` directly — see `pc-os/worker` for the general worker-spawn seam.

### `pc-os/worker`

Compute-heavy app code spawns through this service rather than `new Worker(...)` (which SES disables). Returns a structured-clone RPC channel.

```ts
type WorkerProxy = {
  post(message: any, transfer?: Transferable[]): void;
  onMessage(handler: (message: any) => void): () => void;
  onError(handler: (e: Error) => void): () => void;
  terminate(): void;
};

// `script` is a relative path inside the calling app's directory (e.g.
// "./worker.js" — resolved by the system, not the app, so the app
// cannot point at arbitrary URLs).
spawn(script: string, opts?: { type?: "module" | "classic"; name?: string }): WorkerProxy;
```

Backs Butler's LLM inference worker today and any future heavy-compute app. The worker script runs in its own realm; whether it inherits SES restrictions is a Phase 0 spike item (likely yes — same SES lockdown applied to the worker realm).

## What carries over from the v1 branch

**~70% of v1's source code is kept wholesale.** What gets rewritten is the UI layer (widgets + app code + per-window CSS plumbing) on top. The services, vendored deps, build infrastructure, and one big paint scaffold all carry over.

### Service implementations (kept; `js/system/services/*`)

Every `pc-os/*` facade in this spec is a thin, curated wrapper over one of these. The audit work that uncovered `pc-os/yjs`'s missing surface revealed the same pattern across every service: v1 has the code, the spec's job is faithful exposure.

| `pc-os/*` facade | Carried-from-v1 implementation (LOC) | What it provides |
|---|---|---|
| `pc-os/vfs` | `js/vfs/` (~1.2k) | mount table, file types (folder/alias/note/image/music/movie/file), network shares under `/Network/<peer>/`, drafts, recents, events, `followById` |
| `pc-os/network` | `js/network/index.js` (~1k), `presence.js` (~105), `sounds.js` (~213) | Trystero singleton + instrumented `joinRoom`, dial-up modal w/ Connect/Cancel/Retry, state machine, `installPresenceProtocol`, TURN config, WebRTC + relay probes, `getTrystero` escape hatch, tray + signal-strength glyph, diagnostics (peer stats, message log) |
| `pc-os/identity` | `js/identity.js` | Ed25519 + X25519 keypairs, IDB persistence, profile, prefs, sign/verify |
| `pc-os/mail` | `js/mail/` (~5 modules) | envelope protocol, threading, drafts, attachments, send, identity, preview-renderer registry |
| `pc-os/buddies` | `js/buddies/{net,presence,protocol,sounds,debug}.js` (~835) | lobby join/leave, roster + presence (`TOPIC_PRESENCE_CHANGED`), IM channel (send/recv/ack/read/typing/invite/warn), chat rooms (topic/kick/backfill/meta), `setRoomList`, auto-away, screensaver bridge, sounds (door open/slam/ding/knock), `encryptForPeer`/`decryptFromPeer`, password-key derivation |
| `pc-os/yjs` | `js/collab/{y-session,doc-collab,invite,text-diff,model-diff,share-dialogs}.js` (~1.2k) | full Yjs surface, joinSession lifecycle, createDocCollab high-level helper, invite crypto, text + model diff helpers, cursor color resolver |
| `pc-os/audio` | `js/audio.js`, `js/midi-fluidsynth.js` | managed AudioContext, master gain, master analyser, script/worklet loaders, playMedia + MediaController, master volume |
| `pc-os/midi` | `js/midi-fluidsynth.js` | FluidSynth engine, soundfont loading |
| `pc-os/dialog`, `pc-os/files`, `pc-os/menu` | `js/dialog.js`, `js/file-picker.js`, `js/menu.js`, `js/quick-look.js`, `js/properties-window.js` | imperative dialog helpers, file picker, menus, Quick Look, Properties |
| `pc-os/intent` | `js/file-opener.js`, `js/url-schemes.js`, `js/external-drop.js`, `js/app-registry.js` | full file-type resolver chain (alias indirection, shortcut, creator override, `appForType` reverse lookup, "Can't open" error), URL-scheme dispatcher (implicit `id = scheme`, explicit overrides, `#link=` web-link wrapper), external-drop pipeline (magic-byte sniff, kind→record routing, FileSystemFileHandle preservation) |
| `pc-os/window` | `js/window-clusters.js` (~321) + `js/window-manager/*` + `js/window-actions.js` | cluster algorithm (drag-together, edge-snap, reflow, cycle guard), bring-to-front + cluster co-activation, `userClosed` persistence, save/restore positions |
| `pc-os/tray`, `pc-os/storage`, `pc-os/time`, `pc-os/lifecycle`, `pc-os/bus`, `pc-os/notifications`, `pc-os/clipboard`, `pc-os/keyboard`, `pc-os/media` | various `js/*` modules | each a thin facade over the existing helper module |
| `pc-os/wallpaper`, `pc-os/screensaver` | `js/canvas-grid.js`, `js/desktop-obstacles.js`, `js/screensaver-orchestrator.js` | layer registration, obstacle mask, grid cell size, idle-trigger lifecycle |
| `pc-os/net-fs`, `pc-os/net-web`, `pc-os/wren` | `js/net-fs/`, `js/net-web/`, `js/wren/` | P2P file share, web-site publishing, Wren VM |
| `pc-os/pdf`, `pc-os/llm`, `pc-os/worker` | wraps `vendor/pdfjs/`, `vendor/web-llm/`, system-level worker spawn | PDF rendering, LLM inference, compute workers |
| `pc-os/canvas` | `js/lib/pc-ui-canvas/skia.js` + `vendor/canvaskit/` | Skia paint/path/image factories, font registry, video-frame ingest |

### Other kept infrastructure

| What | Where it lives | Why |
|---|---|---|
| Solid universal renderer + per-window emotion + Shadow DOM | `js/lib/pc-ui-dom/{renderer,emotion-css,inject-global}.js` | Renderer core works |
| Vendored deps | `vendor/yjs/`, `vendor/trystero/`, `vendor/canvaskit/`, `vendor/tanstack-table/`, `vendor/pdfjs/`, `vendor/web-llm/`, `vendor/doom/`, `vendor/wren/`, `vendor/fluidsynth/`, etc. | Plus `vendor/sucrase/` added in Phase 0 |
| Build pipeline | `vendor/build.sh` + bun + `vendor/package.json` | Stable; same toolchain |
| Service worker | `sw.js` | Phase 0 extends it to add the `.ts` / `.tsx` transpile path (sucrase); same SW, two responsibilities |
| Visual diff harness | `scripts/visual/` | Reused as-is |
| Tokens + cursors + reset | `css/tokens.css`, `css/cursors.css`, `css/reset.css` | Final state of v1's Phase 4 |
| Webview widget impl | `js/lib/pc-ui-dom/widgets/webview.js` | Concept correct; needs `onLoad` callback added |
| `styled()` factory | `js/lib/pc-ui/styled.js` | Correct shape |
| Skia / CanvasKit scaffold | `js/lib/pc-ui-canvas/{skia,paint,yoga-bind,css-parse,hit-test,define-app}.js` | Skia binding + Yoga layout + lightningcss parser. Backs `pc-os/canvas` + the canvas-rendered backend. |

### What IS being rewritten

- All UI widgets (`cb-window`, `cb-table`, `cb-sidebar`, `cb-tabs`, …) → pc-ui catalog widgets
- All app code (`js/apps/*`) → `.tsx` using pc-ui declaratively
- Per-window CSS plumbing (`app-styles.js`, `injectGlobalCss`) → emotion-css per shadow root
- Window widget impl (currently spread across cb-window.js + app-mount.js + window-actions.js — but the cluster algorithm in `window-clusters.js` is kept)
- `h()` calls → JSX
- JSDoc types → real TS types
- SES sandbox-host (new)
- `pc-os/*` facade module map (new — exposes the kept services)

Explicitly NOT carried over: the rest of the v1 widget files, the per-app UI code, the cb-* custom element registrations (kept on v1 as inert tags for legacy CSS selectors; new code uses real widgets from day one).

## Lessons from v1 (informing this spec)

The v1 branch made real progress (35 CSS files → 4; 656 className → ~20; full cb-* absorption) but stalled at the architectural goal because the approach was bottom-up: delete CSS, mass-convert className to inline `style: {}`. The result was apps that traded `className: "foo"` + a CSS file for `style: {...}` + a 50-line bodyStyle object at module top — sideways move.

This spec inverts the approach: build the rich widget catalog **first**, then port apps. Apps then express themselves as widget composition + business logic, with inline `style: {}` rare and `el.style.X` impossible (sandbox).

Other lessons baked into this spec:

1. **Widget variants are non-optional.** v1's Button shipped with one variant (`default`) and apps used `styled(Button, {...})` everywhere to make their app-specific variants. The new catalog ships every needed variant in the widget, and `styled()` is for one-off shapes.
2. **DOM ban needs runtime teeth.** v1 had a lint warning for `className` deprecation; apps still drifted toward imperative DOM as escape hatch. SES Compartments make the escape physically unreachable.
3. **List virtualization is a primitive, not an optimization.** v1's apps (glyphs 2000 tiles, internals process list, wire search results) reached for imperative `document.createElement` loops because pc-ui had no virtualized list. `ListView` ships as a v1 widget specifically to solve this.
4. **Domain reusables don't pollute the core catalog.** v1 had PathBar/ViewToggle/FolderView under `js/` root as system utilities; apps imported them ad-hoc. v2 puts them in their own `pc-os-widgets/files` package so the core catalog stays semantic.
5. **System chrome should consume the same widgets.** v1 had a parallel imperative DOM path for taskbar/desktop/start-menu. v2 has system chrome built from the same pc-ui widgets apps use — one path, one mental model.

## Open questions / risks

- **SES shim weight.** ~70KB. Acceptable per "performance is not a consideration" but flagged.
- **Endo module map setup for Solid + emotion.** **RESOLVED (Phase 0 spike, gates A/B/C — verified in bun AND headless Chromium, zero console errors):**
  - **Lockdown options (gate A):** `lockdown({ errorTaming: "unsafe", overrideTaming: "severe", stackFiltering: "verbose", consoleTaming: "unsafe", domainTaming: "unsafe" })`. Under these options, `solid-js` and `@emotion/css` both import cleanly post-`lockdown()` and function: Solid reactivity runs (a `createMemo` recomputed `10 → 50` after a signal write; the universal renderer mounted reactive DOM that updated on a host-side `setSignal`), and emotion's serializer produces hashed class names. `overrideTaming: "severe"` is the load-bearing knob (both libs assign over inherited frozen data props — the "override mistake"); the others keep V8 stacks/console intact for debugging. *Observation:* Solid effects flush on the microtask scheduler, not inline — `createMemo`/rendered-DOM are the reactivity proof, not synchronous effect side-effects.
  - **Solid placement (gate B):** **Solid runs in the HOST realm only; compartments NEVER import Solid.** The "module-level `Owner` stack bleed" risk is avoided by construction, not mitigated: the compartment builds plain-data widget specs (proven JSON-serializable, no functions/DOM) and hands them across the membrane as inert data; the host's single Solid instance creates all reactivity when its universal renderer walks the spec. Two independent host-side reactive roots were updated independently (updating app A's signal left app B's untouched), confirming no cross-app Owner bleed. There is no per-compartment Solid instantiation — `pc-ui`'s reactive surface lives host-side; the compartment's `pc-ui` namespace exposes only inert spec builders + re-exported reactive helpers that are themselves host-realm bound.
  - **Emotion placement (gate C):** **Emotion runs host-side; no `css()` proxy crosses the membrane in the common path.** The compartment's `pc-ui` `style: {}` objects are plain data; the host's per-window emotion instance (`createInstance({ key, container: shadowRoot })`) turns them into class names *during render*. Verified end-to-end in a real browser: a style object authored inside a Compartment (`{ color: "rgb(255,0,0)", … }`) resolved host-side to a hashed class whose `<style>` rule was inserted INTO the window's shadow root (`cssInShadow=true`, `cssInHead=false`) and produced `computedColor=rgb(255,0,0)` on a styled element. **Vendor-build gotchas pinned for Phase 0 vendoring:** (1) `@emotion/css/create-instance` exports `createInstance` as its **default** export, not a named one — Task 6's `entry.mjs` must `export { default as createInstance } from "@emotion/css/create-instance"`. (2) `solid-js`'s package `exports` resolves to an inert **SSR "server" build** under bun's default conditions (signals don't react); Task 5's vendor bundle MUST force the **browser** condition (e.g. `bun build --conditions=browser`) so the shipped bundle is the reactive build. The browser resolves the reactive build natively, but the bundler does not by default.
- **Webview `onLoad` callback semantics across the SES boundary.** The `frameWin` passed to the callback is a real `Window` (foreign realm). Membrane considerations: the callback runs inside the app's compartment, but `frameWin` is from the host realm. Needs a thin proxy that's revoked on iframe unload so post-`onLoad` access throws.
- **Cross-realm binary data.** **RESOLVED (Phase 0 spike, gate D — verified in bun AND headless Chromium):** membrane policy is **"structured/binary types pass by reference; DOM-bearing objects never cross."** A host service returned a `Blob` and an `ArrayBuffer` into a Compartment via endowments; the compartment read `.size` (11), `.type` (`text/plain`), `await .arrayBuffer()` → decoded text (`"hello world"`), and `ArrayBuffer.byteLength` (3) with no copy — object identity confirmed by-reference (the same `Blob` instance handed back from the compartment was `===` the host's). Inside that compartment, `document`, `window`, `fetch`, `XMLHttpRequest`, and `indexedDB` are all `undefined` (`endowments: {}` plus the structured payloads only) — the `Blob`/`ArrayBuffer` expose no DOM-traversal API. `TextDecoder` is NOT ambient in a Compartment; if a service hands raw bytes it must also endow a decoder or decode host-side. `ReadableStream` is the same shape (no DOM reachability) but was not separately exercised. This membrane policy is pinned for the Phase 0 sandbox-host: `endowments: {}`; only mapped `pc-ui`/`pc-os/*` specifiers + explicitly-passed structured data cross; DOM globals are unreachable by construction (gate D doubles as the runtime DOM-ban proof the Task 13 evil-app test re-confirms).
- **DragStart effectAllowed timing.** Native DataTransfer's `effectAllowed` must be set synchronously inside the dragstart handler. The `DragPayload` projection's setters must write through immediately; spec requires `onDragStart` handlers to be synchronous (no `await`).
- **Lint enforcement.** oxlint custom-rule support is the dependency. If oxlint doesn't support a custom DOM-ban rule, falls back to a custom AST script in CI. Carve-out matches AST shape of `onLoad` callback inside a `Webview(...)` call.
- **Plugin function calls across compartments.** Manifest-declared plugins run in the providing app's compartment; their widget-tree return is rendered in the consuming app's window. Needs a synchronous-ish RPC across SES — likely structured-clone of args + return. Pin this in the Mail / Calendar invite flow in Phase 5.
- **Spec page authoring effort.** ~63 widgets × ~5 variants average × ~3 states = ~700 spec entries. The spec page is its own non-trivial app; possibly auto-generate from a per-widget metadata file.

## Out of scope (separate issue)

Canvas rendering — `pc-ui-canvas` backend + canvas-rendering apps (Doom, Pinball, Mines, Tetris, toy shells, full Paint surface, Slide stage, Amp viz). Tracked in `docs/superpowers/specs/2026-05-31-pc-ui-canvas-design.md`.
