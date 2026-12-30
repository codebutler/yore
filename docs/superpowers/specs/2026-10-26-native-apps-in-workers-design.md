# Native apps in workers — the program/compositor split (#1973)

**Issue:** #2703
**Status:** design, for review (epic #1975, layer 3; pairs with #1974)
**Written:** 2026-10-26 against `69394bb6e`

---

## 0. Two corrections to the ticket's premise

1. **Calc and Clock are not native TypeScript apps.** Both ship as Wrench
   `.wap` projects (`shell/bundled-wap-catalog.ts:10-21`) and already run
   their program in a Wren VM worker (`docs/wren-workers.md`). Clock has no
   TypeScript at all (`apps/clock/clock.wap` is the whole app). The native
   Calc tree (`apps/calc/{index,view,engine}.ts`) still exists but is not in
   `shell/app-table.ts`; `shell/wrap-app-manifest.test.ts:9` pins
   `APP_TABLE.calc` undefined. It is kept alive by the headless renderer
   harnesses (`scripts/native/helper-phase2-calc-child.mjs`,
   `scripts/e2e/fixtures/canvas-host.mjs`, `scripts/check-calculator-imports.mjs`).
   So the first *registered* migration is **Tips** and native Calc is the
   **protocol harness** (§ 11).
2. **There is no per-window accounting and no Not Responding window state
   yet.** `WindowFrameProjectionState` carries `attention` and nothing like it
   (`sdk/platform/renderer/window-frame-contract.ts:345`); no module names a
   frame budget. The frozen-worker lifecycle (§ 7.5) *depends on* #1969 and
   #1970 for the typed state it sets; this design adds the detector and the
   terminator, not the state.

## 1. Decision

A native TypeScript app's `create()`, its view setup, its signals, stores and
event handlers run in a **per-app module worker**. The main thread keeps what
the ticket says it keeps — layout, painting, **focus and input** — and that is
exactly the kernel's `MountedRoot` (`sdk/gui/widget-kernel.ts:2122`), the real
renderer under it, and the window system above it.

The cut is therefore **between `WidgetNode` and `MountedRoot`**, not between
the kernel and the renderer:

```text
worker (one per app)                          main thread
──────────────────────────────                ─────────────────────────────────────────
create() · view setup · signals               ProcessRecord · window system · documents
WidgetNode tree (sdk/gui widget classes,      shadow WidgetNode tree (kind + state only,
  app handlers, widget-class policy)            relay handlers per InteractionState flag)
RemoteRoot  ── RenderPatch[] batches ──▶      MountedRoot (focus, input routing, button/
            ◀── WidgetEvent values ────         check/slider/tab/scroll shared policy)
            ── RenderCommand / frame cmds ─▶  WidgetRenderer (DOM or Skia) · frame chrome
            ◀── results · frame events ───
```

Why this line and not "the whole kernel in the worker":

- `WidgetHostInputSink.key()`, `button()`, `pointerDown()` and `event()`
  **return synchronously** (`sdk/platform/renderer/types.ts:2240-2320`):
  `KeyDeliveryResult.nativeDefault` (`:2194`) is read by the DOM renderer
  inside the browser's `keydown`. A worker cannot answer that.
- The DOM renderer's executors are `native-peer` for buttons, checks, sliders,
  editing and scrolling (`sdk/platform/renderer/dom/dom-renderer.ts`,
  `inputConfig`): the browser's own control acts during the event and shared
  behavior "adopts an observed native transition once"
  (`.claude/rules/platform-layering.md`). That correlation
  (`prepareButtonKey`, `button-native-activation`) is `MountedRoot` state.
- A main-side stand-in for a worker-resident `MountedRoot` would be "a
  backend-specific copy of activation, radio-group, slider-value, navigation,
  or editing policy", which the layering rule forbids.
- Keeping `MountedRoot` on main leaves **every renderer and every shared policy
  unchanged**. Only app handlers and widget-class policy become asynchronous.

What makes it feasible today:

- `sdk/gui` compiles without `lib.dom` (gate in `bun run typecheck`), and the
  native Calc view already mounts under Bun with
  `typeof window === "undefined"` asserted
  (`scripts/native/helper-phase2-calc-child.mjs:39-40`, `initializeUi`).
- The kernel already speaks only values across its port: `RenderSnapshot`,
  `RenderPatch` (`types.ts:1317`), `RenderCommand` (`:1383`), `WidgetEvent`
  (`:1577-2076`), `WidgetEventResponse` (`:2076`). `KeyValueSample` already
  strips the three callables (`Omit<KeyInput, "preventDefault" |
  "stopPropagation" | "consume">`, `:2142`).
- `MountedRoot.queue()` coalesces per `${id}:${type}` and `flush()` hands one
  detached batch to `renderer.apply(tree, batch)` on a microtask
  (`widget-kernel.ts:3297-3417`). That batch is the message.
- A `WidgetNode` reaches its root through a ~20-method surface
  (`_root.command` ×17 call sites, `queue`, `flush`, `queueChildren`,
  `update{Check,Slider}{State,Membership}`, `checkEligibilityChanged`,
  `environment`, `renderer`, `admitSubtrees`, `hasSnapshotAdmission`,
  `whenReady`, `editing`, `selectInputLead`, `pressAccessKey`, and the
  window-frame state trio). That surface is the `RemoteRoot` interface.
- `WidgetNode.#on()` sets the matching `InteractionState` flag the first time
  a handler of a type is registered (`widget-kernel.ts:1915-1930`,
  `interactionFor` at `:430`). Every snapshot therefore already declares which
  event types its widget hears, which is what tells the shadow root which
  event types to relay (§ 2.2) and the renderer which native events to
  subscribe to.
- Wren programs are the working precedent for a program in a worker driving
  main-thread widgets: `sdk/wren/bindings/dispatch.ts` (handles by id, blocks
  by id, `fireCallback` at `:243`), `docs/wren-workers.md`,
  `docs/wren-watchdog.md`, and Wrench's hold-and-replay of held keys
  (`sdk/wren/runtime/runtime.ts:2969-3000`).

This pairs with #1974: the tree has to be off main before per-window layout
can be, and the shadow tree is the thing a layout worker would later own.

## 2. Components

### 2.1 Worker side

- **`app-worker.ts`** (new, `sdk/system/apps/internal/worker/`): the module
  the page spawns with `createModuleWorker` (`sdk/platform/make-worker.ts:39`,
  the same Blob shim the Wren VM worker needs on GitHub Pages). It receives an
  `init` message, binds the worker-side host seams (§ 6), imports the app's
  entry (`manifest.module()` URL, or the HMR entry URL), calls `create()` with a
  **proxied `AppFactoryContext`**, and answers lifecycle RPCs.
- **`RemoteRoot`** (new, `sdk/gui/internal/remote-root.ts`): implements the
  `_root` surface a `WidgetNode` uses. `queue()` coalesces exactly as
  `MountedRoot.queue()` does and flushes on a microtask by posting the batch;
  `command()` posts fire-and-forget commands and returns `{ type: "none" }`, and
  answers reads from a mirror (§ 4.4); it never owns focus, input or button
  state. It is bun-tested headless against the `RecordingRenderer`
  (`widget-kernel.ts:5341`) on the other end of a `MessageChannel`.
- **`toolkitApp` in the worker** is unchanged source
  (`sdk/system/windows/internal/toolkit-app.ts`): `context.windows.mount(...)`
  is an RPC (§ 7.1), `beginContentGeneration()` runs on the worker's node tree,
  `build(window)` runs there too. `mountView` (`sdk/gui/view.ts:139`) runs as
  is: Solid is pure.
- **Signals** (`sdk/std/signal.ts`) run in the worker unchanged. `effect` is
  Solid's render effect with synchronous flush; the "synchronous DOM bindings"
  it promises are now synchronous patches into `RemoteRoot`'s queue.

### 2.2 Main side

- **Shadow tree:** one `WidgetNode` per worker widget, of the same `kind` with
  the same six state areas, created from `RenderSnapshot`s (mount, `children`
  patches) and updated by the five state patches. A `children` patch names
  ids main may already hold (a reorder, a `mapArray` keep, a reparent): the
  shadow tree **moves the existing node** rather than rebuilding it, per the
  kernel's identity rule (reparenting preserves the attachment and its
  transient state, `2026-08-14-retained-ui-kernel-design.md` § 4), so hover,
  caret and scroll survive a list update exactly as they do today. It is
  mounted in a real `MountedRoot` under the real renderer, so focus, tab traversal, button /
  check / slider behavior, scroll policy, tooltips, drags and outside-press
  routing run on main exactly as today.
- **One relay per dispatch, at the root.** `MountedRoot.#dispatch()` runs
  handlers along the captured route — capture root → target, then bubble
  target → root — with `event.id` the original target throughout
  (`widget-kernel.ts:5039-5075`). A relay on every node would therefore post
  the same event once per ancestor with no way to tell recipient or phase
  apart (a press on a row inside a column: two identical `press` messages).
  So the shadow tree registers **one capture-phase relay on the shadow root
  per event type** that any node in the tree declares; it posts the event
  **once**, with the route main captured (`route: WidgetId[]`, root → target,
  the worker's ids) and each node's attachment generation (§ 3). The worker
  then runs its own `_dispatch` along its own, isomorphic path with its own
  handler registrations — capture and bubble, `stopsPropagation` honoured —
  so the worker **owns propagation and phase**, and nothing is invoked twice.
  Shadow nodes carry the mirrored `InteractionState` flags only so the
  renderer subscribes to the right native events; they hold no app handlers.
- **Declared synchronous answers ride the same route.** Main computes the
  declared response (§ 5) by walking that captured route against declared
  state: the window's keymap at the `Window` level, a control's keys-taken
  value at the focused control, a declared drop accept list at the target.
  The relay returns that response from the root's capture handler, which is
  the earliest point in the route, so the kernel's own ordering is unchanged.
- **Shadow `Window`:** the frame is main's. The worker's `Window` node mirrors
  frame state from `configure` / `geometry-settled` / activation events and
  forwards the frame commands (`set-title`, `set-geometry`, `set-body-size`,
  `set-owner`, `set-appearance`, `move-to`, `set-snap-to-grid`,
  `set-drag-clamp`, `set-carried`, `activate`, `detach`, `on-context-menu`;
  the full list is in `sdk/gui/internal/widgets/window.ts`).
- **App proxy instance:** the `AppInstance` the registry holds is a stub.
  Its **asynchronous** methods (`show`, `hide`, `openFile`, `openUrl`,
  `onQuit`, the published intent methods, `active()` for a verb) are RPCs:
  the registry already awaits `show`/`hide`/`onQuit` (`app-runtime.ts:1496`,
  `:375`). Its **synchronous** reads are answered on main from main
  state: `isVisible()` is consumed as a boolean at `app-runtime.ts:1496` and
  `:1532`, so the stub computes it from the record's windows exactly as
  `toolkitApp.isVisible()` does (`!windowSystem(w).frameState().minimized`
  over `context.windows.windows()`), never by RPC. Scripting verbs keep
  reaching the live instance through `active()` (`apps/calc/scripting.ts:20-33`),
  now an RPC the verb dispatcher already awaits.

### 2.3 The channel

One `MessageChannel` per app worker, **FIFO within each direction**, the way
the Wren client keeps output, errors and host calls on one channel
(`docs/wren-workers.md`, "Transport and lifetime"). FIFO orders what one side
sent; it says nothing about the other side's progress, which is why § 3
fences every event by lifetime. Every
message carries a monotonic `seq`; replies carry the `seq` they answer. Large
payloads (image bytes, a `drawPixels` buffer) are transferables.

## 3. Identity

- **Widget ids** are allocated in the worker (`nextWidgetId` in the worker's
  kernel instance). Main keeps `Map<WorkerWidgetId, WidgetNode>`; the shadow
  node's own id is main's and never crosses. Events are posted with the
  worker's id. A `dispose` patch drops the shadow node and the map entry.
- **Windows** are main objects. The worker addresses one by the window id the
  mount RPC returned; the registry's `ProcessRecord.windows` keeps the real
  semantic `Window` (`app-runtime.ts:275`), so `hasLiveWindow()` and the sweep
  are unchanged.
- **Lifetime fences on both sides.** FIFO orders each direction; it does not
  make the worker's disposal wait for an event main has already posted. Main
  can post a press for widget X, and the worker can dispose X and post its
  `dispose` patch before it reads that press. So:
  - **Main** drops an event for a shadow node it no longer holds, as
    `#dispatch`'s `target._root !== this` check does today
    (`widget-kernel.ts:4971`).
  - **The worker** drops an event whose target is disposed, or whose
    attachment generation no longer matches: every event carries, per node
    on its route, the `_attachmentGeneration` main's shadow node had when the
    event was dispatched (the kernel's own `#captureRoute` compares
    generations, not ids: `widget-kernel.ts:318-340`, `:1299-1315`), and the
    generation is mirrored to main in every snapshot and `children` patch. A
    reparent or an HMR rebuild between post and read therefore rejects the
    event, as the mounted-lifetime rule requires
    (`.claude/rules/platform-layering.md`).
  - **Held defaults** (§ 5.3) record the shadow node's generation at hold
    time and replay only if the node is still mounted with that generation
    when the worker's answer arrives; otherwise the hold lapses.
  - **Worker epoch.** Every message carries the worker's epoch; an HMR
    respawn (§ 7.6) or a relaunch increments it, main drops any message from
    an earlier epoch, and the id map is keyed by epoch so the new worker's ids
    cannot collide with the old one's.
  - The harness test (§ 11) crosses an event with a `dispose` over a real
    `MessageChannel` and asserts the worker rejects it.

## 4. The patch protocol

### 4.1 Worker → main

```ts
type WorkerMessage =
  // One MountedRoot.flush() batch for one window's tree, in flush order.
  | { seq: number; kind: "patches"; window: WindowRef; batch: readonly RenderPatch[] }
  // Fire-and-forget renderer commands; reads carry `seq` and get a "result".
  | { seq: number; kind: "command"; window: WindowRef; command: RenderCommand }
  // Window frame commands (title, geometry, body size, owner, appearance…).
  | { seq: number; kind: "frame"; window: WindowRef; command: WindowFrameCommand }
  // Answer to a main → worker RPC (lifecycle, a verb, a prepare callback).
  | { seq: number; kind: "reply"; to: number; result?: unknown; error?: string }
  // Service calls that must run on main (§ 6): vfs, dialogs, menus, bus…
  | { seq: number; kind: "call"; service: string; method: string; args: unknown[] }
  // A control proposal from the app (checked(true), value(...)): main's
  // controllers decide and observe back (§ 4.5).
  | { seq: number; kind: "control-proposal"; window: WindowRef; id: WidgetId; changes: Partial<ControlState> }
  // Per-request completion: the worker finished handling message `handled`
  // (a held default's cue; HMR release ordering). Not a liveness signal (§ 7.5).
  | { seq: number; kind: "ack"; handled: number; ran: [number, number] }
  // Event-loop liveness: the answer to a "ping", sent from the message handler.
  | { seq: number; kind: "pong"; to: number };
```

`RenderPatch` is used verbatim (`types.ts:1317-1382`): the five state areas,
`children` (a snapshot of the parent's child list, as `flush()` already
re-reads it at `widget-kernel.ts:3384-3400`), `release`, `dispose`. The
closed values inside are the ones at `types.ts:317` (`LayoutState`), `:808`
(`PaintState`), `:985` (`ContentState`), `:1079` (`ControlState`), plus
`SemanticsState` and `InteractionState`. Concrete examples, shaped as the Tips
trace's patches in § 8.3 (`content:423`, `semantics:423`, `control:424`,
`paint:421`, `layout:392`, `children:392`, `dispose:424`), with illustrative
values drawn from `Length` (`types.ts:273`) and `ThemeColor` (`:430`):

```ts
{ type: "content",  id: 423, changes: { text: "Tip 3 of 24" } }
{ type: "semantics", id: 423, changes: { label: "Tip 3 of 24" } }
{ type: "control",  id: 424, changes: { checked: true } }
{ type: "paint",    id: 421, changes: { background: { token: "accent", opacity: 0.18 } } }
{ type: "layout",   id: 392, changes: { hidden: false, width: { unit: "px", value: 180 } } }
{ type: "children", id: 392, children: [/* RenderSnapshot… */] }
{ type: "dispose",  id: 424 }
```

A `ContentState` field that names a **main-only resource** does not cross as
a handle: `imageSource` is a URL or a VFS path (main resolves it through
`readURL`), `canvasSurface` names a surface the worker itself draws on
(§ 6, canvases), `richTextHtml` is a string.

### 4.2 Main → worker

```ts
type MainMessage =
  | { seq: number; kind: "init"; app: string; entry: string; environment: InitEnvironment }
  // An immutable widget event, posted ONCE per kernel dispatch with the route
  // main captured (root → target) and each node's attachment generation; the
  // worker propagates it along its own tree (§ 2.2, § 3).
  | { seq: number; kind: "events"; window: WindowRef;
      events: readonly { event: WidgetEvent;
        route: readonly { id: WidgetId; generation: number }[] }[] }
  // One task's events travel together (§ 13): the worker delivers each in
  // order and flushes once.
  // Accepted control state, from main's controllers, before any event it
  // caused (§ 4.5): a checkbox toggled by its native peer, its radio peers.
  | { seq: number; kind: "control"; window: WindowRef; revision: number;
      changes: readonly { id: WidgetId; control: Partial<ControlState> }[] }
  // Event-loop liveness probe (§ 7.5).
  | { seq: number; kind: "ping" }
  // Window roster and activation order, for the worker's mirrored lifecycle reads (§ 6.1).
  | { seq: number; kind: "windows"; windows: readonly { ref: WindowRef; mounted: boolean }[]; frontmost: WindowRef | null }
  // Frame events: configure, geometry-settled, activate/deactivate, close request.
  | { seq: number; kind: "frame-event"; window: WindowRef; event: WindowFrameEvent }
  // Focus observations the renderer reported for a shadow node.
  | { seq: number; kind: "focus"; window: WindowRef; id: WidgetId; focused: boolean }
  // Answer to a read command (`measure`, `scroll-metrics`, `read-text-selection`…).
  | { seq: number; kind: "result"; to: number; result: RenderResult }
  // Lifecycle and intent RPCs: show, hide, onQuit, openFile, openUrl, a verb.
  | { seq: number; kind: "rpc"; method: string; args: unknown[] }
  // Answer to a service call.
  | { seq: number; kind: "reply"; to: number; result?: unknown; error?: string };
```

`WidgetEvent` is used verbatim: the roughly 80 event kinds at
`types.ts:1577-2076` are already immutable values (`KeyValueSample`, `PressSample` bounds, pointer
deltas). The `serial` rides a **held** event (§ 5.3).

`InitEnvironment` is the page state an app reads synchronously today and the
worker cannot: `isMobile()` / `isTouch()` (`sdk/system/environment.ts`), the
platform for shortcut spelling (`shell/main.ts` sets it), the colour scheme
and accent, the typography defaults, `crossOriginIsolated`, and the site root
for `new URL(…, import.meta.url)` fetches.

### 4.3 Ordering guarantees

- Patches for one window apply in flush order; a `children` patch is applied
  after the state patches of the same flush, as `flush()` orders them
  (`widget-kernel.ts:3402`).
- An event is delivered to the worker after every patch batch that preceded
  the renderer's dispatch of it, because main posts in the order it ran.
- A reply to a service call arrives after any event posted before it (one
  FIFO), so a worker handler that awaits `files.write` then sets a signal sees
  events in the order the user produced them.

### 4.4 Renderer commands and reads

The 17 command sites in `widget-kernel.ts` and the 16 frame-command sites in
`widgets/{widget,window}.ts` split as:

| Kind | Commands | In the worker |
|---|---|---|
| fire-and-forget | `focus`, `blur`, `activate`, `scroll-to`, `scroll-to-end`, `scroll-into-view`, `print`, `set-text-selection`, `write-clipboard`, `capture-pointer`, `release-pointer`, every `set-*` frame command, `move-to`, `detach` | posted; `{ type: "none" }` returned at once |
| live geometry reads | `measure`, `measure-layout` | a synchronous worker → main command with one SharedArrayBuffer status word and six doubles; main measures the current shadow and wakes the worker, or answers `none` if the node is gone |
| other reads | `scroll-metrics`, `read-text-selection`, `read-frame`, `read-authored-geometry` | `read-frame` uses the accepted frame mirror; the others still answer `none` until a migrated app needs them |

`MountedRoot.command()` flushes and reads the realized tree. The worker does
the same: it flushes its pending patches, then waits on its own thread while
main measures the current shadow. Main never waits. A first gesture read
cannot return a fabricated zero rect; moves and scrolls cannot leave stale
position in a cache; `measure()` does not subscribe the node to `resize` or
change which handlers run. The wait is bounded at 5 s and an unavailable node
throws. During delivered input, the worker catches that failure per event,
warns, acknowledges the batch and keeps the app alive; the gesture aborts.
During staged `show()`, the failure rejects handoff and takes the relaunch path.
The exceptional SAB is only a reply cell for this synchronous
API; patches, events and service calls still use ordered messages. 29 call
sites in 12 apps read `.measure(` / `measureLayout(` / `.rect()` (`apps/glyphs/view.ts`,
`apps/page/float.ts`, `apps/wrench/view.ts`, `apps/amp/*`, the engine hosts).

### 4.5 Accepted control state is main's, and it flows back unconditionally

`MountedRoot` owns the value of every check, radio and slider: a widget's own
`checked(true)` is routed through `_root.updateCheckState` /
`updateSliderState` before it touches node state (`widget-kernel.ts:1891`),
the renderer's `input` / `change` events update the node through
`updateControlFromRenderer` (`:1269`, called from `#dispatch` at `:4996`),
and the check controller applies a toggle to the control **and its radio
peers** itself. None of that depends on the app having subscribed to
`onChange`: a plain `Checkbox` with no handler still toggles. A headless
probe of the first draft (kind + state shadow, events only on subscription)
ends with main `checked: true` and the worker `checked: false`; `isChecked()`
lies, and the worker's next `children` snapshot puts the old value back on
main.

So accepted control state is a **separate, unconditional stream**:

- **Main → worker `control`:** every accepted control change main's
  controllers make — from a native peer, the shared executor, or a proposal —
  is posted as one revisioned observation listing every affected node (a
  radio and its peers in one message), **before** any `event` it caused, so a
  worker `onChange` handler reads the new `isChecked()`. The worker applies it
  through `updateControlFromRenderer` on its nodes, which writes state without
  queuing a patch, so nothing echoes.
- **Worker → main `control-proposal`:** an app's `checked(v)` / `value(v)` /
  slider `value(v)` is forwarded by `RemoteRoot.updateCheckState` /
  `updateSliderState` as a proposal; main's controller accepts (and observes
  back, with its radio peers) or refuses it. The worker's node keeps the
  proposed value until the observation lands, exactly as the mounted kernel
  keeps a widget's own write pending in its controller today.
- **Revisions reconcile stale snapshots.** Each `control` observation carries
  main's per-window control revision; the worker records the last revision it
  applied and stamps it on every `patches` batch and `children` snapshot. For
  a node main already holds, a worker-sent control area older than main's
  accepted revision for that node is ignored and the accepted state re-sent;
  a newer one is a proposal. Check policy therefore lives in one place, main,
  and the worker's copy is a mirror.
- Text fields (`value`) and sliders use the same stream; `editingExecutor:
  shared` (Skia) and `native-peer` (DOM) both end in `updateControlFromRenderer`.

## 5. What must cross synchronously, and how

### 5.1 The spine

A browser event is one task. Inside it the DOM renderer calls the sink
(`types.ts:2240`) and acts on the answer before the task ends: `key()` →
`nativeDefault: "allow" | "suppress"` (whether to `preventDefault()`),
`event()` / `pointerDown()` → `WidgetEventResponse`, `button()` → whether to
request the native activation. On Skia every executor is `shared`
(`skia-renderer.ts:2086-2095`), so the kernel itself performs the default; on
DOM the executors are `native-peer` (§ 1), so the browser performs it during
the event.

The worker's answer arrives a task later (≈0.05 ms idle, § 8.3). So every
hook whose return value or callable changes what happens *during* the event
is handled by one of three mechanisms, chosen per hook and per renderer:

| Mechanism | When it applies | Precedent |
|---|---|---|
| **Declared policy** — the app states the answer up front as a value; main answers from it synchronously | the answer depends only on data known before the event (a keymap, a kind, a flag, an accept list) | `KEY_OWNING_KINDS` (`widget-kernel.ts:186`), `ControlState.tabKey` / `focusStop` (`types.ts:1120-1150`), `InteractionState` flags |
| **Hold and replay** — main suppresses the default synchronously, delivers the event with a `serial`, and after the worker's `ack` for it performs the default unless the worker said `prevented` | the default is something the toolkit can perform later itself | Wrench's `holdKey` → `afterEvents` → `prevented` serial (`runtime.ts:2969-3000`, `wrench.prevent` at `:2476`, the VM side `prevent_` at `prelude.ts:353`) |
| **Async with default** — the default happens; the handler runs later and may not undo it | the hook's response is the kernel's generic `WidgetEventResponse` and the kernel's documented behavior with no answer is the default | the Wren generator's exemption: "with no answer the kernel does the default (a click bubbles on, a key is not consumed)" (`sdk/wren/gen/program.ts:2069-2075`) |

A fourth class is **not migratable as is**: a hook whose answer is a verdict
the browser needs during the event and that no replay can reproduce. Those
are already named for Wren in `sdk/wren/gen/not-generated.ts` (`TS_ONLY`):
`RichTextEditor.onPaste`, `onLinkClick`, `onCustomLinkPolicy`. An app that
uses one stays on main until the hook becomes a declared policy (an allow list
for links, a paste profile), which is the right redesign anyway.

### 5.2 Hold matrix per renderer

Holding needs a toolkit-side replay. Wrench's controls declare
`keyDefault(sample): "replay" | "native" | "none"` and implement `applyKey`
(`sdk/wren/runtime/controls/types.ts:104-106`, `widget-control.ts`); a held
key is consumed from the browser (`onWindowKey` returns `true`) and replayed
through `applyKey` after the handlers unless prevented.

| Default | Skia (`shared`) | DOM (`native-peer`) |
|---|---|---|
| text editing key (type a character, Backspace, arrows in a field) | holdable: the shared `TextEditingSession` replays | **not holdable** while `editingExecutor` is `native-peer`; the browser edits during the event. Hooks on text fields are *async with default* on DOM. Flipping DOM's editing executor to `shared` (the toolkit already has the session) is a possible prerequisite for apps that need `preventDefault` on a field key; it is not decided here |
| button / check / slider activation by key or pointer | holdable | not holdable; the kernel adopts the native transition once. Apps' `onClick` is already *async* in effect (its handler may return a Promise, `widget.ts:2725`) |
| tab traversal | holdable (shared on both) | holdable |
| scrolling by key or wheel | holdable (`scroll-policy.ts`) | not holdable (`scrollExecutor: native-peer`); wheel hooks are *async with default* |
| a window key's "consume" | declared (keymap) or held: the default is bubbling to content, which main can defer | same |

### 5.3 Inventory of every synchronous hook in `sdk/gui`

Every public hook whose handler returns a response or whose sample carries a
callable, with its mechanism. (Sources: `grep` for `WidgetEventResponse |
void`, `=> boolean`, `@wren-local`, `consume()`, `preventDefault()` over
`sdk/gui`.)

| Hook | Sample callable / return | Mechanism | Notes |
|---|---|---|---|
| `Window.onKey` (`window.ts:916`) | `consume()`, `preventDefault()` (`@wren-local`, `:86-99`) | **declared** for `cx.bindKeys`: the view's `bindings[]` (chord → action) ship as data; main runs the pure `chordMatches` (`view.ts:118`, it reads only `key`, modifiers, `inText`, `inLocalControl`, all main-side facts), returns `consume`, posts `dispatch(action)`. Raw `onKey` handlers: **held** (consume deferred until the ack; `preventDefault` of the browser default only where § 5.2 allows) | a `cx.dispatch` that finds no action (removed at runtime) is a worker fact main cannot see; the action set ships with the keymap and is re-sent when it changes |
| `Widget.onKeyStroke` (`widget.ts:2826`) | returns `WidgetEventResponse` | **held** on Skia; on DOM held only for keys whose default is toolkit-owned (tab, a `KEY_OWNING_KINDS` kind's own keys), else async | the kernel's key route already consults kind tables before handlers |
| text control key sample (`text-control.ts:21-37`) | `preventDefault()`, `stopPropagation()` (`@wren-local`) | Skia: held; DOM: async with default (§ 5.2) | |
| `Tree.onKeys` → `TreeKey.consume()` (`tree.ts:102-110`) | `@wren-local` | the Tree's own navigation is **widget-class policy in the worker**; main needs the arrows consumed synchronously → **declared**: a new closed `ControlState` value in the `tabKey` / `focusStop` family (`types.ts:1132-1142`) — the keys a control takes while focused, set by the widget class — which the kernel honours before routing. `KEY_OWNING_KINDS` (`widget-kernel.ts:186`) is the precedent for a by-kind declaration, not the mechanism: it only tells the scroll policy to stand down | the app's `onKeys` answer for keys the tree does not take is held |
| `ListView` / `DataTable` / `Segmented` / `TabbedPane` / `ToolPalette` / `PropertyGrid` key handling | internal `onKeyStroke` returning `consume` | **declared** through the same control value: each widget class sets the keys it takes | |
| `TerminalKeySample.consume()` (`terminal-surface.ts:30-36`) | `@wren-local` | the terminal is a main-only capability; a terminal app stays on main (§ 10) | |
| `ListboxDismissRequest.keepOpen()` (`listbox.ts:11-21`) | `@wren-local` | **held**: dismissal is a toolkit action main can defer by one ack | |
| `DragStartSample.cancel()` (`drag-drop.ts:50-60`) | `@wren-local` | **held**: Wrench already does this (`dragStarts` + `cancelDrag()` at `runtime.ts:2478-2480`) | |
| `SheetHistoryRequest.handled()` (`sheet.ts:195-203`) | `@wren-local` | **held**: the sheet's own undo runs after the ack unless handled | |
| `Window.onContextMenu` → `preventDefault()` (`window.ts:1243-1260`) | callable | **declared**: a window that handles frame context presses declares it (the handler's presence already sets the flag) and main suppresses the desktop menu | |
| `onClick` / `onRightClick` / `onPointerPress` returning a response (`widget.ts:2725, 2793, 2971`) | `WidgetEventResponse \| Promise<void>` | **async with default** | a press on a link child still activates; a handler that must stop it declares `preventDefault`-shaped policy on the link (`Widget.onLink` exists for that) |
| `onPointer`, `onWheel`, `onResize`, `onDrag` responses (`widget.ts:2820-3022`) | `WidgetEventResponse` | async with default (Skia may hold wheel) | |
| `onOutsidePress` (`widget.ts:2400`) | none, but the kernel's dismissal order is synchronous | main runs dismissal policy (it owns the popup surfaces); the app hears the value | |
| `FileDragSource` → `file-drag-start` response `{ paths, export }` (`types.ts:2082-2089`) | export built during `dragstart` | **declared**: the source's paths are state on the widget (`fileTile` already knows its path); the `export` snapshot is built on main from the VFS | |
| `FileDropTarget` → `file-drop-over` `{ accepted, effect }` | answered during `dragover` | **declared**: an accept predicate becomes an accept *list* (types, extensions, "any folder") on the widget; the drop itself is async | |
| `RichTextEditor.onPaste`, `onLinkClick`, `onCustomLinkPolicy`, `onKeys` (`rich-text-editor.ts:484-538`) | verdict / boolean / response during the browser event | **TS-only, stays on main** (`not-generated.ts` `TS_ONLY`) until redesigned as declared policy | Page, and any app with a rich editor, is late in the order (§ 10) |
| dirty close | — | nothing synchronous: `close(): Promise<boolean>` and `setWindowCloseAction` are value-based, and `TOPIC_BEFORE_CLOSE` fires only after the close is accepted | |

## 6. Services an app calls, and how each is proxied

`create()` receives one finite object, `AppFactoryContext`
(`sdk/system/apps/internal/app-registry-types.ts:69-82`): `windows`, `vfs`,
`catalog`, `content`, `urls`, `lifecycle`. It is proxied whole, but **not
every method is an RPC**: the unchanged `toolkitApp` reads some of it
synchronously, so those are **mirrored reads** fed by main's observations.

### 6.1 Synchronous reads versus asynchronous calls

| `AppFactoryContext` member | Today | In the worker |
|---|---|---|
| `windows.mount(manifest)` | `Promise<Window>` | RPC; resolves to the worker's `Window` node for that `WindowRef` |
| `windows.windows()` | sync `readonly Window[]` (`toolkitApp.hide()` iterates it, `isVisible()` calls `.some()` on it) | **mirrored**: the worker's `Window` nodes for the refs main's `windows` message lists as mounted; main posts the roster on every mount, close, dispose and HMR release, before any event that follows |
| `windows.frontmost()` | sync `Window \| null` (`active()` uses it at once) | **mirrored** from the same message's `frontmost`, which main posts on every activation change |
| `windows.show/hide/close` | void / `Promise<boolean>` | RPC (`close` already asynchronous) |
| `windows.onBeforeClose(win, cb)` | sync `Dispose` | subscribe RPC; the returned function is a **callable wrapper** that posts the unsubscribe, so `windowCloseSubscriptions.get(w)?.()` in `toolkitApp` keeps working |
| `catalog.list()` | sync | **mirrored**: a snapshot in `init`, refreshed by a `catalog` message on every registry change |
| `content.readText`, `urls.openHttp`, `vfs.*` | `Promise` | RPC |
| `lifecycle.onSuspend(cb)` | sync `Dispose` | subscribe RPC + callable wrapper, as above |

The worker's `Window` node mirrors its `frameState()` (minimized, active,
visible, closed) from frame events, so `windowSystem(w).frameState()` reads
in the worker answer from the last observation. Every mirror is updated by a
message that main posts **before** the event that depends on it (a `windows`
roster before the `press` that follows a mount; an activation before the key
that follows it), so a handler never reads a mirror older than the event it
is handling.

Module-level imports (`import { write } from "sdk/system/files.ts"`) already
reach a **bound host** that throws when unbound; the worker binds a posting
implementation of each. The
seams (`grep "export function bind[A-Z]" sdk shell`):

| App-visible module (imports by native apps) | Main-only state | Worker binding |
|---|---|---|
| `sdk/system/files.ts` (99) | the one mount table, user-write policy, sessions, the version ledger | `bindFileSystem(proxy)` (`files/internal/files-binding.ts:11`); `AppFactoryContext.vfs` is already per-process. Blobs cross as transferables; `readURL` returns a string main owns. `watch` subscriptions are tokens with `call` events back |
| `sdk/system/apps.ts` (85) | the registry | `bindAppRuntime(proxy)` (`apps.ts:8`): `loadAppModule(id)` returns a **proxy intent object** whose published methods are RPCs; `quitApp`, `appWindows` (main `Window`s cross as `WindowRef`s), `openApp` |
| `sdk/system/windows/toolkit-app.ts` (65) + `mount.ts` (12) | the window system | `bindWindowMounts(proxy)` (`mount.ts:10`): `mount(manifest)` → main mounts a window whose body is the shadow root for the worker's tree; `setup` runs in the worker against the worker-side `Window` node (today `await manifest.setup?.(appWindow)` runs at `semantic-window-mounts.ts:461`) |
| `sdk/system/dialog.ts` (59) | surfaces, the keyboard broker, sheets per window | RPC; the result is a Promise either way. `customDialog`'s body is a worker widget subtree: the dialog's root is mounted on main as another shadow root. No parking is needed: TypeScript is not suspended inside a host call the way the VM is (`dispatch.ts:255-262`), so its events keep flowing |
| `sdk/system/environment.ts` (35) | the page's mobile gate (`environment/internal/mobile.ts`) | an `init` value; `isMobile()` / `isTouch()` answer from it |
| `sdk/gui/menu.ts` (33) | menu surfaces, z-bands | the `Menu` tree is retained and observable, designed for handlers that run "in its own thread, a moment after the menu opened" (`sdk/gui/internal/menu-tree.ts:1-12`). It crosses like widgets: items are mirrored by id with their rows; `openMenu(...)` is an RPC; a pick posts `click(itemId)`; `onOpen` fills ride the same change notification |
| `sdk/system/windows.ts` (31) | window groups, `TOPIC_BEFORE_CLOSE` | RPC + forwarded events |
| `sdk/system/documents.ts` (29) | the document-window chrome | **stays main**: `installDocumentWindow` is window-system policy; the app's `DocumentCfg` callbacks (`open`, `exporter`, `extraMenuItems`) become RPCs to the worker, `markDocumentEdited` an RPC from it |
| `sdk/system/identity.ts` (22) | IDB + the private key | RPC (the key never left the service anyway) |
| `sdk/system/bus.ts` (22) | one in-process `Map` | a **bridged bus**: `on(topic)` subscribes on main and forwards; `emit` posts; `property(...)` values are mirrored with last-value caching. Dispatch stays synchronous within each thread |
| `sdk/system/tray.ts` (13) | the tray widget layer | RPC; the icon's `Menu` crosses as above; the registry's tray ownership stays main (`registerTrayIcon` at `app-runtime.ts:645`) |
| `sdk/system/prefs/*` (12) | `localStorage` | `bindStorageHost(proxy)` (`sdk/platform/storage-host.ts:29`) with a write-through cache seeded at `init` so reads stay synchronous |
| `sdk/system/clipboard.ts` (10) | `navigator.clipboard`, the page's copy/paste events | `bindClipboardHost(proxy)` (`sdk/platform/clipboard.ts:9`); already Promise-based |
| `sdk/system/audio.ts`, `speech.ts`, `midi*.ts` | the one `AudioContext` | RPC for `tone` / `play` / `beep` / `say`; a `SoundStream` carries transferables; a synth is a handle by id |
| `sdk/std/timers.ts`, `sdk/std/time.ts` | none | run in the worker as is (`setTimeout`); they end with the worker, which is the point (§ 7.4) |
| `sdk/gui/canvas-surface.ts` (26), `drawing-worker.ts` (17) | an `OffscreenCanvas` transferred from main | `canvasPainterWorker` keeps spawning the painter worker **from main** (the transfer source); the app worker sends it state through main, or the canvas's painter module moves into the app worker and main transfers the surface there. Either way the display-paced commit protocol of `.claude/rules/workers.md` is unchanged |
| `sdk/system/kernel/futex.ts` (18) | `SharedArrayBuffer` servicers | already worker-shaped (an emulator's guest thread blocks on main's servicer); untouched. Messages, not SAB, carry the UI protocol, as `docs/wren-workers.md` chose for the VM |
| `sdk/system/screen.ts`, `awareness.ts`, `yorenet.ts`, `nostr.ts`, `notify.ts`, `neighbors/*` | page/network state | RPC + bridged bus properties |
| `sdk/system/keyboard.ts` (1 app) | the capture-phase broker | not proxied; the one caller moves to `cx.bindKeys` |

`AppFactoryContext.lifecycle.onSuspend` and the page-lifecycle flush
(`documents` close hooks) become forwarded events the worker answers with an
`ack` before main proceeds, bounded by the same timeout as `onQuit` (§ 7.3).

## 7. Lifecycle

### 7.1 Launch and show

1. `loadApp` (registry, main) sees `manifest.worker: true` (a manifest field,
   like `scripting:`; absent means main, so nothing changes for the apps not
   migrated). It spawns the worker, posts `init`, and awaits `created`.
2. The worker imports the entry, binds the seams, calls `create(context)`,
   and reports the instance's method names. Main builds the proxy
   `AppInstance` and stores it as `rec.instance` (the load path at `app-runtime.ts:745-760`).
3. `show()` → RPC → the worker's `toolkitApp.show()` →
   `context.windows.mount(manifest)` → RPC → main's `mountWindow` with a
   `setup` that creates the shadow root for the worker's tree and returns the
   `WindowRef`. The worker then runs `adopt(window)`: generation, `build`,
   `onShow`. The window is shown by main when the first `patches` batch for it
   has applied, so a window never appears empty.
4. The registry's `ProcessRecord` is unchanged in shape; it gains
   `worker: AppWorker | null`. `hasLiveWindow()`, `keepsRunning()`,
   `maybeQuit()` and `sweepRecord()` (`app-runtime.ts:310-345, 902-990`) read
   main-side windows and resources exactly as today.

### 7.2 Hide, close, maybeQuit

`hide()` and the per-window close hook are RPCs; `TOPIC_BEFORE_CLOSE` is
forwarded (it fires only once a close is accepted). When the last window
closes, `maybeQuit` runs on main as today; the worker holds nothing that keeps
an app running (timers inside it do not count, exactly as `getProc` timers do
not, `app-runtime.ts:337-342`).

### 7.3 onQuit, retire, kill

- `quitApp` → `retireInstance` (`app-runtime.ts:375`) → RPC `onQuit` with a
  bound (the Wren watchdog's default budget, 5 s) → on reply or timeout,
  `discardRecord` → `sweepRecord` disposes the main windows and shadow trees
  → `terminateWorker(worker)` (`make-worker.ts:27`).
- `retireApp` awaits `onQuit` before releasing windows, as today
  (`app-runtime.ts:996`), with the same bound.
- `killApp` (`:1020`) terminates the worker **first**, then sweeps. There is
  no fiber to abort and no "End" (the VM watchdog's End leaves the VM usable;
  a terminated worker is gone), so the user-facing choice is Wait / Quit App.
- Worker death (`onerror`, a thrown `init`) rejects every pending RPC and runs
  `killApp`; the next launch spawns a fresh worker, as `createVM` does
  (`docs/wren-workers.md`, "A dead VM stays dead").

### 7.4 What the sweep no longer has to find

Everything the app allocated in the worker — `setTimeout`s, `effect`s, store
subscriptions, a forgotten `AbortController` — dies with the worker. The
registry's `proc.*` resource roster stays for main-side resources (windows,
tray, teardowns). The "shows as running after close" class of bug
(`app-runtime.ts:337-342`, issue #90) cannot recur from worker-side state.

### 7.5 A frozen worker: Not Responding (depends on #1969 / #1970)

- **Liveness is the event loop's, not a handler's.** The Wren watchdog can
  time a request because the VM is explicitly *parked* during a host call
  (`worker-client.ts` calls `clock.parked()` / `unparked()`), so "request not
  finished" means "computing". Native JavaScript has no such state: a handler
  that `await`s a slow `files.read` is idle for the whole read, and a
  continuation or a worker-local timer can spin long after its request was
  acknowledged, with nothing inbound outstanding. So per-request `ack`s are
  **not** the liveness signal; they serve held defaults and HMR release
  ordering only.
- **Detector (main): a ping/pong probe of the loop.** While an app has a
  window, main posts `ping` every `budget / 2` (2.5 s with the watchdog's 5 s
  default) and the worker's message handler answers `pong` at once, outside
  any handler. A `pong` missing for a whole budget marks the app **not
  responding**; a loop blocked by a spinning handler, a spinning continuation
  or a spinning timer all fail it the same way, and a healthy `await` longer
  than the budget passes it, because the loop is free. The probe costs one
  tiny message each way per 2.5 s per app. `ran: [start, end]` stamps on the
  shared wall clock (`sdk/wren/watchdog-debug.ts`'s `wallMs`, because
  `performance.timeOrigin` differs per worker) stay on `ack`s for the
  instrument (§ 8.4), to attribute a slow handler. This is the watchdog's
  rule — hung is "has not returned to its message loop", not "has run a long
  time" (`docs/wren-watchdog.md`) — applied to the loop itself.
- **State (window system, #1970):** every window of the app gets the typed
  **Not Responding** frame state the window system renders (title suffix,
  dimmed content). This design sets and clears it; #1970 defines it.
- **Last picture is free:** main's shadow tree and the renderer's realized
  tree hold the last applied batch, so the window keeps painting its last
  state at no cost — it is a live DOM / Skia tree, not a bitmap. Input to it
  is still routed (focus, scroll, tab) and events queue in the channel; an
  interaction the app must answer simply does nothing until it recovers.
- **Recovery:** the next `pong` clears the state (the watchdog's
  `onResponding`).
- **Wait / Quit App:** after a sustained stall (the #1970 policy), the window
  offers Wait (another budget) or Quit App → `quitApp` → RPC `onQuit` → the
  timeout fires (it is hung) → `killApp` → `terminateWorker`. The sweep runs on
  main; nothing waits on the worker.
- **Limit, stated plainly:** this terminates the *app's* long call. A long
  call in our own layout or paint of that window's tree is still main's
  (#1961's `Paragraph.layout`); that is #1974 and layer 2.

### 7.6 HMR (the app-boundary rebuild seam)

The Vite plugin's unit is the registry entry module and its app-local
importers (`docs/superpowers/specs/2026-09-16-app-hmr-view-rebuild-design.md`
§ 2.1); `shell/dev-hmr.ts` hands the re-imported module to
`replaceAppModuleForDevelopment` (`app-runtime.ts:1062`). For a worker app:

- **First cut — two-worker handoff (#2013).** The Vite client passes its
  versioned entry URL alongside the re-imported module. For a worker app
  with one live singleton window and no tray footprint, the registry starts
  a second worker while the old one remains visible. The new worker's
  `windows.mount` binds to that same semantic frame without calling the
  mount adapter again; its patches, frame commands and keymap are staged.
  After its `show()` settles, main retires the old shadow and replays the
  staged updates under the frame in one task, then publishes `rec.worker`.
  The old `onQuit` has a bounded receipt and the old worker is terminated
  afterward. Its late window calls cannot hide or close the adopted frame,
  and calls by app id are refused by the generation fence (§ 7.3). The
  frame's rect, stacking and minimized state never move. A staged `measure()`
  has no mounted shadow to read, so it receives `none`: if `show()` needs that
  read, handoff fails and takes the existing singleton relaunch path. A
  replacement that fails before or during activation also takes that path.
  An `onClose` callback prevents adoption because its closure belongs to the
  old worker. An app whose view loads data after construction
  must keep `show()` pending until its first usable tree exists; Glyphs
  now awaits its icon corpus in `onShow` for that reason.
- **Later — in-worker swap.** The worker itself re-imports the entry and runs
  `release` / `adopt` on its own node tree, so module-level store state
  survives as it does today. That is the `development` seam's current
  contract (`toolkit-app.ts`, `development.owns/release/adopt`) moved inside
  the worker, and it is the follow-up once the respawn path is proven.
- Multi-window, instance-keyed and tray-resident worker apps still take the
  fallback (teardown + relaunch, or a page reload when their state cannot be
  replayed). The document-window rebuild
  (`releaseInstanceWindowForDevelopment`) needs the instance-window RPCs.

## 8. Measurement plan

### 8.1 What is measured

**Per-update latency:** from a signal write in the worker to the frame that
shows it, decomposed into: flush (worker) → `postMessage` → main task start →
`renderer.apply` → paint. **Per-input latency:** from the browser event to the
patch that answers it, decomposed into: dispatch (main) → `postMessage` →
worker handler → flush → `postMessage` → apply → paint. **Main-thread cost:**
the longest task main spends in `apply` for a migrated app, and the
frame-clock stalls (`localStorage["yore.canvas.clockDebug"]="1"` →
`yoreFrameClock.dump()`, `sdk/platform/browser-frame-clock-debug.ts`).

### 8.2 Budget

| Quantity | Budget |
|---|---|
| added click → update latency over the same view on main | ≤ 1.5 ms median, ≤ 4 ms p95 (quiet host, `uptime` < 10) |
| input → paint, end to end | p95 within one display frame (16.7 ms at 60 Hz) |
| main's `apply` for a migrated app's typical batch | no long task (≥ 50 ms) attributable to it; no new frame-clock stall |
| a 2 000-widget first mount | ≤ 10 ms transfer + the renderer's existing mount cost |

Real batches are small: the Tips trace in § 8.3 shows 1–40 patches per flush,
with the taskbar clock's 5-patch batch once a second as the steady state.
The click budget uses the worker cost already shipped by Wrench `.wap` apps:
in 100 adjacent, ABBA-ordered Skia/SwiftShader pairs on a visible Chrome 155
page (10 cores, dpr 1, four batches, each starting at `uptime` < 10), Wren
Calc `=` added **0.99 ms median / 3.62 ms p95** over the same native Calc view
on main. Tips Next added **1.14 / 3.67 ms** with the same method and renderer.
Both fall within this budget; neither run had a main long task. DOM controls,
per-batch host loads and the exact-content probe are in § 15. This is a
click → update gate; the separately listed input → paint and main-task gates
still apply.

### 8.3 Prototype measurements (this machine, 2026-10-26)

Environment: Chrome 155 (agent-browser, `--no-sandbox`), DOM renderer, 10
cores, dpr 1, `crossOriginIsolated: true`, page visible, `python3
dev-server.py`; macOS 27.0; **load average 25–28 during the run** (CI shares
this host). Numbers are round trips `postMessage` → worker echo → `message`
event on main, median of 200 after 20 warm-ups. The patch objects are
`content` / `paint` / `layout` patches of the shapes in § 4.1; the snapshot is
a 2 000-child `RenderSnapshot` with all six state areas filled.

| Payload | median | p95 | max |
|---|---:|---:|---:|
| 1 patch, round trip | 0.020 ms | 0.045 ms | 0.17 ms |
| 10 patches, round trip | 0.035 ms | 0.050 ms | 2.78 ms |
| 100 patches, round trip | 0.175 ms | 0.255 ms | 1.14 ms |
| 1 000 patches, round trip | 1.53 ms | 2.75 ms | 6.00 ms |
| 2 000-widget snapshot, one way + ack | 5.14 ms | 6.09 ms | 6.53 ms |
| `structuredClone` of that snapshot, main thread | 8.4 ms | | |
| `postMessage` of 100 patches, send cost only | 27.5 µs | | |

The 2.78 ms outlier at 10 patches is scheduling under that load, not
serialization; this is why every number in this plan records the load.
Worker spawn to first message under Bun 1.4.2: 2.05 ms median, 5.22 ms p95
(20 runs); the browser figure is a follow-up measurement.

**Real batch sizes:** with `localStorage["yore.gui.patchDebug"]="1"`, booting
the desktop and opening Tips produced 366 `[gui-patch]` lines; the apply
batches were 1–40 patches (a 40-patch batch is the Tips body's first layout;
the steady state is the taskbar clock's `content:393, semantics:395,
semantics:393, content:394, semantics:394` once a second).

### 8.4 Instrument that ships

`localStorage["yore.apps.workerDebug"]="1"` → `[apps-worker]` lines on both
threads with a shared wall clock: each message's `seq`, kind, size (patch
count / bytes), the worker's `ran`, main's apply time, and each held event's
hold → ack → replay/prevented timeline. `window.yoreAppWorkers.dump()` tables
per app: messages, bytes, median/p95 hop latency, held events, stalls. It
stays in-tree.

### 8.5 Control and A/B

`manifest.worker` is the switch: `false` is the control, the same app on main.
Every migration PR reports, for the same scripted interaction on both
settings: worst main-thread gap, long tasks, input → paint p95, wall time,
with the environment (renderer, GL backend, cores, dpr, load). This mirrors
`createVM({ thread: "main" | "worker" })` and the table in
`docs/wren-workers.md`.

## 9. Risks

- **A live geometry read blocks its own worker** (§ 4.4). A main-thread stall
  can delay it for up to 5 s, but the desktop remains responsive and no
  fabricated rectangle reaches gesture code. Other unproxied reads still
  fail by name until a migrated app needs them.
- **Hold-and-replay on DOM is narrow** (§ 5.2). Apps that `preventDefault`
  field keys cannot migrate on DOM until `editingExecutor` is `shared` there.
  Mitigation: order (§ 10); the decision is explicit and separate.
- **Double tree memory.** Each widget exists twice (worker node + shadow
  node). The Tips window is ~70 nodes; Glyphs' tile grid is the largest
  plausible early case (hundreds, windowed). Measured per app in the A/B.
- **Over-consume from a stale keymap** (§ 5.3). Bounded by shipping the
  action set with the bindings.
- **Latency under load.** The idle microbenchmark does not predict Skia click
  latency. Glyphs still adds about 15 ms at p50 and 20 ms at p95 versus main
  in quiet-host 100-click pairs (§ 13), exceeding the ≤1.5 / ≤4 ms budget.
  Worker mode stays opt-in while the renderer scheduling question in § 15
  remains open.
- **Transferables and object URLs.** A `readURL` string minted on main must be
  revoked on main; the VFS owns that lifecycle already.
- **Worker import graph.** `sdk/gui/toolkit.ts` and the app's modules load in
  a worker only if nothing in their static graph touches `window`/`document`
  at module load. The no-DOM gate proves compile-time cleanliness, not
  load-time; `scripts/check-calculator-imports.mjs` (the calculator's "no
  browser realization imports" check) generalizes into a per-app gate that
  the worker runtime enforces by actually importing the entry in a worker in
  `bun test`.
- **Two-worker HMR window.** Staged shadow adoption keeps a singleton's frame
  and content visible during replacement; the next cut is an in-worker swap
  that also preserves the app's process state.

## 10. Migration order, and what stays on main

Order by downstream leverage and by which sync hooks an app uses:

1. **Protocol + harness:** `RemoteRoot`, the shadow tree, the relay, the
   keymap policy, the Tips-sized service set (files, apps, dialog,
   environment), bun-tested with native Calc in a Bun `Worker` against the
   `RecordingRenderer` (Bun workers already run in the suite:
   `sdk/platform/drawing/surface-host.test.ts`).
2. **Tips** (§ 11) — first registered app behind `manifest.worker`.
3. **Glyphs** (the reference native app: `Sidebar`, `IconGrid`, search,
   park/unpark; adds `ListView`/grid key declarations and `measure` audit).
4. **Settings panels** (`settings-screensaver`, `-packages`, `-security`,
   `-speech`, `-display`, `-sync`, `-network`, `-yorenet`): forms over public
   services; each adds the proxies for its service (`screensaver`, `packages`,
   `security`, `speech`, `appearance`, `sync`, `network`, `sharing`).
5. **Cards, Mail, Calendar, Beacon, Usage, Help, Omnia, Atlas, Viewer**: list
   and document readers with `ListView` / `DataTable` / `MarkdownView`; Viewer
   adds `PdfPages` (a renderer capability, already value-shaped).
6. **Editors last — Text, Page, Sheet, Slide, Brush, Burst, Scribe, Wrench:**
   document windows (RPC'd `DocumentCfg`), `CodeEditor` (shared editing
   session, `tabKey: "input"`), `RichTextEditor` (TS-only hooks, § 5.1),
   `DesignSurface`, Yjs collaboration (`CodeEditor.collaboration` binds a live
   Y.Doc on main). Page waits on the link/paste policy redesign.

**Stays on main, by design:**

- the shell (`shell/`: desktop, taskbar, Start menu, file manager chrome) and
  the window system, documents chrome, dialogs' realization, menus' surfaces;
- **Filer** (it is `shell/file-manager/` policy) and **Terminal**
  (`TerminalSurface` is a main-only capability);
- the **engine hosts** — DOOM, ScummVM, TIC-80, WASM-4, Flash, Retro, DOSBox,
  Wine, Executor, Machines, Linux, ClassiCube, Tux Racer: their engines already
  run in their own workers or pthreads, and their main-side code is the
  canvas transfer, pointer lock and SAB servicers (`sdk/system/kernel/futex.ts`)
  that must be on main;
- **wallpapers and savers**: `desktopVisual` already paints in a worker; the
  main-side part is the obstacle mask and the key policy, a few lines each;
- **Wrench-hosted apps** (`.wap`, droplets): already in a VM worker with a
  watchdog;
- `apps/cam` (camera is a system service) and `apps/butler` until its model
  loader's Cache API use is proxied — both are candidates later, not blockers.

### Registered native-app disposition (updated 2026-12-10 for #2703)

The list below makes the decision for **every app named in the migration order**
explicit. “Main for now” means the app remains registered without
`manifest.worker`; enabling that flag today would run it against a service or
window capability the worker process does not proxy. These are concrete
migration prerequisites, not exceptions silently accepted by the worker.
Tips, Glyphs (promoted off `workerOptIn` after `TileGrid` virtualization in
#2201, `workerFrameMailbox` in #2091, and worker `UiEnvironment`/`assets.read`),
all eight Stage 3 Settings panels (`settings-security`,
`settings-screensaver`, `settings-packages`, `settings-sync`, `settings-speech`,
`settings-display`, `settings-network`, `settings-yorenet`), the four
Stage 4a desktop apps (`usage`, `cards`, `help`, `viewer`), the four
Stage 4b desktop apps (`omnia`, `beacon`, `mail`, `calendar`, plus
`settings-sync` Folder Sync v2 worker verification), the two Stage 6a
document editors (`text`, `sheet`), the four Stage 6b-1 graphics &
scripting editors (`brush`, `burst`, `scribe`, `wrench`), the two Stage 6b-2
rich-text editors (`page`, `slide`), and Stage 5 (`atlas`) all
run in their workers by default. Native Calc is only the protocol test harness:
the registered Calc is a `.wap` and runs in Wrench's VM worker (§ 11).

| App | Decision and reason |
| --- | --- |
| Glyphs | **Worker by default** (#2703) — promoted off `workerOptIn`; keeps `workerFrameMailbox: true` and loads its icon corpus over the worker `UiEnvironment.services.assets.read` RPC. |
| Settings: Screensaver | **Worker by default** (#2703, Stage 3a) — uses mirrored `APPS`/`eligibleSaverIds`, `PageHost`, floating overlay `Select` + `keyboard-grab`, and the `screensaver.*` worker transport. |
| Settings: Packages | **Worker by default** (#2703, Stage 3a) — uses `packages.*` desktop service RPCs, `storage.persisted`/`storage.persist`, and parented `dialog.confirm`. |
| Settings: Security | **Worker by default** (#2703, Stage 3a) — uses mirrored `APPS`, `permissions.*` worker transport, `ShadowTree` `PaintState.titledFrame` widget-ID translation, and floating overlay `Select`. |
| Settings: Speech | **Worker by default** (#2703, Stage 3a) — uses proxied `SpeechAudio` + `speech-event`, `notify.*`, storage prefs, and floating overlay `Select`. |
| Settings: Sync | **Worker by default** (#2703, Stage 3a; Folder Sync v2 verified in Stage 4b) — uses `sync.*` desktop service RPCs (`shares`, `devices`, `setShareOfflineRelay`, `joinFromDevice`, read-only `invite`), bridged `yore.folder-sync.status` `pathStates`, parented `dialog.prompt` / `dialog.openFolder`, `clipboard.writeText`, and string `openUrl`. |
| Settings: Display | **Worker by default** (#2703, Stage 3b) — uses the bridged system bus (`desktopPicture` property + `TOPIC_FX_CHANGED`), `WindowEffects.hostsEnabled` mirror, `typography.*` RPCs, live storage sync (`snapEnabled`), `hostServices.files` for `Image.file`, and floating `Popover` + nested `Select` overlays. |
| Settings: Network | **Worker by default** (#2703, Stage 3b) — uses the bridged system bus (`TOPIC_VNET_STATE`), desktop `vnet.*` state bridge & RPCs, `appletalk`/`smb` write-stop confirmation RPCs, and `ShadowTree` `write-clipboard` command forwarding. |
| Settings: YoreNet | **Worker by default** (#2703, Stage 3b) — uses the bridged system bus (`networkState`, `peerStats`, `sharingEnabledProp`, `shellServingEnabledProp`, `appleTalkStatus`, `smbStatus`, `remoteDesktop*`, `TOPIC_KV_CHANGED`), desktop `yorenet`/`nostr`/`neighbors`/`sharing`/`shellServer`/`remoteDesktop`/`webStorage`/`webLog` proxies, `desktopEnvironment()` bound to the worker's `UiEnvironment` for floating `Menu` overlays, and `set-text-selection` / `write-clipboard` commands. |
| Cards | **Worker by default** (#2703, Stage 4a) — uses the desktop `contacts.*` RPC transport (`shell/boot-services-full.ts`), bridged `yore.presence.buddies` `BusProperty` presence transport, and `sdk/system/clipboard.ts` (`copyText`). |
| Mail | **Worker by default** (#2703, Stage 4b) — uses the desktop `mail.*` & `identity.*` transports, bridged `tray.*` (`keepsRunning` + `apps.toggleAppVisibility`), `dialog.custom` (`prepareCustom` → embedded `ShadowTree` body + `initialFocus`), `lifecycle-event` (`onPageHide` draft flush), `before-close` → `onWindowClose` signal delivery, `sdk/system/clipboard.ts` (`copyText`), and cross-process Mail preview embedding (`mailPreviews.*`). |
| Calendar | **Worker by default** (#2703, Stage 4b) — uses cross-process Mail preview embedding (`mailPreviews.register` + `mail-preview-mount`/`unmount` mounting Calendar's worker `ShadowTree` inside Mail's preview slot), bridged `yore.folder-sync.status` (`subscribeSyncStatus`), `mail.*`, `identity.*`, `tray.*`, `dialog.custom` / `dialog.color`, `notify` action callbacks (`notify-action`), `neighbors.{mountVolume,unmountVolume}`, `ServiceStorageHost`, `rooms.*`, and `yore.awareness` / `yore.activity` bridged `BusProperty` state. |
| Beacon | **Worker by default** (#2703, Stage 4b) — uses `ServiceStorageHost` (`serviceStorage.{get,entries,commit}` buffered transactions), `tray.*`, `identity.*`, per-worker `rooms.*` (`join`/`openChannel`/`send`/`leave` + `room-event`/`room-message` with automatic `leave()` on worker exit), `yorenet.noteActivity`, `sdk/system/clipboard.ts` (`copyText`), and `WebView` navigation/load/message proxying in `RemoteRoot`/`ShadowTree`. |
| Usage | **Worker by default** (#2703, Stage 4a) — scans through `sdk/system/files.ts` backed by the worker process VFS, paints its sunburst chart through the proxied `painterWorker.*` bridge (`remote-canvas-targets.ts` + `painter-event`), and forwards `capture-pointer` / `release-pointer`. |
| Help | **Worker by default** (#2703, Stage 4a) — uses mirrored `APPS` `verbs`/`events`/`installedPath`/`scriptClass`, live `preferences` (`colorScheme`/`reducedMotion`) sync, `hostServices.files`, and worker-side `CodeEditor` read/write command handling in `RemoteRoot`/`ShadowTree`. |
| Omnia | **Worker by default** (#2703, Stage 4b) — uses `packages.ensureDisc` with `CancelError` preservation across the worker RPC boundary (`__yorePackageCancel`) and the worker process VFS for corpus disc reads and `omnia:` URL routing. |
| Atlas | **Worker by default** (#2703, Stage 5) — uses `createModuleWorker` for its 6 nested dedicated workers (`route-worker`, `street-worker`, `places-worker`, `businesses-worker`, `history-worker`, `topo-worker`) under `sw.js`, `painterWorker.*` for `map-worker` & `ribbon-worker`, `WindowDocument`/`DocumentKind` support in `mountWorkerWindow` (`WindowHistory`, `WindowRevert`, `document.share`, `window-disposed`), bridged `wrenService` RPC with `AbortSignal` & `YoreError.code`, `vfs.isEjectable` sync bool, cross-process `atlas-directions` Mail preview (`mailPreviews.*`), `packages.ensureDisc`, `PrintHost`, `SpeechAudio`, `YoreLink` worker identity pubkey, `Escape`-only active keyboard grabs, cached `MapCanvas` origin reads, and `ShadowTree` move-before-retire ordering for `DockLayout` canvas preservation. |
| Viewer | **Worker by default** (#2703, Stage 4a) — uses proxied `PdfEngine` (`pdf.*` + `pdf-password` prompt), proxied `MeshHost` (`mesh.*` + `mesh-event` for 3D `.obj` `MeshView`), `vfs.watch`/`unwatch` (`vfs-watch-event` for `followById`), read-only `DocumentCfg` + `documents.*` (`choose`/`launch`/`document-open`), `bindWindowMounts`, and `windows.*` single/group lifecycle RPCs. |
| Text | **Worker by default** (#2703, Stage 6a) — uses writable `DocumentCfg` + bidirectional `document-callback` (`beforeClose`, `exporter`, `draftBody`), mirrored `WindowHistory` / `WindowRevert` and document dirty/save-failure/participant state, `CodeEditor` history mirroring (`code-editor-history`), `CodeEditor.collaboration` Yjs CRDT + awareness worker↔main mirror, YoreLink over `rooms.*` + `identity.signSystem`, `clipboard.copyText` portable-link wrapping, main-thread `pdfExport.text`, synchronous SAB `isWritablePath` + `{ window }` VFS ref rehydration, `MirroredMenu.trailingIcon`, and awaited `scripting.ts` verbs. |
| Page | **Worker by default** (#2703, Stage 6b-2) — uses the full `RichTextEditor` worker command bridge (46 actions across async tasks, growable SAB sync reads, and writes), declared synchronous browser-event verdict policies (`sdk/gui/internal/rich-text-policy.ts`), worker `edit.*` / `focus-owner` mirroring, `PrintHost`, and `urls.dispatchUrl`. |
| Sheet | **Worker by default** (#2703, Stage 6a) — uses writable `DocumentCfg` (`draftBody`, CSV/PDF `exporter`), main-thread `pdfExport.sheet` (`PdfExportHost.sheet`), mirrored `WindowHistory` (with timeline/undo/redo) / `WindowRevert`, document dirty/save-failure state, synchronous SAB `isWritablePath` + `{ window }` VFS ref rehydration, YoreLink over `rooms.*` + `identity.signSystem`, and `openUrl` `URL` rehydration. |
| Slide | **Worker by default** (#2703, Stage 6b-2) — uses the `RichTextEditor` worker bridge & declared policies (`SlideObjectView`), `Artboard` `#stageOrigin` hover caching, `workerWren: true`, `CanvasDrawing` SAB pixel bridge (`SlidePaintLayer`), `PrintHost`, `audio.beep`, `canvas.measureImage`, `Window.sizeToContent()`, and `keyboard-grab` (`slide-present`). |
| Brush | **Worker by default** (#2703, Stage 6b-1) — uses the `CanvasDrawing` SAB synchronous pixel command bridge (`decodeImage`/`readPixels`/`writePixels`/`encodePng` with growable SAB overflow retry and async `when-ready`), `PdfExportHost.imageSources`, `Window.sizeToContent()` live `read-frame`, `lifecycle.onSuspend`, writable `DocumentCfg`, and mirrored `WindowHistory`/`WindowRevert`. |
| Burst | **Worker by default** (#2703, Stage 6b-1) — uses `VectorCanvas` sync `measure` + async `rasterize` (`vector-canvas-png`), `canvasImage.measureImage`, `PrintHost` (`print` command), `WindowHost` / `DockFloatHost` (`windows.{setOwner,bringToFront}`), `CodeEditor` + `EditorChromeWidgets` + conditional `keyboard-grab`, writable `DocumentCfg`, and mirrored `WindowHistory`/`WindowRevert`. |
| Scribe | **Worker by default** (#2703, Stage 6b-1) — uses `workerWren: true` (`sdk/wren/bootstrap-worker-bindings.ts` binding `fullGeneratedBindings` and `wrenWorkers` with `useBlobModuleWorkerShim` for nested VM workers under the service worker), `bindWasmHost`, `CodeEditor` live sync reads + `RemoteRoot.editing()` session tokenization + conditional `keyboard-grab` + `EditorLanguageService` worker factory, `audio.{beep,tone}`, `droplets.saveAsDroplet`, `documentHistory` (`nameVersion`/`restoreVersion`/`setHistoryHost`), and `WindowHost` / `DockFloatHost`. |
| Wrench | **Worker by default** (#2703, Stage 6b-1) — uses `workerWren: true`, `DocumentCfg` `templates`/`sources`/`help` + awaited `document-open`, `PaletteSearch` chrome mirroring (`palette-search-needed`/`pick`), `WindowHost` (`mountExistingWindow`, `sheetRef`, live `Form` windows, `ShadowTree.#mirrorFrame` `watchFrameState` fix), `DockFloatHost`, `urls.dispatchUrl`, `files.{openEntry,openEntryWith}`, `PrintHost`, `CodeEditor` + `EditorChromeWidgets` + conditional `keyboard-grab`, and awaited `apps/wrench/scripting.ts` verbs. Its hosted `.wap` apps run in their own VM worker. (Note: running a `target.kind === "terminal"` project inside Wrench still reaches `loadAppModule("terminal")` until Terminal exposes a cross-process client API.) |

The apps explicitly excluded above also have individual reasons:

| App | Main-side reason |
| --- | --- |
| Filer | It is shell file-manager policy, including native window and icon chrome. |
| Terminal | Its `TerminalSurface` is a main-only renderer capability. |
| DOOM | Its guest engine is already isolated; main owns canvas transfer, input and audio service. |
| ScummVM | Its guest engine is already isolated; main owns canvas transfer and input. |
| TIC-80 | Its guest engine is already isolated; main owns its canvas and input bridge. |
| WASM-4 | Its guest engine is already isolated; main owns its canvas and input bridge. |
| Flash | Its guest engine is already isolated; main owns its canvas and input bridge. |
| Retro | Its guest engine is already isolated; main owns its canvas and input bridge. |
| DOSBox | Its guest engine is already isolated; main owns canvas transfer and input. |
| Wine | Its guest engine is already isolated; main owns canvas transfer and host calls. |
| Executor | Its guest engine is already isolated; main owns canvas transfer and input. |
| Machines | Its emulators are already isolated; main owns canvas transfer and SAB servicing. |
| Linux | Its guest engine is already isolated; main owns canvas transfer and input. |
| ClassiCube | Its game engine is already isolated; main owns canvas transfer and pointer lock. |
| Tux Racer | Its game engine is already isolated; main owns canvas transfer and pointer lock. |
| Cam | The camera is a main-owned system service without a worker capability. |
| Butler | Package installation, tray, speech, awareness and its secondary window need main-only services or multi-window handoff. |

Wallpaper and saver manifests use `desktopVisual`'s existing painting worker;
their main pieces are the obstacle mask and key policy. Wrench-hosted `.wap`
apps already have VM-worker isolation. Neither group needs a second app worker.

## 11. The first migration: Tips, with native Calc as the harness

**Why Tips and not Calc or Clock.** Clock is a `.wap` and has no TypeScript.
Calc's registered app is the `.wap` too; re-registering the native tree as
`calc` would displace it and fail `shell/wrap-app-manifest.test.ts:9`. Tips is
a 312-line singleton `toolkitApp` (`apps/tips/index.ts`) with a `Button`, a
`Checkbox`, `Text`, one VFS write (the Startup alias), `quitApp` and
`isMobile` — the smallest registered app that exercises the window RPC, the
files proxy, the apps proxy and an `init` value, and it opens at every first
boot, so a regression is seen at once. Native Calc stays the toolkit
reference and becomes the **protocol harness**: its view already mounts with
no DOM, its engine is pure, and its 20 keys exercise `cx.bindKeys` (the
declared-keymap path) and `bindSelected` patches.

**Exact steps (one follow-up PR after this doc merges):**

1. `sdk/gui/internal/remote-root.ts`: `RemoteRoot` over a `MessagePort`;
   `sdk/gui/internal/shadow-tree.ts`: build/update shadow `WidgetNode`s from
   snapshots and patches, the one root relay per event type (§ 2.2), the
   accepted-control stream (§ 4.5) and the lifetime fences (§ 3). Bun tests:
   mount native Calc's view in a Bun `Worker` over a `MessageChannel`, drive
   the shadow tree on the test's side with the `RecordingRenderer`, assert the
   recorded batches equal the batches the same view produces when mounted
   directly (byte-equal `RenderPatch` streams, ids mapped); press every key
   through a relayed `press` event and assert the display text patch arrives;
   a press on a row inside a column with handlers on both reaches each
   handler exactly once, capture before bubble, and a capture handler that
   stops propagation stops it; a `Checkbox` with no `onChange` toggled by
   main's controller reads `isChecked() === true` in the worker and a later
   `children` snapshot does not revert it; an event posted before a `dispose`
   but read after it is rejected by the worker; `windows()` / `frontmost()`
   read correctly inside the `onShow` that follows a mount; measure the hop.
2. `sdk/system/apps/internal/worker/app-worker.ts` + `app-worker-client.ts`:
   `init`, `create`, the lifecycle RPCs, the seams for `files`, `apps`,
   `dialog`, `windows`, `environment`, `storage`; `manifest.worker` read by
   `loadApp`; `ProcessRecord.worker`; terminate on `discardRecord`.
3. `shell/boot`: bind the module-worker factory the app client uses (already
   bound for the VM worker).
4. `apps/tips/manifest.ts`: `worker: true`. No change to `index.ts` or
   `view.ts` is expected; any change needed is a finding about the protocol,
   not about Tips.
5. The `[apps-worker]` instrument (§ 8.4).
6. Verify in agent-browser with `?user=X&saver=0&welcome=0`, both renderers:
   open Tips from Start, Next/Previous, toggle the checkbox (the alias appears
   and disappears in `/Home/Library/Startup`), close, reopen, `quitApp`,
   `killApp` (zero page errors, `onQuit` once), HMR edit of `view.ts` (same
   frame). Then the A/B of § 8.5 with `worker: false`, and a deliberate
   `while (true) {}` in a Tips handler: the desktop keeps moving (the
   `?welcome=0` desktop's clock ticks, a window drags), the Tips window keeps
   its last picture; with #1970 merged, it reads Not Responding and Quit App
   ends it. Two watchdog controls: a handler that `await`s a read slower
   than the budget is **not** flagged, and a `setTimeout` that starts a
   `while (true) {}` after its event was acknowledged **is**.
7. PR body: the measurement table with the environment, before/after on the
   same interaction, screenshots of the window in both modes.

## 12. Verification for this document's successors

- `bun test` for `RemoteRoot`, the shadow tree and the Calc harness
  (headless, `RecordingRenderer`); `shell/classic-workers.test.ts` stays green
  (the app worker is a module worker).
- The static gates (`lint`, `format:check`, `typecheck`), including the no-DOM
  gate on `sdk/gui/internal/remote-root.ts` and the new worker entry.
- agent-browser on both renderers, per § 11 step 6, with the frame-clock watch
  on and its dump in the PR.
- Every number with its environment and its control, per
  `.claude/rules/freeze-diagnosis.md`.

## 13. What the first implementation changed (the Tips PR)

The protocol and the migration landed as designed, with these findings:

- **`manifest.worker` is the entry's URL, not `true`.** The worker imports
  the app by URL, and a `module: () => import("./index.ts")` thunk's URL is
  not recoverable at runtime without parsing the function's text. So the
  manifest says `worker: new URL("./index.ts", import.meta.url).href`
  (`apps/tips/manifest.ts`); `module` stays the main-thread entry the
  dev-loop and the control (§ 8.5) use. The control switch is
  `localStorage["yore.apps.workerApps"]="0"`.
- **The content root's generation rides each `children` patch** (§ 3). The
  semantic Window is the frame's child, so it is in no snapshot, yet every
  route starts at it; a `children` patch now carries its parent's own
  generation with its subtree's.
- **A `children` snapshot never rewrites a node main already holds.** Every
  state change has its own patch, so for a kept node the snapshot is only
  its place in the list; this is what keeps main's accepted control state
  (§ 4.5) from being put back by a reorder, with the revision stamp
  refusing the one patch that could still be stale.
- **Accepted control state is observed, not hooked.** The check controller
  merges accepted values into the node directly (`#applyCheckValues`), not
  through `updateControlFromRenderer`, so main diffs every control's state
  against what the worker last heard when it relays a `change` or `input`
  and posts the difference first. The `change` relay is registered on every
  shadow window whether or not the worker declared it, which is what makes
  the stream unconditional.
- **The liveness probe runs for the worker's whole life**, not only while
  the app has a window: the registry ends the worker with the record, so a
  window-less app costs one ping per half budget until its sweep.
- **A lifecycle RPC's value stays in the worker when it cannot cross.**
  `toolkitApp.show()` resolves to the built view (closures included); the
  reply then carries no result. The registry never read it.
- **Reads (§ 4.4) are unanswered rather than mirrored** in this cut:
  `measure` / `measure-layout` / `scroll-metrics` / `read-text-selection`
  return `none` and trace under the debug flag; `read-frame` answers from
  the frame mirror. No first target measures.
- **HMR began as the relaunch fallback**: a worker app's edit quit it and
  launched a fresh worker into a new frame at the old one's place. It was
  verified under `bun run dev` after the Vite plugin's `APP_TABLE` regex was
  fixed to match the frozen table. The two-worker handoff in § 7.6 now keeps
  a singleton frame and its old view visible while the new worker prepares.
- **Not Responding is the typed frame state** #1986 added (`notResponding`
  on `WindowFrameProjectionState`), set on every window of the app by the
  worker watchdog and rendered by the frame ("(Not Responding)" in the
  title), with the window system's own `ResponsivenessPrompt` (Wait / Quit
  App, non-modal, over the frontmost window). The two detectors do not
  overlap in trigger — #1986's watches a window's main-thread budget, which
  a spinning worker never touches — and where #1986 has already flagged the
  window, this watchdog only sets the state, so one prompt shows. Quit App
  is `killApp`: a hung program cannot answer onQuit.
- **A retired worker is fenced** (§ 7.3). `maybeQuit` and the HMR fallback
  sweep the record at once while the old worker's `onQuit` still runs; a
  service call from it that acts by app id (`apps.*`, storage, content,
  URLs) is refused once its generation is gone, so a late `killApp(appId)`
  cannot end the replacement. Its files and windows were fenced by the
  process context already. A load settles only after the worker's `created`
  handshake, so published intent methods exist when `loadAppModule` returns.
- **Not Responding prompts on every budget the stall outlasts**, so Wait keeps
  its Quit App; the stalled state itself flips once and clears on the pong.
- **A kept node reconciles its snapshot** when a `children` patch names it:
  a widget edited while detached has no root to patch through, so its
  snapshot is the only word on that state. The accepted-control revision
  rule still refuses a stale control area.
- **Widget references inside state cross as main's ids** (`accessTarget`,
  `controls`, `activeDescendant`, `describedBy`, `visibility.root`), and an
  `outside-press`'s `targetWidgets` cross back as the worker's; every node a
  batch's snapshots name is allocated before any state is applied.
- **The worker's app runtime keeps its synchronous reads synchronous**
  (`appWindows`, `isAppWindowVisible`, `isAppActive` — the app's own,
  mirrored) and throws by name for every member it does not proxy; `APPS`
  refuses access. `catalog.list()`, `lifecycle.onSuspend`,
  `storage.onLocalChange` and the system bus (`markBusUnavailable`) refuse
  instead of appearing to work.
- **The Skia cost was attributed, and half of it fixed (#2013).** The first
  Tips measurement on `?renderer=skia` showed the worker adding ~1.7 ms
  median and ~4–6 ms p95 to click → update. A per-click trace and a CPU
  profile split it: the worker itself is idle 97% of the time and its
  protocol costs ~1.5 ms per 40 clicks; the reply waited on main, which was
  (a) drawing a frame that took 3.3 ms, of which 1.9 ms was three
  non-window roots — the desktop's icon layer, the taskbar, a surface —
  painted through the JS painter on every frame because only windows had a
  raster cache, and (b) laying the window out synchronously inside every
  `apply` (`#reconcileInput`), 0.3 ms of a 0.5 ms apply for a text change.
  (a) is fixed as shared renderer policy: a non-window root is replayed from
  a recorded SkPicture (no bounds, so a root that paints outside its layout
  is fine) until an input it depends on changes; the frame fell from 3.3 ms
  to 2.6. (b) was tried — skip the reconcile for a batch that cannot change
  admission — and reverted: four Skia tests encode that layout is current
  after `apply` (paragraph and visibility tests read it without flushing),
  so that contract stays; the lever is a cheaper incremental layout for a
  text change, not a skipped one. After the display list alone, load 8–13:
  worker click → update 3.5–4.0 ms median / 6.4–9.3 p95 against main's
  1.8–1.9 / 3.2–3.4; hop 0.8–1.9 median. With both changes in, the medians
  had matched (2.0 against 2.1). Skia is therefore still outside § 8.2 by
  ~2 ms at the median, frame-bound: the press schedules a frame and the
  reply, 0.3 ms behind, waits it out when the frame runs first.
- **One task's relayed events travel as one message (Glyphs, #2013).** The
  second app has 2,477 tiles, each with a visibility observer. Relaying
  every event as its own message made opening the window ~5,000 messages
  (2,484 `event`, each answered by a one-patch batch and an ack) and a hop
  of 939 ms median. The `event` message is now `events`: main collects the
  events it dispatches in one task and posts them together; the worker
  delivers each along its tree in order and flushes once. The batch
  boundary is a message port's task, not a microtask: the browser runs a
  microtask checkpoint after every callback, so a microtask flush ran
  between one observer's callback and the next and batched nothing. After:
  18 messages to open, 4 of them `events`. The instrument counts messages
  by kind each way (`kindsIn` / `kindsOut` in `yoreAppWorkers.dump()`),
  which is what made the storm's shape legible.
- **A synchronous first measure is accurate.** The first rect mirror returned
  zero while an asynchronous read went to main. That broke the SplitView
  sidebar's first drag and keyboard resize: a 159 px pane plus 10 px snapped
  to its 120 px minimum. Geometry now crosses as a synchronous, bounded
  worker-only read (§ 4.4), with a live position on every call and no extra
  resize subscription. The harness covers 159 + 10 = 169 px and the browser
  reproduced it on Glyphs' real divider. Glyphs' grid still keeps its own
  width from resize samples for cheap keyboard navigation.
- **Batched events preserve total order.** Before any `control`, `window-key`,
  `frame-state`, `frame-event`, `result` or patch ack posts, the shadow flushes
  events it has queued. The focused widget's `key` therefore reaches the
  worker before its window's `onKey`, even when a MessagePort callback would
  otherwise run later. The task-wide observer batching remains.
- **Glyphs is opt-in while its Skia interaction budget is open.** The generic
  `workerOptIn` manifest policy requires
  `localStorage["yore.apps.workerOptIn.glyphs"]="1"` to run Glyphs in its
  worker; ordinary launches stay on main. The global `workerApps=0` control
  still forces main for every app. Tips runs in its worker by default under
  the Wren-precedent budget in § 8.2.
- **Glyphs measured before the incremental Skia layout change (#2021).** Forty tile clicks and
  twenty page scrolls, worker against main, load 10–18. DOM: click → change
  12.1 / 27.8 ms (p50 / p95) against 11.0 / 13.7; scroll → every in-view
  tile hydrated 519 / 930 against 622 / 970; hop 1.5 ms median. The p95
  is a reply landing behind a 156-tile hydration apply (up to 133 ms on
  main, the same work main does in the control's observer callbacks). Skia:
  click → change 216 / 236 against 100 / 116; hop 49 ms median with 41 ms
  of it queue wait. A Glyphs click on Skia pays the 2,477-node relayout
  inside the apply (≈ 98 ms) on either thread; in the worker the press has
  also scheduled a 40 ms frame the reply waits out, and the apply then
  relays out again. Both are the levers named above (press frame, synchronous
  full relayout), not the protocol, and both grow with the scene. These
  numbers describe the pre-#2021 renderer; they are not the current Skia
  baseline.
- **Recheck on `46db54618` (#2021), after rebasing.** Chrome 155, 10 cores,
  dpr 1, software GL, host load 16–34; 20 clicks and five page scrolls in
  each mode. DOM click → change (p50 / p95): main 12.3 / 18.2 ms, worker
  23.6 / 31.1 ms; scroll → hydrated: main 475 / 687 ms, worker 710 / 1387 ms.
  Skia click → change: main 79.3 / 88.1 ms, worker 118.1 / 253.9 ms; scroll:
  main 329 / 551 ms, worker 737 / 876 ms. Worker hop p50 was 2.6 ms on DOM
  (2.1 ms queue wait) and 43.7 ms on Skia (37.1 ms queue wait). The longest
  observed main tasks were 95 / 161 ms for DOM main / worker and 209 / 77 ms
  for Skia main / worker. Worst 16 ms timer-heartbeat gaps were 530 / 700 ms
  on DOM and 784 / 618 ms on Skia; the gaps above the longest tasks show host
  scheduling noise, so this one pair cannot establish a stable DOM median
  penalty. The Skia worker is still far outside § 8.2. #2021 changed the
  layout path, so the earlier full-relayout attribution cannot simply be
  carried forward; the current instrument still records 37.1 ms median
  queue wait and a 55 ms worst shadow apply.
- **Correct the click probe before using it as a budget gate (2026-10-27).**
  The prior Tips and Glyphs scripts repeatedly awaited `setTimeout(0)` until
  main's tree changed. Chrome clamps nested timers to several milliseconds:
  a main-thread update is seen synchronously before the first wait, while a
  worker update usually pays the polling floor even if its patch arrives in
  under a millisecond. In the same Skia Tips run, the old poll reported worker
  click → change at 7.08 ms p50 against main at 1.19 ms; a property-setter
  probe on the tip's `content.text` recorded the actual mutation at 1.70 ms
  against 1.09 ms. `scripts/measure-app-worker-tips.js` is that reproducible
  probe; it changes only the observation, restores the property afterward,
  and reports the direct protocol hop as well as click → update. A speculative
  microtask/presentation-hold patch was A/B tested and discarded when the
  exact probe exposed the measurement bias.

  The 40-click control/worker pairs below used the **unmodified** runtime,
  Chrome 155, Skia on SwiftShader or DOM, 10 cores, dpr 1, visible page,
  `dev-server.py`, host load about 12–19. The three Skia pairs bracket the
  observed variation rather than selecting the favorable one. Every run had
  zero long tasks; the large frame gaps without long tasks reflect host/page
  scheduling, so the paint p95 is reported but cannot establish an idle
  machine frame budget.

  | Renderer/run | Tips on | click → update p50 / p95 | click → paint p95 | wall (40 clicks) | worst frame gap | reply hop p50 / p95 |
  | --- | --- | ---: | ---: | ---: | ---: | ---: |
  | Skia A | main | 1.05 / 2.05 ms | 17.9 ms | 2709 ms | 20 ms | — |
  | Skia A | worker | 1.74 / 5.63 ms | 148.4 ms | 4086 ms | 211 ms | 0.56 / 3.36 ms |
  | Skia B | main | 1.09 / 2.46 ms | 94.8 ms | 3277 ms | 119 ms | — |
  | Skia B | worker | 1.70 / 3.71 ms | 81.0 ms | 3261 ms | 156 ms | 0.56 / 2.67 ms |
  | Skia C, after review fixes | main | 1.25 / 2.82 ms | 183.3 ms | 4115 ms | 261 ms | — |
  | Skia C, after review fixes | worker | 1.86 / 5.70 ms | 111.9 ms | 3863 ms | 275 ms | 0.59 / 2.83 ms |
  | DOM | main | 1.27 / 2.03 ms | 9.0 ms | 2693 ms | 30 ms | — |
  | DOM | worker | 1.81 / 2.53 ms | 8.2 ms | 2671 ms | 52 ms | 0.10 / 0.30 ms |

  The Skia added median is **0.61–0.69 ms**, inside the then-current 1 ms ceiling.
  Added p95 is **1.25–3.58 ms**: two pairs are inside the 3 ms ceiling and
  one exceeds it by 0.58 ms at host load ~18. The direct reply hop similarly
  ranges from 2.67 to 3.36 ms p95. Pair C ran at load about 19, with zero
  long tasks, and its added p95 was 2.88 ms. Thus the old ~2 ms *median* penalty was a
  timer-polling artifact. A subsequent quiet-host pair with `uptime` load
  **6.12** (worker) and **7.32** (main) measured Skia Tips at **2.09 / 4.86 ms**
  worker and **1.09 / 1.91 ms** main (p50 / p95, 40 clicks each): added
  **1.00 / 2.95 ms**, at the then-current limits of ≤1 / ≤3 ms. Wall time was
  2899.8 / 2782.9 ms, worst frame gap 37.6 / 104.8 ms, with zero long tasks
  in both runs. Chrome 155, SwiftShader, 10 cores, dpr 1, visible page,
  cross-origin isolated. This establishes one passing quiet-host pair, close
  enough to the thresholds that future changes should rerun it. Glyphs' older click numbers used the same
  polling loop and are upper bounds, not exact click latencies; its large
  scene's `apply` cost remains a separate renderer question.
- **Attribute the remaining Glyphs Skia wait (2026-10-27).** The exact
  `scripts/diagnose-app-worker-skia-hop.js` probe records the selected-state
  setter, Skia `drawSurface`, and `ShadowTree.apply` without changing their
  scheduling. Adjacent worker/main/worker runs on Chrome 155, SwiftShader,
  10 cores, dpr 1, visible page, host load about 16–19, gave these 20-click
  medians:

  | Run | Click → update | Input dispatch | Pre-update draw | Selected apply | Worker patch queue wait | Wall for 20 | Long tasks / longest | Worst 16 ms gap |
  | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
  | Worker A | 141.93 ms | 63.34 ms | 59.52 ms | 6.38 ms | 35.71 ms | — | — | — |
  | Main control | 39.99 ms | 48.84 ms | 0 ms | — | — | — | — | — |
  | Worker B | 143.32 ms | 65.01 ms | 60.62 ms | 6.66 ms | 35.84 ms | 4149 ms | 20 / 78 ms | 121 ms |
  | Main control B | 62.01 ms | 76.45 ms | 0 ms | — | — | 4778 ms | 22 / 316 ms | 721 ms |
  | Main control C | 60.13 ms | 74.50 ms | 0 ms | — | — | 3462 ms | 20 / 79 ms | 118 ms |
  | Worker C | 115.36 ms | 65.23 ms | 31.69 ms | 6.39 ms | 0.40 ms | 5016 ms | 24 / 274 ms | 602 ms |

  The added click → update median was 55–102 ms in the adjacent controls;
  worker C's p95 was 401.88 ms against main C's 61.75 ms. The 721 ms and
  602 ms gaps show that host/page stalls vary during an A/B. In worker B,
  the selected patch began 79.24 ms after dispatch;
  its own apply took 6.66 ms, and the worker event delivery hop was 1.30 ms
  median. The observed draw-before-apply order on the same clicks attributes
  the 35.84 ms queue wait to the first, press-invalidated Skia presentation
  of the 2,477-tile window; the reply arrived while main was drawing. In
  worker C the queue wait fell to 0.40 ms median, but the first paint still
  preceded the selected patch and click latency remained 55 ms above main:
  whether the reply is posted during or just after that paint changes where
  the wait is counted. Main mode changes selection during dispatch, before
  any such frame.

  A diagnostic A/B in the same live worker page temporarily returned
  `false` from `drawSurface` while a Glyphs selection answer was pending;
  the desktop host then scheduled the next frame. It restored the method
  after each run and changed no production path. With 20 clicks per run,
  Chrome 155, SwiftShader, 10 cores and dpr 1:

  | Sequence | Click → update p50 / p95 | Wall | Long tasks / longest | Worst 16 ms gap | Dispatch → selected apply p50 |
  | --- | ---: | ---: | ---: | ---: | ---: |
  | Hold first frame | 72.44 / 77.78 ms | 2794 ms | 20 / 72 ms | 110 ms | 6.32 ms |
  | Normal | 107.22 / 146.51 ms | 3394 ms | 20 / 70 ms | 119 ms | 42.56 ms |
  | Hold first frame | 71.93 / 78.19 ms | 2787 ms | 20 / 70 ms | 107 ms | 6.34 ms |

  This isolates at least 35 ms of median delay to the premature presentation.
  Skipping the entire desktop frame until an answer is an experiment, not a
  safe fix: a busy worker could postpone unrelated windows. The next renderer
  change needs a bounded, per-window way to reuse its last picture while the
  reply is due, or a cheaper first paint. The artificial hold still left
  roughly 72 ms absolute click latency. The same-page ABA comparison is
  107.22 → 72.44 → 71.93 ms; no main control was run inside that sequence,
  so it does not establish an added-over-main figure. The remaining
  dispatch/worker/apply path must be measured after the first change. The
  exact main/worker Glyphs gate also remains.
  Glyphs therefore stays opt-in; this is not a passing Skia budget.
- **Bound the first presentation and trace the remaining hop (2026-10-27).**
  A worker-owned press or non-control key holds only its window's last
  complete Skia picture until the worker acknowledges the input round, or
  for 12 ms if the worker is slow or hung. The renderer checks the absolute
  lease expiry at paint time, even if the timer callback runs late. Other
  windows keep painting; timeout and disposal release the lease and schedule
  a fresh frame. Main-owned text entry, controls, buttons, hover, wheel and
  scrolling paint without the hold. Interactive events post at the next
  microtask while visibility observations retain task batching. The exact
  Glyphs probe now sees only **1.25 ms p50** of pre-update desktop drawing,
  against **59.52 ms** in the earlier worker run. The window still looks
  complete while its patch is in flight.

  With `yore.apps.workerTraceDebug=1`, an in-page trace matched each tile's
  selected setter to its own input round and marked input, relay, post,
  worker handler, patch flush, main receipt, apply and next presentation.
  Twenty Skia clicks at `uptime` load **7.26**, Chrome 155, SwiftShader,
  10 cores, dpr 1, visible and cross-origin isolated, gave these p50 stages:

  | Input → relay | Relay → post | Post → worker | Worker → flush | Flush → receive | Receive → apply | Apply → selected | Apply end → present |
  | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
  | 54.64 ms | 8.96 ms | 0.17 ms | 1.07 ms | 7.24 ms | 0.00 ms | 0.04 ms | 35.05 ms |

  Click → selected was **72.64 ms p50 / 97.05 ms maximum** over 20 clicks,
  wall 4187 ms,
  worst heartbeat gap 131 ms, 21 long tasks (longest 104 ms). Posting
  interactive events synchronously removed the 8.96 ms wait but moved the
  reply behind more main work: queue wait p50 rose from 7.24 to 17.56 ms,
  click p50/maximum became 75.32/273.55 ms at load 6.68, with a 307 ms gap
  and a 270 ms longest task. That scheduling experiment was reverted.

  The earlier 20-click "p95" was actually the sample maximum under the
  probe's former quantile calculation; its **+251.56 ms** difference must
  not be interpreted as a p95 comparison. The probe now uses nearest-rank
  quantiles and records the slowest clicks' cross-thread stages, overlapping
  long tasks and main-thread heartbeat gaps. With tracing off, three
  interleaved worker/main pairs of **100 clicks each** gave the following
  results. The `uptime` load was below 10 before every run; the environment
  was Chrome 155, SwiftShader Skia, 10 cores, dpr 1, visible and isolated.

  | Pair | Mode | Load | Click → selected p50 / p95 / max | Long tasks / longest | Worst heartbeat gap |
  | ---: | --- | ---: | ---: | ---: | ---: |
  | 1 | worker | 7.76 | 73.59 / 80.12 / 211.45 ms | 102 / 278 ms | 306 ms |
  | 1 | main | 9.35 | 57.66 / 59.98 / 71.16 ms | 101 / 295 ms | 343 ms |
  | 2 | worker | 7.95 | 73.02 / 107.75 / 383.76 ms | 103 / 265 ms | 401 ms |
  | 2 | main | 8.40 | 58.19 / 60.28 / 71.05 ms | 102 / 296 ms | 401 ms |
  | 3 | worker | 6.34 | 75.57 / 80.38 / 335.12 ms | 102 / 275 ms | 518 ms |
  | 3 | main | 9.33 | 61.89 / 67.12 / 72.75 ms | 102 / 337 ms | 333 ms |

  The median of paired p50 additions is **14.83 ms**; the median of paired
  p95 additions is **20.14 ms**. The median p95 across runs is 80.38 ms
  worker versus 60.28 ms main. Every sample overlaps a main long task
  because input dispatch itself occupies roughly 60–80 ms, so overlap alone
  does not attribute the slow tail. The slowest clicks occur near app open.
  Two wait roughly 90–96 ms from relay to post and 47–49 ms from post to
  worker during startup work. Three others wait **87–317 ms from worker
  patch flush to main receipt**, alongside main heartbeat gaps of roughly
  200–518 ms. Their worker handler and flush take only 1–3 ms; apply begins
  immediately on receipt. One such wait has no long JavaScript task after
  dispatch, so the heartbeat gap points to browser/main scheduling without
  proving a specific cause. Main-mode runs also have 294–337 ms longest
  tasks, but update the selection during dispatch instead of waiting for
  a later message task. No measured tail is dominated by patch apply or
  a layout-worker round trip. The p95 gap remains above budget; Glyphs
  stays opt-in.

  Main-owned input was checked separately after the exemption. Ten real
  keyboard keystrokes gave median input → matching painted text of **39.62
  ms worker / 32.24 ms main**. Ten coordinate-correct wheel events gave
  median wheel → painted scroll of **91.96 ms worker / 101.81 ms main**;
  offsets changed and neither mode held presentation for any input or draw.
  These probes ran at host loads around 10–14, so they establish that the
  hold does not freeze these effects, not a strict latency budget.

  Tips also missed its strict p95 in a second quiet-host pair with tracing
  off: worker **1.76 / 8.04 ms** at load **7.69** versus main
  **1.12 / 1.77 ms** at load **8.02** (40 clicks), adding 0.64 / 6.27 ms.
  Both had zero long tasks; worker/main wall 2949/2764 ms and worst frame
  gap 94/66 ms. Its earlier pair at loads 6.12/7.32 passed by only
  0.05 ms at p95 under the then-current ≤1 / ≤3 ms budget. Tips was temporarily
  moved behind worker opt-in. The later 100-pair Wren precedent check in § 15
  established the revised ≤1.5 / ≤4 ms budget and restored Tips as worker
  default.
- **Minimize does not park** — on either thread. Glyphs parks on `onHide`,
  which `toolkitApp` fires for `hide`, not for a minimize; after minimize →
  restore the tiles stay blank in both modes until the grid is scrolled
  (the observers do not re-fire). Pre-existing, outside this epic.
- **Not in this cut:** the dialog, menu, tray, bus and audio proxies (§ 6),
  `catalog.list()` and `lifecycle.onSuspend` mirrors, `files.watch`, held
  defaults (§ 5.3's "held" rows — every hook is declared or async in Tips),
  and the per-request `ack` for held events. Each is the next migrated
  app's finding.

## 14. Two-worker HMR handoff (#2013)

The runtime stages a replacement worker's window messages while the old
`ShadowTree` remains attached to the singleton frame. `show()` must resolve
after the first usable view is built: Glyphs originally resolved before
`loadGlyphData()` populated its grid, so an early handoff kept the frame but
still painted four empty samples. The app now awaits its own data in
`onShow`; the shared runtime has no Glyphs branch. A failed import or a show
that does not settle within five seconds falls through to the singleton
quit-and-relaunch path. The staged worker may adopt only a singleton without
an `onClose` callback, since that callback belongs to the old worker. After
the swap the replacement accepts ordinary mounts and receives the frame's
latest state, including minimize and activation changes made while staged.

A/B against the relaunch fallback at `27e620393` (the Glyphs PR base), Chrome
155, 10 cores, dpr 1, SwiftShader software GL, host load about 12–20. Each
run imported a revisioned entry, replaced the running Glyphs worker, and
sampled every animation frame through the handoff plus 250 ms:

| Renderer | Path | HMR wall time | Samples with no window / empty grid | Longest main task | Worst frame gap | Frame identity |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| DOM | relaunch control | 970 ms | 41 / 4 of 48 | 203 ms | 232 ms | changed |
| DOM | handoff | 720 ms | 0 / 0 of 34 | 186 ms | 216 ms | same |
| Skia | relaunch control | 901 ms | 40 / 3 of 47 | 219 ms | 224 ms | changed |
| Skia | handoff | 627 ms | 0 / 0 of 35 | 119 ms | 248 ms | same |

The worst Skia gap rose despite the shorter wall time and task; on this
shared host it is not evidence of a renderer improvement. An actual Vite
source edit also kept the same frame and worker replacement with no empty
samples across 439 DOM and 508 Skia animation frames, with zero page errors.
`localStorage["yore.apps.workerDebug"]="1"` logs staging, swap and old-worker
retirement as `[apps-worker]` entries. The new worker must still respawn;
the in-worker swap in § 7.6 remains future work. Multi-window and
instance-keyed windows need their own handoff protocol before they can keep
their frames across edits.

## 15. Open questions: Skia worker reply scheduling (#2046)

The 100-click Glyphs runs in § 13 found a median relay → post wait around
9 ms and worker patch flush → main receipt around 7 ms. A second experiment
tested whether the reply is delayed by the shared worker port. It ran on
2026-10-27 in visible, cross-origin-isolated Chrome 155 with SwiftShader Skia,
10 cores and dpr 1. Each transport was compared with the ordinary worker port
in **100 adjacent A/B pairs**, split into four 50-click batches. The order
reversed every other pair (`normal, candidate, candidate, normal`). `uptime`
load was below 10 before every included batch: SAB loads 7.87, 9.32, 8.91,
9.83; channel loads 9.35, 8.35, 8.73, 9.53. Batches starting above 10 were
excluded. Each click read the exact selected setter; stage marks and a
per-sample long-task observer used the same probe as § 13. A single 200-click
browser evaluation timed out under rising host load and contributed no data.

| 100-pair experiment | Delivery | Click → update p50 / p95 / max | Flush → receipt p50 / p95 | Matched stage samples |
| --- | --- | ---: | ---: | ---: |
| SharedArrayBuffer | ordinary worker port | 77.90 / 116.35 / 211.67 ms | 7.50 / 38.14 ms | 100 |
| SharedArrayBuffer | atomic wakeup + frame/input drain | 78.10 / 116.08 / 122.73 ms | 7.41 / 39.49 ms | 94 |
| Per-window MessageChannel | ordinary worker port | 75.61 / 131.88 / 396.85 ms | 7.02 / 44.91 ms | 86 |
| Per-window MessageChannel | dedicated patch port | 74.98 / 132.94 / 277.82 ms | 6.94 / 59.21 ms | 87 |

Within each adjacent pair, candidate minus ordinary click → update was
**−0.14 / +25.86 ms p50 / p95** for SAB and **−0.40 / +47.64 ms** for the
dedicated port (nearest-rank quantiles). The dedicated port's flush → receipt
p95 was **worse**, 59.21 ms against 44.91 ms. The reproducible prototype is
commit [`3ba10373f`](https://github.com/codebutler/yore/commit/3ba10373f)
on `experiment/app-worker-transport-prototypes`; it is deliberately separate
from the production path.

The SAB pairs took 40.15 s overall, with 204 main long tasks (longest 298
ms) and a worst heartbeat gap of 527 ms. The channel pairs took 38.50 s,
with 176 long tasks (longest 334 ms) and a worst gap of 451 ms. These are
whole-batch observations shared by both variants. The unmatched stage marks
are excluded from stage quantiles, while all 100 clicks per variant remain in
the click quantiles. Neither transport has a repeatable p50 or p95 gain.

The SAB prototype used a 1 MiB slot per window. The worker wrote a JSON
copy of each traced patch batch, notified `Atomics.waitAsync`, and still sent
the original structured-clone message as fallback. Main checked the slot
after input dispatch, at frame start, and on the atomic wakeup. In the
interleaved run, the slot won the race for each candidate click but its
median receipt time stayed around 7 ms. The port prototype sent patch batches
on a transferred per-window `MessagePort`; it likewise made no material
difference. Neither prototype shipped: JSON is not a lossless codec for every
render patch, and splitting patches from commands and acknowledgements over
two channels requires a cross-channel ordering protocol. Adding that risk
without a measured benefit would be unjustified.

To locate the main task, a focused 50-click pair marked the entire Skia
`drawFrame` callback and its presentation call. A draw overlapped the worker
flush → main receipt interval in **18/25 ordinary-port clicks** and **21/25
dedicated-port clicks** (39/50 combined). A frame callback overlapped in
25/25 clicks for each arm. Ordinary-port medians were **7.07 ms flush →
receipt**, **6.70 ms total frame callback duration**, **5.60 ms inside
`acquired.present()`**, and **1.29 ms from frame return to receipt**;
`drawSurface` itself took 1.03 ms. The dedicated port showed 7.13, 6.77,
5.64, 1.28, and 1.05 ms respectively. These are separate per-click medians;
the full frame and present durations cannot be added or treated as time
wholly inside the reply wait. Multiple draws may intersect one reply wait;
`replyAfterLastDrawMs` measures from the latest overlapping draw end to
receipt. This pattern supports frame work occupying many reply waits, but
does not prove the browser's message scheduler is blocked by `present()` on
every click. These measurements used SwiftShader software GL; real GPU
presentation, including ANGLE Metal, could have different timing.
The frame-start SAB check and separate channel did not remove the median wait.
The larger tails also include frames and heartbeat gaps without an equally
long JavaScript task; browser-native presentation/scheduling remains a
candidate, not a proven sole cause. The near-identical port and atomic
results do not support worker-message coalescing as the main explanation.

**Still open:** determine whether the renderer can avoid or defer presenting
an old worker-window picture when its input response is imminent, while
continuing to paint other windows and main-owned typing/scroll/hover state.
Recheck for a completed patch immediately before presentation if a safe
ordered transport exists. Then repeat the exact main/worker Glyphs 100-click
gate. Glyphs remains worker opt-in until added click → update latency is
≤1.5 ms at p50 and ≤4 ms at p95 on repeatable quiet-host pairs. #2046 tracks
the window-presentation follow-up as part of epic #1975 layer 3.

### Dense-window relay lookup and real-GPU repeat (2026-10-27)

For #2046 we opened a worker Glyphs window and an otherwise identical
main-thread Glyphs control on the **same visible Skia desktop**, then sent
100 adjacent worker/main tile-click pairs in ABBA order on each GL backend.
The control is preserved in
[`fa1ec552c`](https://github.com/codebutler/yore/commit/fa1ec552c)
(`experiment/worker-window-2046-paired`). Four 25-pair batches per backend
started with `uptime` load below 10 (SwiftShader: 6.03, 6.36, 6.60, 6.48;
Metal: 5.09, 5.07, 5.56, 4.92; after-lookup SwiftShader: 3.64, 4.49,
4.90, 4.60; after-lookup Metal: 9.20, 3.12, 3.16, 3.22). The exact tile `selected` setter ended each
click, with a per-sample long-task observer and heartbeat. Chrome 155 was
visible and cross-origin isolated on a 10-core Mac at dpr 1. WebGL reported
ANGLE SwiftShader/Vulkan and, in the separate real-GPU run, ANGLE Metal on
Apple M1 Pro. Neither arm missed an update.

| GL backend, 100 pairs | Worker click → update p50 / p95 | Main control p50 / p95 | Paired added p50 / p95 | 200-click wall | Main long tasks / longest | Worst heartbeat gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SwiftShader, before | 113.27 / 127.60 ms | 52.60 / 56.53 ms | +62.50 / +74.40 ms | 42.72 s | 538 / 204 ms | 415.7 ms |
| SwiftShader, direct route lookup | 105.97 / 118.07 ms | 49.84 / 55.13 ms | +55.32 / +68.12 ms | 40.07 s | 479 / 189 ms | 341.6 ms |
| ANGLE Metal, before | 110.98 / 122.74 ms | 50.25 / 56.33 ms | +61.24 / +74.63 ms | 41.16 s | 534 / 200 ms | 392.8 ms |
| ANGLE Metal, direct route lookup | 108.16 / 118.37 ms | 48.59 / 52.40 ms | +61.00 / +68.75 ms | 40.49 s | 518 / 201 ms | 401.3 ms |

These absolute click times exceed the earlier single-window results because
this control keeps **two 2,477-tile windows visible** and alternates their
activation. The paired added numbers compare the worker and main control
under that same load; they must not be silently substituted for the earlier
single-window +14.83 / +20.14 ms result. The direct lookup removes a recursive
walk of the mirrored tree from each worker event's route construction. The
separate before/after runs show a lower p95 on both backends; SwiftShader's
paired median also fell, while Metal's +0.24 ms median change is within
noise. They do **not** establish that the lookup caused those click changes.
Glyphs remains opt-in, far above the ≤1.5 / ≤4 ms budget.

To time the lookup itself, we ran both algorithms inside each route call on
the final #2044 head, alternating no browser session or renderer. On Glyphs'
2,477 initial visibility callbacks, the old DFS visited 6,411,928 nodes and
took 106.50 ms in total (0.035 ms median, 0.075 ms p95 per event). The mapped
lookup took 0.57 ms total (both per-event quantiles below the clock's
reported resolution). On five tile `press` routes, the DFS took 0.010 ms
median and p95, and the map lookup measured 0–0.005 ms. The lookup change
has a directly measured benefit for the initial visibility storm. Its
per-click saving is too small to explain a 7 ms median movement; that
movement can be run-to-run variation from the dense two-window renderer.

The remaining wait is not worker computation. In a 10-pair Metal trace before
the lookup change, median input → relay was 50.18 ms, relay → post 7.51 ms,
post → worker 0.11 ms, worker handler → patch flush 1.30 ms, and **flush →
main receipt 53.50 ms**; apply → selected was 0.04 ms. The same probe split
the three synthetic pointer events into median 17.19 ms move, 23.18 ms down,
and 14.64 ms up. These events execute consecutively in one browser evaluation,
so their input → relay time is a property of this reproducible control, not
an estimate of separate real-user pointer tasks. A 25-pair Metal test of
immediate interactive posting reduced relay → post to 0.03 ms but left the
paired median at +65.04 ms: reply receipt simply waited longer behind main
work. Removing the window cache's direct-paint fallback produced 31–37
damaged repaints and 53–68 full recordings per window in 25 pairs, with no
latency gain. A prototype that retained cached rasters on geometry-stable
layout and hover changes likewise did not improve the 25-pair median. These
prototypes were not shipped.

**Remaining #2046 work:** make a worker patch received during a costly draw
available to that draw, or move dense-window painting off main, while keeping
the 12 ms presentation deadline and independent main-owned typing, wheel,
press and hover updates. Repeat the budget gate on both GL backends before
turning Glyphs on by default.

### #2046 same-probe bisect and frame-yield prototype (2026-10-27)

The +14.83 / +20.14 ms result above came from separate 100-click runs with
**one Glyphs window at a time**: worker, then main. The later +62.50 / +74.40
ms result used adjacent ABBA pairs with **two visible 2,477-tile windows** on
one desktop, alternating focus every click. A same-probe bisect found no
fourfold code regression. All six suspected main merges (#2025, #2036,
#2045, #2033, #2028, #2041) were already ancestors of the final #2044 head;
only #2029 and catalog generation entered main afterward. We therefore ran
the actual #2044 branch checkpoints where those changes entered its tree,
then main. Each row has 100 adjacent dual-window pairs on visible Chrome 155
Skia/SwiftShader, 10 cores, dpr 1, with `uptime` below 10 before every
included 25-pair batch. No click missed its selected update.

| Actual integration checkpoint | Included loads | Worker p50 / p95 | Main control p50 / p95 | Paired added p50 / p95 | 200-click wall | Main long tasks / longest | Worst heartbeat gap |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [`565d44f77`](https://github.com/codebutler/yore/commit/565d44f77), before #2025/#2036 | 6.62, 7.12, 8.47, 9.24 | 130.38 / 182.42 ms | 61.90 / 72.83 ms | +70.49 / +115.63 ms | 48.07 s | 547 / 250 ms | 441.4 ms |
| [`ce2afdc48`](https://github.com/codebutler/yore/commit/ce2afdc48), after #2025/#2036 | 9.26, 8.47, 8.94, 8.51 | 113.22 / 124.12 ms | 53.87 / 57.69 ms | +57.86 / +72.14 ms | 42.77 s | 559 / 226 ms | 375.9 ms |
| [`3996a5433`](https://github.com/codebutler/yore/commit/3996a5433), final #2044 head, after #2045/#2033/#2028/#2041 | 3.35, 3.64, 3.85, 3.22 | 108.38 / 116.81 ms | 48.73 / 53.24 ms | +60.24 / +67.96 ms | 40.71 s | 513 / 204 ms | 480.9 ms |
| [`67039bc7f`](https://github.com/codebutler/yore/commit/67039bc7f), main after #2044/#2029, before #2047 | 7.69, 7.34, 8.52, 8.32 | 111.90 / 121.84 ms | 53.10 / 56.63 ms | +59.17 / +69.13 ms | 41.75 s | 534 / 204 ms | 401.5 ms |

The dual-window gap was already +70.49 ms **before** the suspected merges;
later checkpoints were near +60 ms. The difference between checkpoints is
within their observed spread and does not establish an improvement from any
merge. On the pre-#2025/#2036 code, the original single-window probe at quiet
load measured worker **78.92 ms** and main **61.90 ms** at p50, a **+17.02 ms**
difference between independent runs. The single-window main result is from
`t2046-pre2036-single-main-quiet.json` and is coincidentally equal, after
rounding, to the aggregate dual-window main p50; the runs have different
samples. Worker and main began at loads 9.86
and 5.23; their p95s were 124.13 and 68.30 ms, so this one sequential pair
does not establish a comparable p95. Another main run begun above load 10 was
excluded.

On current main [`4acb55695`](https://github.com/codebutler/yore/commit/4acb55695),
the same 100-click single-window probe measured worker **61.75 / 65.92 ms**
and main **51.43 / 53.70 ms** at p50 / p95 (independent differences
**+10.32 / +12.22 ms**). The runs began at loads 3.86 and 6.74, respectively,
on visible Chrome 155 Skia/SwiftShader, 10 cores, dpr 1; their 100-click wall
times were 17.37 / 16.76 s, main long tasks 102 / 101 (longest 200 / 285 ms),
and worst heartbeat gaps 281.6 / 311.9 ms. These are sequential runs, not
interleaved A/B pairs. The dual-window probe adds a second heavy visible
window and switches focus every click, so the two methods measure different
presentation workloads. The same-probe branch checkpoints provide no evidence
of a fourfold code regression across the suspected merges; the method and
session contributions to the historical comparison cannot be separated
precisely.

To test whether the worker reply could overtake a Skia frame, a prototype
posted interactive events immediately and deferred a frame for 5 ms when
any worker presentation hold was live. The prototype is
[`6b7b27b62`](https://github.com/codebutler/yore/commit/6b7b27b62) on
`experiment/worker-window-frame-yield`; it is **not** production policy.
The same dual-window probe ran 100 pairs per backend. Baseline and candidate
ran in separate browser sessions, and the candidate had worker tracing enabled
while the ordinary baseline did not. This frame-yield comparison is diagnostic
only, not a strict causal A/B.

| GL backend | Ordinary paired added p50 / p95 | Prototype paired added p50 / p95 | Prototype flush → receipt p50 / p95 | Prototype wall / main long tasks / longest / worst gap | Prototype loads |
| --- | ---: | ---: | ---: | ---: | --- |
| SwiftShader | +59.17 / +69.13 ms | +7.06 / +58.29 ms | 7.71 / 67.42 ms | 35.54 s / 458 / 200 ms / 346.2 ms | 7.55, 6.24, 5.45, 5.96 |
| ANGLE Metal (Apple M1 Pro) | +61.24 / +74.63 ms | +7.40 / +54.50 ms | 7.89 / 45.27 ms | 37.32 s / 488 / 219 ms / 514.2 ms | 7.36, 8.98, 9.80, 8.03 |

The lower candidate median is consistent with an early draw occupying the
reply's path; this diagnostic comparison cannot establish the size of that
effect. The slow tail remains and both backends still miss the ≤1.5 / ≤4 ms
budget.
The prototype also postpones **main-owned** focus, hover, press, typing and
wheel updates in any window sharing the frame; it violates the exemption
that the 12 ms worker-window hold preserves. A safe version needs a source-aware
frame scheduler or a way to compose those main-owned changes without making
the worker reply wait behind another heavy window. Worker-side painting
remains the other candidate. Glyphs stays worker opt-in.

### Wrench precedent and Tips repeat (2026-10-27)

Wrench `.wap` Calc's `=` handler runs in the Wren VM worker. We compared it
with the same native Calc view and `=` interaction on main, then compared Tips
worker against the same Tips view on main. Each comparison used **100 adjacent
ABBA-ordered pairs** in four 25-pair batches per renderer, visible Chrome 155,
10 cores, dpr 1, exact display/tip-content setters, and no missed clicks.
The temporary main-control aliases and both probe scripts are preserved at
[`24795e75d`](https://github.com/codebutler/yore/commit/24795e75d) on
`experiment/app-worker-wren-tips-controls`. Every included batch started
with `uptime` load below 10.

| Comparison | Renderer | Host loads | Worker click → update p50 / p95 | Main p50 / p95 | Adjacent added p50 / p95 |
| --- | --- | --- | ---: | ---: | ---: |
| Wren Calc `=` vs native Calc | Skia | 4.83, 5.00, 5.48, 6.08 | 2.98 / 5.63 ms | 1.96 / 2.39 ms | +0.99 / +3.62 ms |
| Wren Calc `=` vs native Calc | DOM | 5.76, 6.42, 6.30, 5.96 | 2.10 / 2.58 ms | 1.13 / 1.33 ms | +0.97 / +1.48 ms |
| Tips worker vs Tips main | Skia | 9.25, 9.25, 9.55, 9.55 | 3.23 / 6.81 ms | 2.39 / 3.20 ms | +1.14 / +3.67 ms |
| Tips worker vs Tips main | DOM | 6.21, 6.21, 6.51, 6.51 | 2.45 / 3.49 ms | 1.76 / 2.46 ms | +0.63 / +2.31 ms |

The Wren Calc Skia pair took 16.62 s, the DOM pair 15.85 s, and neither had
a main long task. Tips took 9.61 s on Skia and 9.43 s on DOM, also with zero
main long tasks. Wren Calc is much quicker than worker Glyphs, but its added
cost is close to worker Tips: approximately 1 ms at the median and 3.6 ms at
Skia p95. Its main-owned form fires a routed event into Wren's queued VM
handler (`sdk/wren/runtime/runtime.ts`); it does not relay a 2,477-tile
`ShadowTree` or batch visibility callbacks before posting. The Glyphs trace
in § 13 places much of its larger click delay in the dense Skia main input
dispatch and subsequent relay/post wait. That is the measured path
difference; the cross-app comparison alone does not isolate a browser
transport effect. The accepted Wren worker precedent is the reason for the
revised § 8.2 threshold; its added Skia cost and Tips' are indistinguishable
at the precision of this probe.

Tips' paired **+1.14 / +3.67 ms** passes the revised Skia budget and its
**+0.63 / +2.31 ms** passes on DOM. Tips therefore runs in its worker by
default and restores the infinite-loop isolation shipped by #1988. Glyphs'
**+14.83 / +20.14 ms** Skia addition remains far outside budget. Its dense
input/relay work and expensive window presentation, rather than the
approximately 1 / 3.6 ms cost shared by Wren and Tips, are the measured
difference; keep Glyphs opt-in while renderer changes are evaluated.

## 16. Worker-painted Skia window picture (#2046 proposal)

Move a window's **base picture** off the desktop thread. The app worker may
own CanvasKit and paint its own retained window, but the smaller first step is
to extend the shared layout worker: it already holds a per-window
`RetainedScene`, `SceneLayout`, CanvasKit, font bytes, and ordered patch batches
(#1974). After layout of a patch generation, a worker-side `SkiaPainter` could
record that window into an `OffscreenCanvas` and transfer a completed
`ImageBitmap`. Main would import and composite the latest accepted image at the
window's origin, instead of walking its 2,477 Glyphs tiles during the desktop
draw. #1962 already transfers worker canvas frames and retains at most one
undrawn bitmap; this needs a separate **window-picture** protocol with a window
ID and scene/layout/paint generation. Main's `SkiaTree` remains authoritative
for input, semantics, and layout reads. The app worker remains the owner of
program state; a painter worker only realizes its patches.

Main must continue hit-testing against its current `RetainedScene` and last
committed layout, route pointer/key events to the program worker, and manage
focus, capture, caret, and accessibility. A picture response may replace only
the base generation it answers; an older bitmap is closed, and a pending
response does not hold an unrelated window. Keep the current bounded 12 ms
worker-patch presentation lease. If a paint response misses its own deadline,
show the last complete image and schedule the next frame; on worker failure,
unsupported paint content, or resize, fall back to main painting until a new
complete picture is ready. Compositing must not wait for a worker message.

**Main-owned interaction layer.** Hover, press, focus ring, caret, typing,
wheel scroll, and window chrome can change before any app reply. They must be
composed immediately above the worker base, with their own damage and without
entering its presentation hold. This requires separating those paint inputs
from `SkiaPainter`'s base pass: the current painter mixes interaction, editors,
scrollbars, and content in one walk, so merely moving today's `paintCached()`
call would freeze those visuals. A Glyphs prototype can cover a tile's hover
and press in a clipped main overlay and draw the selected state in the worker
picture; the general path also needs a main-owned editing overlay and a scroll
strategy that transforms an existing content layer at once, then repaints
exposed strips or falls back to main. Main keeps input hit-testing synchronized
with the layout generation used for the picture.

The worker owns base-layer damage and can reuse the #2026 extent/cull algorithm
within its backing. Main owns overlay damage and should never ask the worker
to repaint the whole window for a caret blink or hover. The #1985 picture cache
budget and eviction still apply: charge imported window images at their pixel
cost, include scale, geometry, palette, font, decoded-image and scene/layout
generations in validity, close superseded bitmaps/Skia images, and retain at
most one last complete picture per window. Resource handling is substantial:
Glyphs uses decoded masks/images and icon fetches that currently live in
main's `SkiaImages`/`SkiaPainter`; the worker must receive or load equivalent
assets, and reject a picture until all required resources are present.
Editors, terminals, live canvases, video, and window mirrors need explicit
eligibility or a main-paint fallback; no shared renderer policy may branch on
the Glyphs app name. #1962 supplies the transferable-frame pattern, #1974
supplies scene/layout replication, #2026 supplies damage logic, and #1985
supplies cache accounting. None yet splits Skia paint into base and immediate
interaction layers or paints a whole window in a worker.

### Phase-two diagnostic result (2026-10-27)

A flag-gated prototype (`yore.skia.workerPicture=1`) made the shared layout
worker paint its replicated window after layout and patch batches, transfer an
`ImageBitmap`, and made main composite that bitmap in place of its normal
window paint. A temporary main Glyphs alias supplied a same-page control.
The prototype is preserved as
[`6301fff60`](https://github.com/codebutler/yore/commit/6301fff60) on
`experiment/worker-window-picture-2046`; it is not production code. Its worker
SVG path rasterizer covers the visible Glyphs icons, but not every SVG feature
or every `SkiaPainter` resource. The picture
also lacks the separate main-owned interaction layer required above. The
visual comparison showed the same visible icon grid and selection state in
the worker and main windows; it did not establish general rendering parity.

Each backend used four 25-pair ABBA batches (100 worker/main pairs, 200 clicks)
on visible Chrome 155 Skia, Apple M1 Pro, 10 cores, dpr 1. `uptime` was below
10 before each batch. No selected update was missed. The ordinary rows are
older, separate-session controls from § 15, included for context rather than
as a causal A/B against this prototype.

| GL backend | Prototype loads | Worker click → update p50 / p95 | Same-run main p50 / p95 | Paired added p50 / p95 | Ordinary added p50 / p95 (separate session) | 200-click wall | Main long tasks / longest | Worst heartbeat gap |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SwiftShader | 8.94, 8.49, 6.93, 8.04 | 130.90 / 244.25 ms | 53.13 / 63.55 ms | **+78.04 / +189.63 ms** | +59.17 / +69.13 ms | 55.68 s | 331 / 487 ms | 747.7 ms |
| ANGLE Metal | 8.14, 8.15, 7.59, 6.64 | 84.21 / 127.26 ms | 55.41 / 63.83 ms | **+25.73 / +70.73 ms** | +61.24 / +74.63 ms | 29.85 s | 206 / 504 ms | 597.9 ms |

This **naive full worker paint** misses the ≤1.5 / ≤4 ms added budget. In
`paintWindow`, every update clears its backing and calls an unculled
`SkiaPainter.paint()` over the whole 2,477-tile scene. It uses neither #2026's
damage-rect repaint nor #1985's cached picture, while the ordinary main path
can reuse its picture and repaint a changed tile's damage. Worker painting is
also serialized behind layout and patch handling, followed by a fresh
`ImageBitmap` import on main. These structural differences are verified in the
code, but their individual time costs were not measured. Metal's same-run
addition remains 17 times the median limit, and neither p95 is close. The
result shows that **full worker repaint loses**; it does not establish whether
a damage-tracked worker painter can meet the budget. Next, measure actual
damage area and paint time for worker and main windows, then test a dedicated
paint queue and damage-only worker repaint with a main interaction layer.
Keep Glyphs worker opt-in; do not ship this prototype or turn it on by default.

## 17. Damage and SVG icon accounting on current main (#2046 follow-up)

The worker window does **not** bypass #2026's damage or #1985's picture
cache. It uses the same `SkiaTree.paintCached()` path as the main Glyphs
control. A one-tile selection nevertheless often repaints the whole 640×540
window (345,600 logical px) in **both** modes. The input also changes hover,
press, active-window state, scene patches, and layout generations. The picture
inputs reject a bounded repaint when those changes coincide; after three
misses the window paints directly. In the measured full paints, about 228
visible icon masks were drawn and paint took 22–26 ms. The masks themselves
cost about 1.2 ms per paint (roughly 5% of that time, including probe
overhead). The exact one-tile change is smaller than this frame-wide work.

A diagnostic branch, [`5192a706b`](https://github.com/codebutler/yore/commit/5192a706b)
on `experiment/worker-window-damage-probe`, preserved the same-page Glyphs
main control, added source/mask probes, and tried disjoint damage regions with
a four-region cap. In a steady single window, the changed tile and nearby
status paint used two or three regions: two or three mask draws, about
0.1–0.2 ms in masks, and about 0.6–0.9 ms per clipped region. This is a
**local paint** result. Switching worker and main windows still changed the
root's inactive opacity and title/hover appearance; treating the opacity as
a composite property required scanning all 2,477 layout nodes and sometimes
repainting many regions. That prototype made the paired result worse and was
not shipped. The current #1985 fallback to direct painting remains correct
when a damage extent is unbounded or too large.

The strict two-window probe used four 25-pair ABBA batches (100 adjacent
worker/main pairs, 200 clicks) on visible Chrome 155, Apple M1 Pro, 10 cores,
dpr 1, Skia/SwiftShader. Every batch began below load 10. The main control
was in the same page and received the same selected-tile setter probe. These
are separate browser sessions, so the small difference is descriptive rather
than a causal A/B estimate; the failed candidate cannot support a budget
claim.

| Code | Loads before batches | Worker click → update p50 / p95 | Same-run main p50 / p95 | Paired added p50 / p95 | 200-click wall | Main long tasks / longest | Worst heartbeat gap |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Current main `c6529b628` | 8.11, 9.13, 9.49, 8.52 | 110.73 / 119.58 ms | 52.16 / 55.11 ms | **+58.77 / +68.07 ms** | 41.06 s | 552 / 132 ms | 256.4 ms |
| Bounded-damage diagnostic `5192a706b` | 4.12, 4.16, 5.53, 5.41 | 113.97 / 123.44 ms | 52.20 / 55.83 ms | **+62.59 / +74.08 ms** | 43.32 s | 568 / 196 ms | 408.5 ms |

The same diagnostic's one 25-pair ANGLE Metal pilot was +62.06 / +112.92 ms
added at p50 / p95 (worker 111.23 / 164.02 ms, same-run main 49.37 /
56.07 ms). One batch does not establish a comparable p95. Current main's
separate 100-pair Metal control was +61.24 / +74.63 ms. A steady-window
partial repaint is worth preserving as an option for a worker-painted cache,
but its scan and interaction work must be made cheaper before production.

### Icon source and raster lifecycle

The Glyphs catalog's Skia `px-*` **mask** path is keyed by **widget ID**, not
icon source. Each realized mask calls `SkiaImages.set(id, url)`, reads its
SVG bytes, decodes/rasterizes the SVG through the browser's `OffscreenCanvas`
path on this host, and creates a CanvasKit image. Disposal deletes that ID's
image. `SkiaIcons`, used for other UI icons, already caches artwork by asset;
this finding concerns the catalog mask path. A warm tile
click does **zero** SVG reads/parses/rasterizations, but a new realization
repeats the work even for the same icon URL. The probes counted source reads,
SVG decode/raster calls, and CanvasKit image creations; CanvasKit's internal
GPU texture upload is not exposed to this JavaScript probe, so an upload
count is **unknown**, not zero.

| Skia Glyphs scenario | Worker window | Main window | Per-frame / per-tile observation |
| --- | ---: | ---: | --- |
| First visible grid | 230 source reads / SVG decodes / rasters | 229 more after opening main control | One of each per realized mask widget, including repeated names |
| Warm one-tile click | 0 new | 0 new | Full paint still draws about 228 masks; no SVG parse |
| Scroll to index 1500, then back | About 300 new sources, then 228 repeats of the original grid | Same pattern | Re-realized IDs miss the per-widget cache |
| Filter to `arrow`, then clear | +72, then +188 | +111, then +188 | The main run first entered a no-match filter; compare only the clear step |
| Accent / dark theme / dpr 1→2 | 0 new | 0 new | Existing images are tinted at draw; no source reparse |

DOM Glyphs sets an inline CSS `mask-image` URL on each realized tile, but
the URL is stable and is **not** a per-tile data URL. Browser resource caching
shares the SVG between tiles and between worker/main windows. In a fresh DOM
session, opening worker Glyphs caused 216 unique `img/icons/pixelarticons`
network requests; the trace recorded 239 SVG-document-host creations,
including desktop SVGs outside that icon path. Opening the main Glyphs
control then caused **zero** more icon requests and **zero** SVG-host
creations. The trace recorded 75 generic compositor `RasterTask` events
for the worker opening and 35 for the main opening; those are not per-icon
raster counts. Scrolling
away and back caused zero new requests and zero `IsolatedSVGDocumentHost`
parses for returned icons. Scrolling farther to previously unseen names
caused 51 SVG parses, and filtering to `arrow` then clearing caused 59
parses for newly exposed icons and zero on return. Accent, dark theme, and
dpr 1→2 caused zero SVG parses. The generic compositor `RasterTask` trace
does not identify icon rasters, so it cannot prove an icon-raster count or
GPU-upload count; DOM's resource and parse reuse is established by the
request and SVG-host counts.

### Cache design and next experiment

Use the browser's resource lifecycle as the model for Skia. **Level 1:**
parse each icon **name** once per session into a resolution-independent
`SkPicture` or recorded `SkPath` draw commands. Share it across widget IDs,
scroll realization, filters, and both window modes. New size, dpr, tint, or
theme must not parse the SVG again. **Level 2:** when a raster beats direct
vector drawing, rasterize per `(name, size, dpr)` into a shared small-image
texture atlas; apply tint with a per-draw color filter or mask color. Theme
and accent changes then reuse both levels. Bound atlas/raster bytes with
the #1985 picture-cache budget and LRU, deleting evicted GPU resources.
CanvasKit exposes `drawAtlas` with per-sprite colors: batch the visible tile
quads by atlas so 2,477 icons need a few draws rather than one image call
per tile, while keeping tint out of the cache key.
Compare cached vector draws against atlas quads for 16–32 px icons before
choosing the crossover. Keep DOM's stable CSS mask URL and browser cache;
do not create per-tile data URLs. The source-cache work is tracked in
[#2051](https://github.com/codebutler/yore/issues/2051).

The next experiment separated active-window chrome from the content picture
and used #1974's changed-node delta; its results follow. Keep Glyphs worker
opt-in until the existing ≤1.5 / ≤4 ms added budget is repeatably met.

## 18. Bounded worker-window damage (#2046)

The full repaint had several independent triggers. Activation changed the
window root's opacity, invalidating its cached body even though the pixels
inside it were otherwise unchanged. Hover, press and focus changed the
picture inputs, so a one-tile interaction could not reuse the picture. A
worker scene patch and the ensuing layout generation then invalidated it
again. The earlier bounded-damage attempt still scanned all 2,477 layout
nodes to find changed extents and scanned large sibling lists while painting
each clipped region. The combined cost dominated the click.

The candidate on `perf/worker-window-bounded-damage` applies root opacity
when compositing the cached window, damages the old and new extents for
hover/focus/press and changed scene/layout IDs, and indexes painted extents
spatially so each clipped region visits only nearby children. The threaded
layout sends a changed-node set; full replacements and scroll fall back to a
full record. A region-count and half-window-area limit also falls back to a
full record. This keeps filtering and other large changes bounded in work.
The picture snapshot is prepared in a deferred task off the recording frame.

#2054's shared icon atlas landed while this candidate was being measured.
An atlas update changed mask pixels outside a partial repaint: with the
atlas-enabled retained picture, 110 of 117 ANGLE Metal damage verification
comparisons differed. Retained window pictures now draw from the stable
source masks; direct paints can still use the atlas. After that change,
**103 of 103** partial-versus-full comparisons matched pixel-for-pixel on
each of SwiftShader and ANGLE Metal (maximum channel difference zero).
Verified partial areas ranged from 728 to 24,785 logical px², with a
5,824 px² median, versus 345,600 px² for the whole 640×540 window.

The final probe used Chrome 155 on an Apple M1 Pro (10 cores), dpr 1, a
visible 1280×577 Skia desktop with two 640×540 Glyphs windows, and a fixed
tile-position click probe reading the selected semantic update. Each row is
four 25-pair ABBA batches (100 adjacent worker/main pairs), with 1.2 s
settling before each batch. One-minute host load was checked below 10 before
every batch. The two rows for each backend are separate sessions; the
same-run main window is the control for each paired added number.

| Backend and code | Loads before batches | Worker p50 / p95 | Same-run main p50 / p95 | Paired added p50 / p95 | 200-click wall | Main long tasks / longest | Worst heartbeat gap |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SwiftShader, main `9fba38fc4` | 6.47, 8.02, 9.01, 8.69 | 77.05 / 82.08 ms | 17.58 / 20.04 ms | **+60.28 / +65.51 ms** | 30.289 s | 379 / 161 ms | 256.6 ms |
| SwiftShader, bounded damage | 3.98, 4.80, 4.96, 5.69 | 20.16 / 27.82 ms | 16.57 / 18.40 ms | **+4.94 / +12.46 ms** | 11.585 s | 2 / 64 ms | 146.7 ms |
| ANGLE Metal, main `9fba38fc4` | 6.73, 7.32, 6.71, 6.03 | 69.26 / 74.85 ms | 15.74 / 17.86 ms | **+54.74 / +60.29 ms** | 28.805 s | 278 / 72 ms | 156.6 ms |
| ANGLE Metal, bounded damage | 3.88, 3.69, 3.67, 3.94 | 22.85 / 26.84 ms | 16.13 / 19.02 ms | **+6.74 / +12.51 ms** | 11.699 s | 1 / 50 ms | 97.6 ms |

The candidate removes most of the heavy-window repaint cost, but **does not
meet** the ≤1.5 ms median / ≤4 ms p95 added budget. Glyphs stays opt-in.
A 25-pair SwiftShader diagnostic on the final source (load 4.55) places the
remaining worker path at median 2.65 ms relay→post, 1.21 ms worker→patch
flush, and 2.57 ms flush→main receipt (7.64 ms p95 for that last stage);
post→worker and receive→apply were 0.15 ms and below 0.01 ms at median.
That short diagnostic attributes a substantial part of the residual tail to
message scheduling, but is not a new budget run. Further work should measure
how often an arrived patch misses the current presentation frame and whether
the relay batch or frame scheduling can be shortened without weakening the
12 ms presentation deadline or the main-owned typing/scroll/hover path.

## 19. Passive cold-click trace and small damage batches (#2046)

The earlier diagnostic's first ~50 paired clicks showed 84–93 ms median
patch-flush→main-receipt waits. That probe called `measureLayout()` for each
target. The exact read forced a full 5,493-node layout recovery on roughly
half its clicks, so its cold wait is not a normal Glyphs interaction. A new
probe uses fixed positions in the visible first row and only observes the
selected semantic value, app-worker stamps, window-budget frames, the frame
clock, and the main task timeline. It does not request layout. The first
synthetic click activates the window without changing selection and is
excluded from each cold latency percentile.
The temporary main-window alias and passive probe are preserved at
[`921d52bee`](https://github.com/codebutler/yore/commit/921d52bee) on
`experiment/glyphs-passive-cold-probe`.

On current main, the first 50 worker clicks had flush→receipt **1.56 / 2.81
ms** (p50 / p95, 49 valid), with no 84–93 ms wait. The main task timeline
instead showed 31–41 ms Skia frame tasks, including 28–36 ms window-paint
slices; the frame clock had gaps around 50 ms. Worker handler→flush was
1.33 / 1.84 ms. The renderer's damage log identified the cold trigger:
several small icon-mask completions invalidate 6–12 separate tile rects;
the clicked tile adds another. The old eight-region cap rejected the batch
even when its combined area was under 10,000 px² against a 192,192 px²
half-window limit, recording the entire 640×540 window instead. Increasing
the cap to 24 first kept those masks on the partial repaint path, but it
could make a small window traverse its root 24 times when a full record was
cheaper. The final change greedily merges the pair of regions with the
smallest added bounding-box area until at most four remain. The existing
half-window area check still takes the full-record path when coalescing
covers too much of a changed scene. In a trace of the candidate, a partial
repaint's paint body was about 0.5–1.8 ms; full records owned the slow frame
slices. A
high-priority picture-snapshot task was tried separately and discarded after
it did not lower cold paint p95.

Chrome 156, Apple M1 Pro, ANGLE Metal, dpr 1, visible 1280×577 Skia
desktop. The old and candidate cold runs used separate fresh browser
sessions, so their comparison is directional; one-minute host load stayed
below 10 in both. The paired rows use 100 adjacent ABBA worker/main pairs
after a 50-pair warmup, with a main-thread Glyphs control in the same
session. Values are milliseconds, p50 / p95. `click→present` ends at the
first completed Skia frame containing the changed window picture.

| Measure | Main, 1m load 7.65–8.15 | 24 separate regions, load 8.58–8.85 | Four coalesced regions, load 6.85–7.18 |
| --- | ---: | ---: | ---: |
| First 50: flush→receipt | 1.56 / 2.81 | 1.20 / 1.86 | 2.25 / 8.72 |
| First 50: window paint | 4.99 / 34.07 | 4.84 / 8.00 | 5.41 / 7.38 |
| First 50: click→present | 33.48 / 64.96 | 32.86 / 40.21 | 33.31 / 45.92 |
| First 50: paint slices over 20 ms | 13 / 49 | 1 / 49 | 1 / 49 |
| Warm 100 pairs: added semantic update | +4.50 / +6.25 | +5.09 / +7.17 | — |
| Warm 100 pairs: added click→present | +8.35 / +10.81 | +9.79 / +13.10 | — |

The warm paired rows are separate runs at different loads (baseline 6.06–8.22,
candidate 8.27–9.03), so they do not establish a steady-state change. The
coalesced candidate has no new paired budget run; a normal one-tile click
does not reach its four-region coalescing threshold. The measured warm rows
miss the ≤1.5 / ≤4 ms added click→present budget. Glyphs stays worker
opt-in; the change removes a reproducible cold full-record trigger.

### Browser region-cost comparison

An instrumented Skia renderer exposed explicit partial invalidation and
full-record requests for the same unchanged window picture. On ANGLE Metal,
eight interleaved repetitions per arm were measured at each count, using
separate visible tiles in a 35-node 320×260 window and the 5,493-node
640×540 Glyphs window. The table gives median milliseconds for **root paint
only**; it is a diagnostic cost comparison, not a click-latency percentile.
One-minute host load was 6.52 before and 5.80 after the run. The phase
recorder, small-window fixture, A/B script and raw samples are preserved at
[`158170f9a`](https://github.com/codebutler/yore/commit/158170f9a) on
`experiment/skia-frame-phase-2046`.

| Window | Separate rects | Full record | 24 separate traversals | Coalesced to 8 | Coalesced to 4 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Small | 4 | 0.63 | 0.45 | 0.43 | 0.43 |
| Small | 8 | 0.63 | 0.60 | 0.62 | 0.52 |
| Small | 12 | 0.63 | 0.78 | 0.62 | 0.54 |
| Small | 16 | 1.06 | 2.00 | 1.25 | 0.89 |
| Small | 23 | 1.46 | 3.00 | 1.76 | 1.38 |
| Glyphs | 4 | 27.64 | 0.59 | 0.63 | 0.63 |
| Glyphs | 8 | 24.16 | 0.60 | 0.63 | 0.60 |
| Glyphs | 12 | 24.82 | 0.72 | 0.71 | 0.74 |
| Glyphs | 16 | 26.09 | 0.99 | 1.11 | 1.11 |
| Glyphs | 23 | 25.93 | 1.17 | 1.13 | 1.01 |

Four regions removes the small-window slowdown at 12–23 scattered tiles
without giving up Glyphs' large full-record saving. Coalescing expands the
painted area but retains pixel correctness because each union covers every
original extent; the batched plain and shadowed-mask tests compare against
a full paint.

### Frame phases

One 37.82 ms fresh-window frame on current main spent 30.22 ms recording
Glyphs' full picture and 4.88 ms observing it. Four unchanged roots replayed
cached pictures in about 1 ms total. Shared composition was 1.46 ms,
including 1.35 ms in `surface.flush()`. Another 34.33 ms frame spent 27.35
ms directly painting Glyphs. The other roots were re-composited, not
re-rasterized. With bounded damage, a representative settled frame took
6.65 ms: 1.19 ms Glyphs partial paint, 3.97 ms pointer presentation, and
0.69 ms shared work (0.64 ms surface flush). Over the last 30 clicks of a
50-click run, pointer-presentation p50 / p95 was 4.04 / 4.67 ms, versus
0.94 / 1.18 ms Glyphs paint. The hit debug counted 199 point walks over 50
clicks (808,706 nodes visited, 291.38 ms total). The next bounded candidate
is to reuse a prepared pointer path across scene patches that do not change
hit-relevant state, with explicit invalidation for geometry, visibility,
pointer events, order, scroll, and disposal.

## 20. Glyphs promotion and Stage 3a Settings panels (#2703)

### Glyphs promoted off `workerOptIn`

Two prerequisites cleared Glyphs' earlier Skia interaction budget block:
virtualized `TileGrid` (#2201, reducing realized widgets from ~2,477 to the
visible viewport) and `workerFrameMailbox` (#2091). Auditing Glyphs in worker
mode uncovered one regression introduced after October: #2383 switched the
corpus loader to `environmentOf(window).services.assets.read(path)`, which
failed in workers because `RemoteRoot.environment` was unset.

Wiring a worker-side `UiEnvironment` into `RemoteRoot` (with `assets.read`
proxied over RPC to main) restored Glyphs cleanly. Verified on both the DOM
and Skia (`?renderer=skia`) renderers with `apps/glyphs/manifest.ts` promoted
off `workerOptIn: true` (retaining `workerFrameMailbox: true`): all 2,496 icons
load, filter, select, navigate, and park/unpark with 0 stalls and ~0.9 ms
median event-hop / ~3 ms per-click apply time on Skia.

### New worker bridges and host-service proxies

To support Glyphs and the Stage 3a Settings panels without touching core
`sdk/gui/` widget primitives:

- **Worker `UiEnvironment` & floating overlays:** `RemoteRoot` accepts an
  `environment` and `overlay: true` mode; `ShadowTree` supports overlay roots,
  cross-tree `outside-press` target-ID resolution (`resolveMainId`), and
  `PaintState.titledFrame.title` widget-ID translation (for `Frame`). Main
  handles `overlay-mount`, `overlay-dispose`, `keyboard-grab` /
  `keyboard-event`, and viewport resize sync so `Select`, `Menu`, `Popover`,
  and `Tooltip` work transparently from worker apps.
- **Read-only app catalog & environment mirrors:** `InitEnvironment` mirrors
  read-only `APPS` metadata, `eligibleSaverIds`, `catalog.list()`, `PageHost`
  fields, `colorScheme`, `reducedMotion`, viewport geometry, and `speechAudio`
  availability.
- **Host-service transports & desktop handlers:** Added worker transports and
  main-thread RPC handlers (`worker-service-proxies.ts`,
  `worker-service-handlers.ts`) for `Dialog` (with `parent`/`owner` window-ref
  resolution), `Clipboard`, `StoragePersistence`, `Notify`, `SpeechAudio` (with
  `speech-event` callbacks, bound only when main has audio bound),
  `Permissions`, `Screensaver`, `Packages`, and `Sync`. Desktop-only
  `packages.*` and `sync.*` handlers register from `shell/boot-services-full.ts`
  so minimal slice entry graphs (`slice-session.ts`) remain lean.

### Migrated in Stage 3a and Stage 3b (Stage 3 complete)

- **Stage 3a (shipped, worker by default):** `glyphs`, `settings-security`,
  `settings-screensaver`, `settings-packages`, `settings-sync`,
  `settings-speech`.
- **Stage 3b (shipped, worker by default):** `settings-display`,
  `settings-network`, `settings-yorenet`.
  - **Bridged system bus (`sdk/system/bus.ts`, `app-worker.ts`, `app-worker-client.ts`):**
    Seeds cloneable main-thread `BusProperty` values in `InitEnvironment`,
    forwards `on`/`emit` signals and `property` reads/writes/subscriptions
    bidirectionally without echo loops, and flushes worker roots on inbound bus
    updates.
  - **Worker `UiEnvironment` & `ShadowTree` completions:** Bound
    `desktopEnvironment()` to the worker's `UiEnvironment` (enabling
    `openMenu(..., desktopEnvironment())` overlays), wired `hostServices.files`
    (`readURL`, `listFolder`, `folder`) so `Image.file(path)` resolves previews
    through the process VFS, registered overlay `contentId` immediately on
    `ShadowTree` construction so `Popover.#place()` can `measure()` on mount,
    forwarded `write-clipboard` and `set-text-selection` commands, and synced
    main-thread `storage.onLocalChange` updates back into the worker's storage
    mirror.
  - **Stage 3b host-service transports & desktop state bridge:** Added worker
    transports and desktop RPC/state handlers (`shell/boot-services-full.ts`,
    keeping `slice-session.ts` entry graphs clean) for `WindowEffects`
    availability, `Typography`, `Vnet`, `AppleTalk`/`SMB` write-stop
    confirmations, `YoreNet` fabric, `Nostr.account`, `Neighbors`, `Sharing`,
    `ShellServer` peer policy, `RemoteDesktop` availability/policy/host
    sessions (preserving `remoteDesktopControlActive` write protection on main),
    and `WebStorage`/`WebRequestLog`.

### Migrated in Stage 4a (`usage`, `cards`, `help`, `viewer`)

- **Stage 4a (shipped, worker by default):** `usage`, `cards`, `help`,
  `viewer`. Verified end-to-end in real Bun `Worker` tests
  (`sdk/system/apps/internal/worker/worker-stage4a-apps.test.ts`) and
  interactively in `agent-browser` on both DOM and Skia (`?renderer=skia`)
  renderers with zero page errors and zero worker stalls.
- **New worker bridges and host-service proxies:**
  - **Painter-worker & MeshHost canvas bridges (`remote-canvas-targets.ts`,
    `painterWorker.*`, `mesh.*`, `painter-event`, `mesh-event`):** Bridges
    `CanvasSurface` `transfer-to-worker` / `begin-drawing` targets across
    `RemoteRoot` and `ShadowTree` so `apps/usage` paints its sunburst chart
    through `PainterWorker` and `apps/viewer` renders interactive 3D `.obj`
    meshes through `MeshView`'s WebGL worker, with main-side teardown cleanup
    and `capture-pointer` / `release-pointer` command forwarding.
  - **PDF engine proxy (`pdf.*`, `pdf-password`):** Proxies
    `hostServices.sessions.pdf()` (`open`, `pageSize`, `renderPage`, `outline`,
    `search`, `dispose`) across the worker boundary when `pdfEngineBound()` is
    true on main, forwarding password prompts back to the worker's `onPassword`
    callback.
  - **VFS watch bridge (`vfs.watch` / `vfs.unwatch`, `vfs-watch-event`):**
    Allows worker apps (such as `viewer`'s `followById` rename/delete tracking)
    to subscribe to live VFS path events without direct access to the main VFS.
  - **Contacts & presence transports (`contacts.*`, `presence/internal/transport.ts`):**
    Registers desktop-only `contacts.*` CRUD handlers from
    `shell/boot-services-full.ts` (keeping `slice-session.ts` entry graphs lean)
    and reads live presence directly from the bridged `yore.presence.buddies`
    `BusProperty`. `apps/cards` also switched its public-key copy action from
    raw `navigator.clipboard.writeText` to `copyText` in `sdk/system/clipboard.ts`.
  - **Window lifecycle, read-only document windows & `bindWindowMounts`:**
    Added `windows.*` single/group actions (`show`, `hide`, `close`,
    `requestAttention`, `setDirty`, group `show`/`hide`/`destroy`),
    `documents.*` (`choose`, `launch`, `document-open`), read-only
    `DocumentCfg` serialization on `windows.mount`, and `bindWindowMounts` in
    the worker so multi-window document viewers (`apps/viewer`) run cleanly
    with per-file window chrome and File menu open/close flows.
  - **Mirrored scripting metadata, live preferences & `CodeEditor` bridge:**
    Projected `verbs`, `events`, `installedPath`, and `scriptClass` onto
    mirrored `WorkerAppMeta`, pushed live `preferences`
    (`colorScheme`/`reducedMotion`) updates from main, and wired `CodeEditor`
    read/write commands in `RemoteRoot` / `ShadowTree` so `apps/help` renders
    the live Scripting Reference and syntax-highlighted API Reference embeds.
  - **`RemoteRoot.flush()` kept-child descendant bugfix:** Fixed a protocol
    bug caught by `apps/cards` where referencing an already-known child in a
    parent `children` patch recursively recorded brand-new descendants of that
    kept child in `#knownGenerations` before their own snapshot was emitted,
    causing `ShadowTree` to fail looking up the descendant ID. Covered by
    regression tests in `sdk/gui/internal/remote-root.test.ts`.
- **Deferred from Stage 4a (`apps/calendar`):**
  1. **Cross-thread synchronous `Widget` embedding into Mail
     (`sdk/system/mail/previews.ts`):** `PreviewRenderer = (envelope: unknown) => Widget`
     is called synchronously by Mail (still on main) via
     `ensureMailPreviewOwner("calendar")` → `getPreviewRenderer(kind)(envelope)`
     to mount Calendar's live `Widget` trees (`renderInviteCard`,
     `renderShareCard`, `renderCalendarNotice`, with buttons bound to Calendar's
     store/invite handlers) inside Mail's own window. A worker cannot
     synchronously return a live `Widget` tree into another thread's
     `MountedRoot`; this needs either a declarative/embedded cross-process
     preview protocol or joint migration alongside Mail.
  2. **Hands-off `sdk/system/sync/` constraint:** `apps/calendar/index.ts`
     imports `subscribeSyncStatus` from `sdk/system/sync/watch.ts` (unproxied
     main-side status map in `sdk/system/sync/internal/status.ts`), which is
     held untouched while PR #2774 is rebasing.
  3. **Shared Mail/Beacon communication & tray stack:** Calendar depends on
     `sdk/system/mail.ts`, `sdk/system/tray.ts` (+ `keepsRunning`),
     `sdk/system/awareness.ts`, `sdk/system/identity.ts`, `sdk/net/rooms.ts`,
     `sdk/net/chat/store.ts`, `sdk/system/dialog/custom.ts` (hosting a worker
     widget subtree inside a main modal sheet), `sdk/system/neighbors.ts`
     volume mounts, and `notify` action callbacks — the same communication
     service layer needed by `mail` and `beacon`.

### Migrated in Stage 4b (`omnia`, `beacon`, `mail`, `calendar`; `settings-sync` v2 verified)

- **Stage 4b (shipped, worker by default):** `omnia`, `beacon`, `mail`,
  `calendar`, plus live `pathState` / `subscribeSyncStatus` bridging and Folder
  Sync v2 worker verification for `settings-sync` (which already shipped on a
  worker in Stage 3a and gained v2 RPCs in #2774). Verified end-to-end in real
  Bun `Worker` tests (`sdk/system/apps/internal/worker/worker-stage4b-apps.test.ts`)
  and interactively in `agent-browser` on both Skia (default) and DOM
  (`?renderer=dom`) renderers with zero page errors and zero worker stalls.
- **New worker bridges and host-service proxies:**
  - **Cross-process Mail preview embedding (`sdk/system/mail/internal/preview-transport.ts`,
    `sdk/system/mail/previews.ts`, `mailPreviews.*`, `mail-preview-mount`/`unmount`):**
    Resolves the Stage 4a `apps/calendar` blocker cleanly across all four
    worker/main combinations (Mail × provider, including `apps/atlas` still on
    main). `apps/mail` mounts an empty `Box` slot via `mountPreview(slot, kind,
    envelope)`; main resolves the provider (launching `mailKinds`-owning apps
    like Calendar on demand via `ensureMailPreviewOwner`), mounts either a
    main-thread provider widget or a provider-worker `ShadowTree` (allocated
    from a negative `WindowRef` space) directly inside Mail's slot, and routes
    pointer/button events from the embedded subtree to the provider worker
    (while Mail's `ShadowTree.#relayEvent` ignores foreign nodes not in its
    `#byMain` map).
  - **Custom & color modal dialogs (`dialog.prepareCustom`, `dialog.custom`,
    `dialog.customAction`, `dialog.color`):** Proxies `customDialog` and
    `colorDialog` across the worker boundary using `mountEmbeddedRoot` /
    `mountEmbeddedShadow`. Posting `dialog.prepareCustom` → `embedded.flush()`
    → `dialog.custom` over the FIFO worker channel guarantees the embedded
    `ShadowTree` body and `initialFocus` node are already populated before main
    opens the modal/sheet dialog.
  - **Tray, identity, mail, rooms, `ServiceStorageHost`, and lifecycle bridges:**
    - `sdk/system/tray/internal/transport.ts` + `tray.*` / `tray-event` (with
      automatic tray icon removal on worker teardown) and
      `apps.toggleAppVisibility` for `keepsRunning` tray apps (`mail`,
      `calendar`, `beacon`).
    - `sdk/system/identity/internal/transport.ts` + `identity.*` & live
      `identity` snapshot pushes from `shell/boot-services-full.ts`.
    - `sdk/system/mail/internal/transport.ts` + `mail.*` & live `mail-peers`
      mirror synced with `yore.mail.roster`.
    - `sdk/system/yorenet/internal/rooms-transport.ts` (in `sdk/system` to
      preserve layer direction) + per-worker `rooms.{join,openChannel,send,leave}`
      and `room-event`/`room-message` with automatic `room.leave()` on worker
      teardown, plus `yorenet.noteActivity` and
      `neighbors.{mountVolume,unmountVolume}`.
    - Buffered atomic `ServiceStorageHost` proxy (`serviceStorage.{get,entries,commit}`)
      with read-your-own-writes transaction overlay for `sdk/net/chat/store.ts`
      and `apps/beacon`'s IndexedDB store.
    - `LifecycleHost` bound in the worker (`lifecycle-event` forwarding
      `onPageHide`/`onVisibilityChange`), automatic `before-close` →
      `TOPIC_BEFORE_CLOSE` delivery for `onWindowClose(win, fn)`, `notify`
      action callback delivery (`notify-action`), `CancelError` preservation
      across `packages.ensure*` (`__yorePackageCancel`), live `pathStates`
      bridging for `getSyncStatus` / `subscribeSyncStatus` in
      `sdk/system/sync/internal/status.ts`, and `WebView` navigation/load/message
      + Skia engine-mode support in `RemoteRoot`/`ShadowTree`.
  - **App clipboard cleanups:** Replaced direct `navigator.clipboard` calls in
    `apps/beacon/view.ts` and `apps/mail/index.ts` with `copyText` from
    `sdk/system/clipboard.ts`.

### Migrated in Stage 6a (`text`, `sheet`)

- **Stage 6a (shipped, worker by default):** `text`, `sheet`. Verified
  end-to-end in real Bun `Worker` tests
  (`sdk/system/apps/internal/worker/worker-stage6a-apps.test.ts`), unit tests
  (`sdk/gui/internal/remote-root.test.ts`), and interactively in `agent-browser`
  on both Skia (default) and DOM (`?renderer=dom`) renderers with zero page
  errors and zero worker stalls.
- **New worker bridges and host-service proxies:**
  - **Writable `DocumentCfg` & document chrome bridge (`rehydrateWorkerDocumentCfg`,
    `document-callback` / `document-callback-reply`, `documents.*`,
    `windows.{setHistory,setRevert}`):** Lifts the read-only `DocumentCfg`
    restriction for writable editors (`canCreate`, `draftsFolder`, `startFolder`,
    `draftBody`, `beforeClose`, and `exporter` with `recovery`). Mirrors
    `WindowHistory` (including live `timeline`, `canUndo`/`canRedo`, `undo`,
    `redo`, `jumpTo`, `record`) and `WindowRevert` (`enabled` refreshed via
    `onPaletteOpening`, `flush`, `apply`) onto main's real `Window`, and bridges
    `markDocumentEdited`, `documentSaved`, `documentSaveFailed`,
    `noteDocumentParticipants`, and `restoreDrafts` restored-edited inode IDs
    across the worker boundary.
  - **Worker `Window` identity, `frontmostAppWindow`, VFS sync predicates &
    `{ window }` session attribution:** Configures `windowSystem(win).configure`
    (`app` + `instanceKey`) in `app-worker.ts` so `win.app()`,
    `onAppWindowClose`, and saved toolbar state work; bridges
    `frontmostAppWindow` via `windowsWorkerTransport`; adds synchronous SAB
    `sync-vfs-bool` reads for `vfs.isWritablePath` / `vfs.isSharedPath` (with
    prefix fallback when SAB is unavailable); and translates `{ window }` in
    VFS `WriteOptions` across `WindowRef` so file-session tracking stays intact
    without `DataCloneError`.
  - **`CodeEditor` history mirror & Yjs collaboration bridge
    (`code-editor-history`, `code-editor-collaboration-transport.ts`,
    `codeEditorCollab.*`):** `ShadowTree` pushes live `canUndo`/`canRedo`/
    `read-history` snapshots before `code-editor-change` and flushes events
    immediately after imperative `code-editor` commands (preserving causal FIFO
    order for `apps/text/scripting.ts` verbs, whose mutating RPCs are now
    awaited). `createCodeEditorCollaboration` mirrors worker `Y.Text` and
    `Awareness` onto a main-side `Y.Doc` + `TextCollaboration` binding via Yjs
    updates so `TextEditingSession` stays synchronous on main while remote edits,
    remote cursors, and per-user undo work across the worker boundary.
  - **YoreLink over `rooms.*` + `identity.signSystem`, portable-link
    `clipboard.copyText`, `PdfExportHost.sheet`, `openUrl` `URL` rehydration,
    and `MirroredMenu.trailingIcon`:** Routes `sdk/net/yorelink/doc.ts` and
    `internal/yorelink-doc.ts` through `roomsWorkerTransport` (binary + JSON
    channels) and `identityWorkerTransport` (adding `identity.signSystem` on
    main so private keys never leave main); routes `copyText` through
    `clipboard.copyText` on main; extends `PdfExportHost` with `sheet()` and
    routes `sdk/lib/pdf.ts` through it so workers never load the DOM/html2canvas
    vendor bundle; preserves `URL` arguments across `openUrl` (`__yoreUrl`) and
    mirrors `scheme`/`schemes` on `WorkerAppMeta`; and mirrors
    `MirroredMenu.trailingIcon` for Text's Voice submenu.
- **Deferred from Stage 6a (`apps/page`, `apps/slide`):**
  1. **`apps/page` — `RichTextEditor` worker protocol & declared verdict policies:**
     `RichTextEditor` has 42 unbridged `rich-text` command actions (16 async
     task actions, 16 synchronous reads used inside input/selection/float/find
     handlers, and 10 writes) plus 5 synchronous browser-event verdict hooks
     (`onCustomLinkPolicy`, `onPaste`, `onLinkClick`, `onKeys`, `onContextMenu`)
     explicitly flagged in § 5.1/§ 5.3 as requiring a declared-policy redesign
     before moving off main, plus `PrintHost` (`print` command) and
     `urls.dispatchUrl`.
  2. **`apps/slide` — shared multi-app widget & runtime bridges:** Shares the
     `RichTextEditor` blocker (`SlideObjectView` in-place text editing), plus
     `CanvasDrawing` synchronous pixel commands (`SlidePaintLayer`
     `decodeImage`/`readPixels`/`writePixels`/`encodePng`, shared with `brush`),
     the `CodeEditor` language-service / `EditorChromeWidgets` (`RemoteRoot.editing()`)
     / conditional `keyboard-grab` stack (button script editor, shared with
     `burst`/`scribe`/`wrench`), `PrintHost` (`print` command), `bindWasmHost`
     (in-thread Wren VM), `audio.beep`, `canvas.measureImage`, `urls.dispatchUrl`,
     `files.openEntry`, `Window.sizeToContent()`, and caching `Artboard`
     per-mousemove `rect()` reads.

### Migrated in Stage 6b-1 (`brush`, `burst`, `scribe`, `wrench`)

- **Stage 6b-1 (shipped, worker by default):** `brush`, `burst`, `scribe`,
  `wrench`. Verified end-to-end in real Bun `Worker` tests
  (`sdk/system/apps/internal/worker/worker-stage6b1-apps.test.ts`), unit tests
  (`sdk/gui/internal/remote-root.test.ts`), and interactively in `agent-browser`
  on both default DOM and `?renderer=skia` renderers with all four workers
  running simultaneously, zero page errors, and zero worker stalls.
- **New worker bridges and shared infrastructure (also unblocking Stage 6b-2):**
  - **`CanvasDrawing` SAB synchronous pixel command bridge & async `when-ready`
    (`sdk/gui/internal/app-worker-sync-read.ts`, `RemoteRoot`, `ShadowTree`):**
    Adds a growable SharedArrayBuffer sync-value read protocol (`sync-read-retry`
    when pixel/PNG payloads exceed the initial SAB capacity) for `CanvasDrawing`
    `decode-image`, `read-pixels`, `write-pixels`, and `encode-png`, plus
    `RemoteWidgetCommand` `when-ready` so `canvasWhenReady(canvas)` genuinely
    awaits main's renderer surface initialization (e.g., `DomCanvasSurface`
    CanvasKit startup) rather than only patch acknowledgment. Also adds
    `PdfExportHost.imageSources` (`pdfExport.imageSources`) for Brush PDF export
    and `canvasImage.measureImage` for `canvas.measureImage`.
  - **`VectorCanvas` & `PrintHost` bridges:** Adds sync `measure` and async
    `rasterize` (`vector-canvas-png` → `canvas-bytes`) for `VectorCanvas`, and
    async `print` (`print-task`) forwarding in `RemoteRoot` / `ShadowTree`.
  - **`CodeEditor` sync reads, `RemoteRoot.editing()` session tokenization,
    conditional `keyboard-grab`, and `PaletteSearch` chrome mirroring:**
    - Bridges `CodeEditor` live sync reads (`read-selection-range`,
      `read-expression`, `read-caret-bounds`, `close-completion`,
      `count-bookmarks`) over the sync-value SAB channel.
    - Tokenizes `EditingSessionId` on `code-editor-chrome` events in `ShadowTree`
      and restores main's exact session object on `RemoteRoot.editing()` calls
      (queuing a repaint after mutations), keeping `EditorChromeWidgets` (Find &
      Replace, Jump to Line, Completion) functional inside workers.
    - Extends `keyboard-grab` with an optional `keys` list so overlays such as
      `EditorChromeWidgets` only claim specific chords (e.g., `Escape`) without
      stealing typing from inputs.
    - Mirrors `Window.addPaletteSearch()` (`WindowChromeMirror.paletteSearches`,
      `palette-search-needed`, `palette-search-pick`) for Wrench's project
      symbol/file palette search.
  - **Wren worker runtime & nested module-worker shim
    (`AppManifest.workerWren`, `sdk/wren/bootstrap-worker-bindings.ts`):**
    Opt-in `workerWren: true` loads `sdk/wren/bootstrap-worker-bindings.ts`
    inside the app worker, binding both `fullGeneratedBindings`
    (`bindGeneratedBindingsSource`) and `wrenWorkers` (`wrenDrawingWorker` using
    the Blob-shim-aware module worker factory when running under the browser
    service worker, `useBlobModuleWorkerShim`), alongside `bindWasmHost`
    (`engineWasmHost`) and `sdk/wren/stdlib.ts` asset-read fallback for headless
    Bun worker tests.
  - **Window & Document bridges (`Window.sizeToContent`, `WindowHost`,
    `DockFloatHost`, `DocumentCfg` `templates`/`sources`/`help`, awaited
    `document-open`, `ShadowTree.#mirrorFrame`):**
    - Bridges live `Window.sizeToContent()` via synchronous `read-frame` when
      `#frameGeometryDirty` is set after `setGeometry`.
    - Wires `hostServices.windows` (`WindowHost`, including `mountExistingWindow`
      and `sheetRef` resolution for Wrench's live running `Form` windows and
      Scribe's `Window.new().show()`) and `hostServices.dockFloat`
      (`DockFloatHost` + `windows.{setOwner,bringToFront}`) in `app-worker.ts`.
    - Fixes `ShadowTree.#mirrorFrame()` to observe
      `windowSystem(win).watchFrameState()` so `active` window transitions
      reliably mirror to workers.
    - Extends `WorkerDocumentCfg` with `templates`, `sources`, and `helpId`,
      awaits `document-open` via `WorkerDocumentCallback` so
      `launchDocumentDialog`'s `maybeQuit` waits until the worker opens its
      window, and sanitizes non-cloneable function fields (such as
      `appManifest.load` on `/Apps` virtual VFS entries) in `app-worker-client.ts`
      service replies.
  - **Shared system transports:** Adds worker transports for `audio`
    (`beep`/`tone`), `urls` (`dispatchUrl`), `files` (`openEntry`/`openEntryWith`),
    `documents` (`nameDocumentVersion`/`restoreDocumentVersion`/`setDocumentHistoryHost`),
    `droplets` (`saveAsDroplet`), and `lifecycle.onSuspend`.
  - **Known note:** Launching a `target.kind === "terminal"` project inside
    Wrench still invokes `loadAppModule("terminal")` until Terminal exposes a
    cross-process client API; Form, Code, Document, Tests, Live Preview, Make
    App, and Print targets all run in Wrench's worker.

### Migrated in Stage 6b-2 (`page`, `slide`)

- **Stage 6b-2 (shipped, worker by default):** `page`, `slide` — completing all
  Stage 6 editors. Verified end-to-end in real Bun `Worker` tests
  (`sdk/system/apps/internal/worker/worker-stage6b2-apps.test.ts`), unit tests
  (`sdk/gui/internal/remote-root.test.ts`,
  `sdk/gui/internal/widgets/artboard.test.ts`, `sdk/gui/setter-readers.test.ts`,
  `sdk/wren/gen/`), and interactively in `agent-browser` on both default Skia
  and `?renderer=dom` renderers with zero page errors and zero worker stalls.
- **New worker bridges and declared policies:**
  - **`RichTextEditor` worker command bridge (`RemoteRoot`, `ShadowTree`,
    `app-worker-sync-read.ts`, `app-worker-protocol.ts`):** Exhaustively bridges
    all 46 `RichTextAction`s across the worker boundary:
    - **16 async task actions** (`load-html`, `receive-html`, `load-tree`,
      `receive-tree`, `checkpoint-html`, `checkpoint-standalone-html`,
      `checkpoint-tree`, `checkpoint-document`, `history-action`, `insert-html`,
      `insert-embed`, `replace-embed`, `remove-embed`, `set-embed-layout`,
      `replace-ranges`, `export-pdf`) settled via `rich-text-task-result`
      messages.
    - **18 synchronous reads** (`read-html`, `read-standalone-html`,
      `read-plain-text`, `read-offset-text`, `read-length`, `read-selection`,
      `read-selected-text`, `read-format-state`, `read-font-family`,
      `read-font-size`, `read-block-tag`, `read-link`, `read-selected-embed`,
      `read-embed-rect`, `read-history`, `is-empty`, `is-focused`, `tab`) via
      the growable SharedArrayBuffer `sync-read-retry` channel
      (`encodeSyncRenderResult` `case "rich-text"`).
    - **12 fire-and-forget writes** (`set-html`, `format`, `format-block`,
      `font-name`, `font-size`, `fore-color`, `insert-link`, `remove-link`,
      `select-range`, `highlight-ranges`, `focus`, `clear-history`), with
      built-in `Tab` evaluated once synchronously on main and suppressed on the
      echoed worker `key` event (`#deliveringRichTextTab`).
  - **Declared synchronous browser-event verdict policies
    (`sdk/gui/internal/rich-text-policy.ts`, `RichTextEditor`, `ShadowTree`,
    `RemoteRoot`, `apps/page/driver.ts`):** Moves the 5 synchronous browser
    verdict hooks (`onCustomLinkPolicy`, `onPaste`, `onLinkClick`, `onKeys`,
    `onContextMenu`) plus built-in `Tab` onto serializable declared policies
    pushed via `rich-text-policy` before mounting patches and on runtime
    mutation:
    - `allowedLinkSchemes(...)`: synchronous `rich-text-url-policy` admission on
      main.
    - `handledLinkSchemes(...)`: synchronous `rich-text-link` consumption on
      main while forwarding the click event to the worker (`urls.dispatchUrl`).
    - `pastePolicy(...)`: synchronous `rich-text-paste` verdict on main (HTML vs
      plain text, Shift plain-text override, portable `#link=` unwrapping for
      declared schemes, editability gating).
    - `keyPolicy(...)`: synchronous `key` verdicts on main (e.g., `Backspace` /
      `Delete` returning `prevent-default` when `when: "embed-selected"`),
      forwarding the key to the worker for embed removal.
    - `rich-text-context-menu`: consumes synchronously on main whenever the
      worker registered a context-menu listener, forwarding the event to open
      the worker-built menu.
  - **Worker `edit.*` command & focus-owner bridge (`RemoteRoot`, `ShadowTree`,
    `Window`, `worker-service-proxies.ts`):** Mirrors main's focus owner
    (`focus-owner`) into worker `RemoteRoot`s, installs non-key-listening
    (`{ listenKeys: false }`) worker-side `edit.*` commands (`edit.undo`,
    `edit.redo`, `edit.cut`, `edit.copy`, `edit.paste`, `edit.select-all`)
    backed by focused widget `editOperations` and document history, and pushes
    focused child `edit-takers` back to main shadow nodes so both worker
    right-click menus (`apps/page/context-menu.ts`, `apps/slide/context-menu.ts`)
    and main-thread Edit shortcuts/Command Palette stay in sync.
  - **`apps/slide` seams & `Artboard` hover rect caching:**
    - Caches `Artboard`'s `#stageOrigin` across pointer `move` events (single
      `#stage.rect()` read instead of 3 per-handle `rect()` reads per
      mousemove), invalidating on `enter`/`leave`/scroll/resize/layout/drag
      transitions (`sdk/gui/internal/widgets/artboard.ts`).
    - Enables `workerWren: true` in `apps/slide/manifest.ts` for Wren button
      scripts and button script `CodeEditor` language services, and awaits
      worker RPCs in `apps/slide/scripting.ts`.
    - Reuses the Stage 6b-1 `CanvasDrawing` SAB bridge (`SlidePaintLayer`),
      `PrintHost` (`slide.print`), `audio.beep`, `canvas.measureImage`,
      `Window.sizeToContent()`, and `keyboard-grab` (`slide-present`).

### Migrated in Stage 5 (`atlas`)

- **Stage 5 (shipped, worker by default):** `atlas` — completing the final
  remaining app on #2703. Verified end-to-end in a real Bun `Worker` test
  (`sdk/system/apps/internal/worker/worker-stage5-atlas.test.ts`), unit tests
  (`sdk/gui/internal/remote-root.test.ts`, `sdk/wren/gen/gen.test.ts`,
  `apps/atlas/*.test.ts`), and interactively in `agent-browser` against the
  production service-worker transpilation path (`python3 dev-server.py`) on both
  default Skia and `?renderer=dom` renderers with zero worker stalls and zero
  page errors (including multi-window drafts, pan/zoom, Find, Directions/route +
  Fit Route, Overview + Layers + Itinerary + Strip Ribbon dock toggles, and
  cross-process Mail `atlas-directions` preview with both Mail and Atlas running
  in separate app workers).
- **New worker bridges and runtime fixes:**
  - **Nested module workers under `sw.js` (`apps/atlas/`):** Migrates all six
    Atlas dedicated sub-workers (`route-worker.ts`, `street-worker.ts`,
    `places-worker.ts`, `businesses-worker.ts`, `history-worker.ts`,
    `topo-worker.ts`) from direct `new Worker(..., { type: "module" })` to
    `createModuleWorker` (`sdk/lib/workers.ts`), so nested workers spawned from
    inside the app worker use the Blob module-worker shim under `sw.js` while
    remaining direct module workers under Vite dev and Bun. `map-worker.ts` and
    `ribbon-worker.ts` run through the existing `painterWorker.*` bridge.
    `manifest.ts`'s `onRemove: removeStreetIndexes` stays on main when
    Add/Remove Programs uninstalls a disc and accesses the same origin OPFS.
  - **`WindowDocument` / `DocumentKind` support & multi-window disposal
    (`sdk/system/apps/internal/worker/app-worker.ts`, `app-worker-client.ts`,
    `app-worker-protocol.ts`):** `mountWorkerWindow` now detects
    `WindowDocument` instances (`sdk/lib/documents.ts`), constructs the worker
    `Window` with `{ frame, document: windowDoc }` before the `windows.mount`
    RPC so `DocumentKind.#attach` installs `documentWindowConfig`,
    `WindowHistory`, `WindowRevert`, and `document.share`, forwards the
    serialized `DocumentCfg` + `instanceKey` + `label`, configures
    `windowSystem(win).configure({ app, instanceKey })`, and re-syncs pre-mount
    history/revert state once `reply.ref` is assigned. Main also posts
    `window-disposed` when a mounted shadow window is disposed so multi-window
    document apps tear down their per-window worker resources (`DocumentKind`
    and `win.own` cleanups) on individual window close.
  - **Worker `wrenService` RPC bridge (`app-worker.ts`, `app-worker-client.ts`,
    `app-worker-protocol.ts`, `sdk/wren/gen/program.ts`):** Publishes worker
    `wrenService` method names in the `created` handshake and exposes a main
    proxy that forwards calls via `wren-service`, forwards `AbortSignal`
    cancellation via `__yoreAbortId` + `rpc-abort`, and preserves
    `YoreError.code` across the worker boundary (`reply.errorCode`). Removes the
    obsolete `sdk/wren/gen/program.ts` guard that rejected `worker:` manifests
    with a `wrenService`.
  - **Sync VFS `isEjectable` & worker `YoreLink` identity pubkey
    (`app-worker.ts`, `app-worker-protocol.ts`, `sdk/net/yorelink.ts`):** Adds
    `"isEjectable"` to `sync-vfs-bool` so `isEjectable` works synchronously in
    worker VFS callers (Atlas disc-status/eject), and updates `sdk/net/yorelink.ts`
    `connect()` to fall back to `identityWorkerTransport()?.currentIdentity()?.pubkey`
    so `.trip` YoreLink sharing inside a worker mints invites with the real
    signing pubkey.
  - **`ShadowTree` move-before-retire ordering (`sdk/gui/internal/shadow-tree.ts`):**
    Skips early `detachForDisposal` for any retired ancestor that still holds a
    surviving descendant moved by a `children` patch in the same batch (e.g.,
    `DockLayout` rebuilding split shells around a live `Canvas`). Preserves
    O(N) bulk disposal for unrescued subtrees (Glyphs) while ensuring renderers
    attach the moving subtree to its new parent before forgetting the retiring
    ancestor, preventing worker canvas surfaces from being torn down on dock
    panel toggles.
  - **Explicit `keys` allowlist on `pushHandler` & `MapCanvas` origin caching
    (`sdk/platform/keyboard.ts`, `app-worker.ts`, `apps/atlas/map-canvas.ts`):**
    Adds optional `keys?: readonly string[]` to `KeyboardRegistrationOptions` so
    `atlas-measure` and `atlas-callout` only claim `Escape` while their Atlas
    window is active, and caches `canvasEl.measure()` / overview drag origins
    across `pointermove` and wheel bursts to avoid per-event synchronous SAB
    round-trips.

### Remaining on #2703

None — all Stages 3–6 apps in #2703 now run in app workers by default.
