# Platform layering — semantic values cross the boundary

The source tree is layered in tiers. Each tier imports only the tiers
before it in this list:

```text
sdk/std → sdk/platform → sdk/gui → sdk/system → sdk/net, sdk/lib → sdk/wren → apps → shell
```

`scripts/check-layer-direction.mjs` enforces the ladder inside `sdk/`, with a
delete-only ledger (`scripts/check-layer-direction.ledger.json`) for the edges
that still point up. `sdk/platform` may keep `import type` edges to
`sdk/gui` (below).

- **`sdk/std`** is the pure library: signals, time, diffing, fuzzy matching,
  JSON. It imports nothing but vendor code, has no effect outside the
  program that calls it, and must load headless under `bun test`.
- **`sdk/platform`** is the private browser realization: the renderer,
  vendor instances, audio/worker/canvas mechanisms. No program imports it.
- **`sdk/gui`** is the toolkit: retained widgets, shared control/focus policy,
  typed layout/paint/input, and the domain capabilities.
- **`sdk/system`** holds the system services. A module belongs here only if
  there is one per machine and it runs whether or not a program does: files,
  windows, apps, dialogs, the bus, identity, YoreNet, mail, speech.
- **`sdk/net`** holds network objects a program creates and disposes: a
  YoreLink session, a chat room, a socket, an SSH connection.
- **`sdk/lib`** holds the other objects a program creates and disposes:
  history stacks, card decks, the toy-game shell, emulator and emscripten
  engine hosts, the Linux guest, the `sh` interpreter.
- **`sdk/wren`** is the Wren VM, its language service, the bindings generator
  and the generated bindings, plus the Wrench runtime. It sits above the
  services because the generated adapters call every one of them. It is
  private apart from the tooling modules the gate names.
- **`apps/<id>/`** are the programs. They import public modules only.
- **`shell/`** is the desktop session: boot, the desktop, the taskbar and
  the file-manager chrome. It is the composition root and may import
  anything, internals included. Nothing imports it, apart from Filer's
  ledgered use of `shell/file-manager/`.

**Public means no `internal/` segment.** A file under
`sdk/{std,gui,system,net,lib}` whose path has no `internal/` directory is
public: programs may import it, and the Wren generator emits a module for
it. Everything under an `internal/` directory, and all of `sdk/platform/`,
`sdk/wren/` and `shell/`, is private. A class assembled from several files is
one public file that re-exports its internals. `scripts/check-public-imports.mjs`
enforces this for `apps/`, with a delete-only ledger
(`scripts/check-public-imports.ledger.json`).

Inside that ladder, issue #950 supersedes the old #627 handle/driver
architecture for UI. The ownership direction is:

```text
programs: apps/** and the public sdk/{system,net,lib} services
  application state, policy, semantic widget composition
                         ↓
sdk/gui/
  retained widgets, shared control/focus policy, typed layout/paint/input,
  domain capabilities
                         ↓
sdk/platform/renderer/ and sdk/platform/vendors/
  DOM/native realization, geometry/input mechanics, browser events,
  vendor instances
                         ↓
browser APIs
```

The browser backend is private. A value crossing upward must describe a toolkit
or domain concept, not merely hide a browser object behind another name.

The boundary separates shared UI policy from adapter mechanics. Shared control
behavior owns the semantic meaning of custom activation, selection, grouping,
navigation, committed values, event/default-action order, and logical focus
scopes. Renderers realize accepted state. They may own coordinate projection,
clipping, hit testing, native capture, physical focus requests, painting, text
shaping, and resource lifetime, but must report their results through closed
observations/effects rather than choosing semantic outcomes themselves.

Native controls may execute a declared operation when their behavior satisfies
the shared semantic contract. The adapter then reports typed proposal,
provisional, committed, cancellation, and lifecycle stages as required; shared
behavior adopts an observed native transition once and must not execute it a
second time. Each operation has one named executor. Native delegation does not
permit a backend-specific copy of activation, radio-group, slider-value,
navigation, or editing policy.

## What programs and ordinary widgets may use

- Semantic widgets from `sdk/gui/toolkit.ts`.
- Closed layout, paint, geometry, input, selection, and accessibility values.
- Typed widget commands and immutable value events.
- Narrow domain capabilities such as `RichTextEditor`, `CodeEditor`, `Sheet`,
  `Slide`, `Canvas`/`VectorCanvas`, media players, `WebView`, and engine widgets.
- The semantic `Window` for title, keyboard, geometry, visibility, ownership,
  and frame events.
- Non-UI services such as networking, VFS, timers, and typed storage helpers.

Applications do not receive renderer targets, attachments, elements, roots,
contexts, stylesheets, native events, selections, observers, vendor instances,
or transferable canvas objects.

Closed mount, operation, focus-request, editing-session, and resource IDs may
cross the boundary as value-only correlation tokens. They include the relevant
mounted lifetime, are never native handles, and cannot resolve native objects
through a caller-visible lookup. A late completion must not affect a disposed or
remounted widget. Native peers, selections, composition objects, capture objects,
and vendor resources remain private to their adapter for the entire session and
are disposed there.

## Forbidden compatibility architecture

Do not introduce or restore any of these:

- `Widget.el`, `.node()`, `.raw`, `.hostEl()`, `attachPlatform()`, `mountInto()`,
  `adoptEl()`, or a generic native-host callback;
- a branded `HostEl`, `CanvasEl`, public `WindowHandle`, or other opaque wrapper
  whose runtime payload is still a browser node;
- `unknown`, `any`, casts, or hand-declared structural interfaces used to hide
  a browser-shaped value;
- generic tag, class, attribute, selector, style-property, method-call, or query
  protocols;
- a method-for-method facade over `HTMLElement`, CSSOM, Canvas 2D, Range,
  Selection, observers, or browser events;
- app-local DOM/native drivers or a driver compilation exemption;
- platform code importing application modules or constructing application UI.

An opaque type is not automatically a good boundary. For example, replacing
`CanvasRenderingContext2D` with an interface containing `fillStyle`,
`beginPath`, `lineTo`, and `fill()` is still a canvas facade. Add closed scene,
pixel, sprite, path, or domain operations instead. Likewise, a window handle
that wraps an element is renderer infrastructure, not the application-facing
window model.

## Adding a missing capability

When app code needs browser/vendor mechanics:

1. Name the reusable concept the app is missing.
2. Define a closed value/command/event contract below `sdk/platform/renderer/`.
3. Add a semantic widget in `sdk/gui/` that retains only that contract's state.
4. Put native realization and vendor lifecycle in renderer/platform code.
5. Migrate every consumer in the slice and delete the old route.
6. Test the contract with the recording renderer and the implementation in a
   real browser.

If the proposed contract needs arbitrary property names, method names, tags,
selectors, style strings, `unknown`, or a host handout, stop: the reusable
concept has not been identified yet.

Capability implementations may use DOM/native APIs internally. They must not
import upward (`sdk/system/**` and above, `apps/**`, `shell/**`), branch on app id/title/content, or return a native value upward.
Application policy is supplied as typed callbacks/services declared by the
capability contract.

Platform implementations may refer to GUI declarations with `import type` when
an implementation must satisfy a closed semantic contract owned by `sdk/gui`.
Such references must erase at runtime and may not import GUI behavior, widget
constructors, mutable registries, or other runtime code upward. Prefer neutral
contract declarations when both layers own independent implementations. A
type-only edge does not authorize platform code to decide shared policy.

## Window boundary

`sdk/gui/Window` is the program-facing object, and it IS the window's content
root: a program composes and styles it like any other widget, in one fluent
chain. Renderer-native window handles and the frame node that carries the
chrome are private implementation details used by the window system — the frame
is the mounted root the kernel admits window state on, reachable inside
`sdk/gui` only through `windowFrameNode()`. Program lifecycle helpers return or
accept the semantic `Window`; internal policy code may map it to renderer state
without exposing that mapping. That policy half of a Window — frame state,
reveal, input lead, `frameId()` (the one identity a host needs to look a
window up in a renderer's frame registry; it resolves nothing else) — is
`windowSystem(win)` (`sdk/gui/internal/window-system.ts`), which programs
cannot import and Wren does not generate.

Window policy (dirty-close decisions, singleton/instance routing, desktop
membership, docking intent, modal parent choice) remains in program code as
typed state. Shared focus choice, restoration candidates, modal constraints, and
accepted window transitions remain shared policy. Native mounting, frame
realization, measurement, physical focus application, stacking realization,
capture, coordinate mapping for drag/resize, and animation presentation live
below the renderer boundary and report success, failure, or loss explicitly.

Never solve a window migration by adding another public handle method that
spells a CSS/class/dataset operation differently.

## Renderer-boundary rules

There are three renderers: DOM, Skia/CanvasKit in the browser, and
Skia/Metal on the native desktop. There are two hosts: the browser and
native. Every mistake below multiplies work by that count.
Epic #1491 completed the renderer-boundary migration (`scripts/check-renderer-dom-imports.mjs` now enforces zero DOM-import debt).

1. **A renderer capability widget is for vendor or native behavior only.**
   App and domain policy composes shared primitives: selection, navigation,
   editing, catalogs, document models, export formats. A capability widget
   is justified only when no composition of primitives can do the job:
   CodeMirror's text engine, a camera, a PDF rasterizer.
   *Example:* Sheet's grid selection, keyboard movement, fill handle and
   cell editing used to live in a DOM `sheet-surface.ts`, so Skia could only
   refuse the `sheet` kind (audit A1). #1514 moved the behaviour into a pure
   model (`sdk/gui/internal/sheet-grid.ts`) and drew the grid with ordinary
   widgets: pooled `Text` cells for the visible window, `Box` overlays, an
   `Input` as the cell editor. The kind is gone and Sheet runs on both
   renderers. Code and plain-text editing (#1400) is the same shape: one
   TypeScript editing session in shared code, with a DOM projection and a
   Skia projection that only realize it.

2. **Skia admission rejects anything it does not paint.** A plain-box
   fallback is a silent failure: the window opens, looks plausible, and is
   wrong. `skia-capability-admission.ts` refuses such a widget by name
   (`required`, `owner`).
   *Example:* Skia admitted Slide's `slide-object` and `slide-paint-layer`
   and never painted them, so the author view opened with invisible objects
   (A2). Admission refused them (#1493); #1513 then deleted both kinds and
   composed Slide from widgets Skia already paints. A paint recipe is
   `realized` (typed defaults both renderers resolve with
   `resolveWidgetStyle`; the DOM writes the result inline) or `structural` in
   `SKIA_RECIPE_DISPOSITION`; there is no third value, and a recipe any DOM
   stylesheet styles must be `realized` (`skia-degradation.test.ts`). A new
   recipe whose look the generator cannot lower fails at load, not on
   screen (#1508). A new kind is either realized or refused.

3. **An unbound host seam fails loudly. It never falls back to the
   browser.** A seam a host has not bound throws or reports an explicit
   "unavailable". It does not silently return a default, and it does not
   reach for `window`, `document` or a DOM-renderer module.
   *Example:* `appearance.ts`'s `effectsAvailable()` returns the DOM
   compositor's `hostsEnabled()`, which is false on native even though Skia
   has the effects (D4). `openExternal` and the network probe do nothing on
   native, so YoreNet is silently offline (E11). The fix is a contract the
   host binds (`windowEffects().hostsEnabled()`, a host's `openExternal`),
   or an error naming the missing binding.

4. **`sdk/system`, `sdk/lib`, `sdk/net` and `shell` do not import
   `sdk/platform/renderer/dom/`.** The tier ladder allows those imports,
   since platform sits below all four. The DOM renderer, though, is one
   host's realization. A service that imports it cannot run on the native
   desktop, and it reads DOM state where a renderer-neutral contract
   belongs. `shell/` is covered even though it is the composition root. Its
   exemption is from the tier ladder, not from hosts: `shell/` runs on both
   hosts (`desktop-session.ts` is native chrome too), so a DOM import there
   is a browser-only file inside shared chrome. The browser-host edges in
   `main.ts` and `boot.ts` leave when one host-neutral boot binds a host
   (D3, E1).
   *Example:* `accent-prefs.ts` reads `renderer/dom/theme.ts`, and the
   window services read the DOM `WindowHandle`, which is `null` on native,
   so their paths silently do nothing there (D1). Instead, read a contract
   under `sdk/platform/` (`window-policy-state.ts`, the UI environment's
   preferences) that each host binds.
   **Gate:** `scripts/check-renderer-dom-imports.mjs`, run by
   `bun run typecheck`. Type-only imports count. Its ledger
   (`scripts/check-renderer-dom-imports.ledger.json`) is delete-only, and
   each line names the finding whose fix removes it.

5. **A policy that exists in one renderer is shared before a second
   renderer implements it.** Do not port browser behavior into Skia (or the
   reverse). First move the policy into shared code that both renderers
   report to. Then the second renderer implements only realization.
   *Example:* a `Link` is the browser's `<a target=_blank>`, and a
   `FieldGroup` submits through the browser's implicit form submission.
   Skia has neither (B5, B6). The fix is not Skia link and form code. It is
   a shared rule: press or Enter on a link raises the toolkit `link` event,
   which goes to `dispatchUrl`, and Enter in a single-line field inside a
   `FieldGroup` raises `submit`. The DOM then drops `externalHref` and
   implicit submission. Tab stops (B1) are the same shape: derive them in
   the kernel from semantics, and delete the DOM's `tabIndex` reading.

## Platforms

Yore runs as one of four platform roots, in `shell/platforms/`: `yoreos`,
`macos-app`, `ios-app` and `linux-app`. A root is the one place that decides
what fills every host seam for that platform.

- **`yoreos`** (`yoreos.ts`, `createDesktopRuntime`): YoreOS, the desktop in a
  browser or in the Bun native desktop. It binds the shared seams (apps,
  window system, window mounts, portable link base, file panels). The browser
  bootstraps (`shell/bootstrap-*.ts`) and the Bun desktop
  (`scripts/native/desktop.ts`) are its host adapters and bind the rest.
- **`macos-app`** (`macos-app/`): a standalone macOS app. Every package,
  native or Wrench, runs one composition, `createSingleAppRuntime`
  (`macos-app/runtime.ts`): the window system, its one app record, real
  files and the services its code imports. The build picks those bindings
  from the app's import graph
  (`scripts/native/scriptc/standalone/service-bindings.ts`): a native app's
  from its manifest, a Wrench package's from the generated host adapters
  its program reaches and its run time. A Wrench package's catalog is its
  `.wap`'s app row (`installedWrapRows`, over the project text the package
  carries). Its program's Wren modules are closed over at build time
  (`standalone/wren-modules.ts`) into a reduced `GeneratedBindingsSource`
  (the emitted `wren-bindings.ts`: the carried modules' descriptors and
  host adapters, and the library's module names). The stdlib and the
  control registry read descriptors from the bound source, never from
  `sdk/wren/generated/index.ts`. Nothing in a package's graph imports that
  index (the complete source, `full-generated-bindings.ts`, does, and so do
  the editor-side and build-time modules — the reference, the language
  library, the declarations and the closure), so a package's graph holds no
  module it does not carry; its form apps' gates check it. The emitted entry binds it and the Wren
  worker (`standalone/wren.ts`; the Bun build's worker is
  `standalone/bun-wren-worker.ts`, with no debugger and no drawing surface:
  its init says so, the page's `DrawingThread.unavailable` carries the
  reason, and a Canvas refuses a Wren Paint handler with it — a runtime
  error on the app's Run-time error sheet, "Wren drawing is not available in
  a standalone app"). A Shape's retained picture still draws: the macOS
  root provides `providePictureThread(pictureReplayThread())`, which hands
  it to the window renderer, so it never takes that thread. `wallpaper`
  and `saver` entries are not
  packaged. The YoreOS root is in no package's graph. The macOS root binds
  its own storage and files, the appearance preferences and the identity
  every standalone app shares (`macos-app/shared-store.ts`), and
  `unavailable()` for what it does not provide (`macos-app/bindings.ts`).

- **`linux-app`** (`linux-app/root.ts`): one app as a Wayland program of its
  own, over the same `createSingleAppRuntime` as the macOS app. Service rows
  that only it has are `linuxOnly` in `SERVICE_BINDINGS`, with bindings in
  `linux-app/services/`. Beside it: `linux-desktop/`, the desktop
  (`yore-compositor`), whose host adapter is `scripts/native/linux/desktop.ts`
  and whose graph may hold no app; `linux-netd/`, YoreNet's process; and
  `linux-programs/`, the helper programs (`table.ts`). `docs/linux-desktop.md`
  has the whole.

**The registry.** `shell/platforms/seams.ts` lists every seam: each `bind*`
function exported from `sdk/platform/` or `sdk/system/`, its module, and for
each platform its owner: `shared` (the implementation every platform uses),
`platform` (that platform's own) or `unavailable`. Optional fields: `adapters`
names the host adapters that bind the seam when the YoreOS root itself does
not (binding it in both places throws "already bound"); `unbound` gives the
reason a macOS seam is registered `unavailable` but left unbound. A root binds
through `bindSeam("<seam>", () => bindX(...))`, which also lets
`seams.test.ts` boot each root with fakes and hold what it bound to the
`owner` column. `scripts/check-platform-seams.mjs` (run by `bun run
typecheck`) fails when a `bind*` export has no entry, an entry names a
function that is gone, an adapter's calls and the `adapters` column disagree,
or a root binds a seam without `bindSeam`. A `bind*` that is not a host seam
(a worker binds it in its own realm, a subsystem binds it for itself) goes in
the gate's `EXCLUDED` list with a reason.

**`unavailable`.** A platform never leaves a seam for a caller to fall back
from (rule 3 above). It binds the seam to a function that calls
`unavailable(feature, platform)` (`shell/platforms/unavailable.ts`), which
throws `"<feature> is not available in <where>"` with code `ENOTSUP`. Today the
macOS app binds nine seams this way. The other 48 it registers `unavailable` are
left unbound, each with its `unbound` reason: a probe or nullable accessor
(`clipboardHostBound` gating Copy) reads them, or their unbound path is quiet,
so a stub would change how the app behaves now. They wait for the plan that
decides what a standalone app has. Do not stub one to make the table look
finished.

**Where native code goes.** macOS-only native code (AppKit, Metal, helpers the
app launches) goes in `sdk/platform/native/macos/`. Native code that more than
one platform can use goes in `sdk/platform/native/`. Linux native code
goes in `sdk/platform/native/linux/` (TypeScript over D-Bus, PTYs, FUSE; the C and
Rust under it and in `yore-native/src/linux/`). None of them imports upward
(`sdk/system` and above, `apps/`, `shell/`); a root or adapter reaches it. The
macOS root itself is checked by
`scripts/native/scriptc/standalone/tsconfig.json`, not the root `tsconfig.json`,
since it imports `node:*` and `scripts/native/*`.

**Adding a seam.** Export the `bind*` from its module, add the `SEAMS` entry
(owner per platform, plus `adapters` or `unbound` if they apply), bind it
through `bindSeam` in each root that owns it, and run `bun run typecheck`.
File panels are the model: `sdk/platform/file-panels.ts` exports
`bindFilePanelHost`, every root binds one, and a dialog asked for with nothing
bound throws.

## Enforcement

`bun run typecheck` runs the architecture gates. In particular:

- every `apps/**/*.ts(x)` file compiles without `lib.dom`; there is no
  driver allowlist;
- production `sdk/gui` compiles without `lib.dom`;
- public toolkit signatures reject native types, `unknown` browser seams,
  `R`/`r` prefixes, and implementation terminology;
- applications cannot import private widget implementation modules;
- tag-bearing generic widgets and retired host/mount APIs are rejected;
- `sdk/` imports follow the tier ladder, and apps import public modules
  only (both with delete-only ledgers);
- `sdk/system`, `sdk/net`, `sdk/lib` and `shell` stay off
  `sdk/platform/renderer/dom/` (renderer-boundary rule 4, delete-only
  ledger);
- remaining temporary DOM ledgers are delete-only and must reach zero before
  #950 is complete.

Passing the typecheck is necessary, not sufficient. A structural browser type
or renamed facade may compile without DOM libraries and is still forbidden.
Review public contracts semantically, then run agent-browser interaction and
visual parity checks against the exact known-good revision.

## Review questions

For every boundary change, ask:

1. Can the caller express what it wants without knowing how a browser renders
   it?
2. Can a second renderer implement the contract without emulating DOM/CSSOM?
3. Does the renderer retain all native identity and lifecycle?
4. Are events immutable toolkit/domain values rather than browser events?
5. Did the slice delete the old path instead of adding a compatibility layer?
6. Is each new module in the right tier, and public or `internal/` as its
   callers need?
7. Does it work on every renderer and host, or refuse loudly where it
   cannot? Does any policy live in only one renderer?

If any answer is no, the migration is not complete.
