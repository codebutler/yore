# Wrench rebuilt on `world`: a proposal

**Status:** proposal, awaiting Eric's review. Nothing here is built; the
engine recommendation in § 3 is conditional on the P0 spike in § 10.
**Date:** 2026-09-25
**Branch of record:** `wrench-integration` at `d2dcccf80` (after the tree
reorg: programs live under `apps/`, the Wren runtime under `sdk/wren/`).
**Source of the concept:** Eric's `world` ("Live Wren Platform",
`https://github.com/codebutler/world`, local checkout `/Users/eric/Code/world`,
622 commits to 2026-09-19). Section numbers written `HANDOFF § n` refer to
its `HANDOFF.md`; `V3 § n` to its `IDE-V3-DESIGN.md`.
**Companions:** [the Wrench plan](./2026-09-19-wrench-visual-basic-app.md),
[the Coverage track](./2026-09-23-wrench-coverage-track.md),
[the bindings generator](./2026-09-23-wren-bindings-generation.md),
[retro-future ideas](./2026-09-25-wrench-retrofuture-ideas.md) § 6 (the
survey of `world` this grew from).

Mockups are under `docs/superpowers/plans/assets/wrench-world-rebuild/`;
each is the real running desktop with only the proposed UI injected over it.

## 0. Summary

Wrench today is a form designer over a YAML project file: forms are records,
code is one Wren text per form, and a program runs when you press Start and
stops when you press End. This proposal rebuilds it on `world`'s model:

- **A project is a world**: a stack of layers — `base` (Wren core + the
  generated system library), `ui` (the generated toolkit controls), `ide`
  (Wrench's own tools) and `app` (yours) — merged into one live object graph
  (HANDOFF § 7). The file you save is the `app` layer; the other three come
  from the tree.
- **The running objects are the source of truth** (HANDOFF § 2.1). A form is
  an instance; its controls are instances; its behaviour is methods on its
  class. Disk is a serialisation, written by autosave into one VFS bundle,
  whose versions the VFS already keeps.
- **There is no Start and no End.** The program is always running; design
  mode is an event interceptor in front of the form's own handlers
  (HANDOFF § 2.4). Edit and Continue stops being a feature because there is
  nothing to continue from.
- **The IDE is in the image** (HANDOFF § 2.5). The World tree, Properties,
  the class tab, History, Output and the Workspace are Wren objects in the
  read-only `ide` layer, composed from `ui` widgets. Editing one of them
  from inside Wrench creates a visible, revertible copy-on-write override
  in your app layer (HANDOFF § 7.6).
- **Every change is data** (HANDOFF § 8.8): the audit log carries an inverse
  for each mutation, so History survives a reload, undo can be scoped to a
  layer, and a collaborator's or an agent's changes are attributable and
  reversible.
- **Ship = the same stack without `ide`** (HANDOFF § 7.2a). Make App writes
  the bundle; a made app runs `base + ui + app`; **Open in Wrench** on a
  running made app pushes the `ide` layer onto its stack.
- **The system cannot be bricked** (HANDOFF § 2.8, § 11.9): a control whose
  handler throws shows an error placeholder and the rest of the form keeps
  working; a save that does not parse is refused; safe mode boots without
  your overrides.

The engine stays the vendored C Wren fork, in a worker, with three additions
to the fork (§ 3); the alternative, porting `world`'s TypeScript interpreter,
is compared and not recommended. § 4 lists the Wrench decisions this
reverses, one per line, so each can be vetoed on its own.

## 1. Why pc is a better host for this than `world` was

`world` proved the model: 43k lines of TypeScript, 1430 passing non-visual
tests, three bootstrapped layers, eleven dockable tools written in Wren,
copy-on-write overrides, undo that survives a restart, paused fibers that
survive a restart, an MCP surface for agents. It also paid two costs that pc
does not have to pay:

- **Immediate-mode rendering.** `world` draws with Dear ImGui through
  `bun:ffi`, so every IDE panel is a Wren `drawSelf(ctx)` that runs every
  frame (V3 § 4), and the spec worries about hot panels being promoted back
  to TypeScript. pc's toolkit is retained: a Wren-written Properties window
  composes `PropertyGrid` once and binds; nothing runs per frame.
- **A hand-written widget layer.** `world`'s `ui` layer is 72 classes in
  YAML, one per ImGui control (`worlds/ui/classes/`). pc generates its
  control classes from the toolkit's TypeScript (`@wren-control`, G1), so
  the `ui` layer is a build output, and every widget the toolkit gains is a
  control the image gains.

And pc has three things `world` never had: a filesystem that keeps versions,
a network of people (YoreNet, YoreLink, Neighbors) and a desktop full of
programs the image can reach through the generated system library. The
rebuild is `world`'s model minus its two costs plus those three organs.

`world` is also explicitly not a browser program (HANDOFF § 4). Its
interpreter runs on Bun; its renderer is native. What carries over is the
model and the specs, not the process.

## 2. The model, in pc's terms

### 2.1 Layers

```
        ┌───────────────────────────┐
        │  app   (writable)         │  /Home/Documents/Wrench/Bills.world
        ├───────────────────────────┤
        │  ide   (read-only)        │  apps/wrench/worlds/ide/   (Wren, committed)
        ├───────────────────────────┤
        │  ui    (read-only)        │  generated from sdk/gui (@wren-control)
        ├───────────────────────────┤
        │  base  (read-only)        │  Wren core + generated system/std library
        └───────────────────────────┘
                     ↓ merge
             one live object graph, in one worker VM
```

- **`base`** is what a Wren program can already import today: the core
  classes and every `@wren-service` module the generator emits. It is not a
  file; it is the tree.
- **`ui`** is the generator's `@wren-control` output: `Button`, `Label`,
  `Row`, `Column`, `DataTable`, `Tree`, `CodeEditor`, `Canvas` … as Wren
  classes over toolkit widgets. Also generated: `Binding`, `Computed`,
  `Signal` (bindings plan § 9, option C) and the non-visual classes the tray
  shows (`Timer`, `Record`, `Room`).
- **`ide`** is Wrench's tools as Wren classes and instances, committed as
  YAML under `apps/wrench/worlds/ide/` (§ 6). Read-only in a user's
  stack; writable when Wrench itself is being developed (HANDOFF § 7.10).
- **`app`** is the user's project: one bundle file in the VFS (§ 2.5).

Merge rules are `world`'s (HANDOFF § 7.4): a new class is added; a class
redefinition shadows with a load-time warning; an `extends-class` file
merges methods into a lower class; instances, prototypes and bindings are
additive under namespaced ids. Runtime layer push and unload are what
**Open in Wrench** and **Make App** are made of (§ 7).

### 2.2 Identity

`world`'s two rules, unchanged and non-negotiable (HANDOFF § 7.5):

- Every instance id is `{layer}:{localId}` — `bills:main`, `bills:addItem`,
  `ide:properties`. A control's id today (`c_9f2`) becomes `bills:c_9f2`.
- Classes are referenced by name and resolved through the stack; the highest
  layer wins. That is what lets an app subclass an `ide` class and survive
  Wrench updating.

Well-known singletons get stable, hand-chosen ids (`ide:world-tree`,
`ide:properties`, `ide:workspace`) so overrides and references survive a
rebuilt `ide` layer.

### 2.3 Ownership, copy-on-write, and the badge

A mutation lands in the topmost writable layer that owns the entity; a
mutation to something a read-only layer owns creates a **copy-on-write
override** in the app layer (HANDOFF § 7.6). Overrides are stored in the
bundle under `overrides:` keyed by the overridden identity, reapplied on top
of whatever the lower layer has become, and **always visible**: the World
tree lists them under the layer, every tab header says where an edit will
land (V3 § 3.3), and each override has a one-click **Revert to ide**.

The edit-context header is a rule every tab follows:

| Context | Header |
|---|---|
| Direct | `BillSplitter › addItem_Click — editing bills` |
| Override | `Properties › layout — overrides ide ◇` (amber) |
| Sandbox | `… — sandbox butler-3f9a` (tinted tab) |
| Read-only | `Button — read-only (ui)` (Save disabled) |
| Shadowed | `… ⤴ overridden by sandbox-…` |

### 2.4 The mutation substrate, honestly

`world` has one reactive substrate: every slot write fires a mutation event,
and the renderer, the audit log and bindings all subscribe to it
(HANDOFF § 2.2). pc has two things that need to be one:

- **Wren-side state** (a form's fields, a `Record`'s rows) lives in the VM.
  Observing writes needs a **field-write hook** in the fork, the same
  compile-twice pattern as the line hook, so a VM with no hook pays nothing
  (`docs/wren-debugger.md` § "No hook, no cost"). This is P0 (§ 10).
- **Widget state** (`button.text`, `slider.value`) lives on the page as
  retained toolkit state and is already observable; the generator's
  option C makes each property a Signal-backed read/write pair.

A `Binding` object bridges the two: source object + slot, target object +
slot, optional transform, serialised in the bundle, shown as a chain glyph
in Properties, registered centrally for cleanup and cycle detection
(HANDOFF § 8.7). The audit log subscribes to both sides. The doc does not
claim "one substrate" until P0 proves the hook; until then it is two
substrates and one bridge.

### 2.5 Persistence: the bundle, autosave, versions

One project stays one file, which keeps the document-window machinery
(one window per inode, drafts, recents, rename-follow) as it is:

- `/Home/Documents/Wrench/<Name>.world` — a YAML bundle in `world`'s
  single-file shape (`worlds/examples/*.world.yaml`): `world:` metadata,
  `classes:` (methods as `|` blocks, one per method), `instances:` (fields
  by declaring class, `$ref` links), `prototypes:`, `bindings:`,
  `overrides:`, `extensions:`. Sparse (defaults omitted) and canonical
  (byte-stable), which is what #1125 already built the writer discipline
  for.
- **Autosave** on a short debounce after any mutation; there is no Save
  command for the app layer. **VFS version history is the snapshot store**
  — `world`'s periodic JSON snapshots (HANDOFF § 11.6) are not needed,
  because every autosave that changes content is a version, retained by
  the VFS's time-bucketed policy.
- **The audit log** lives in the bundle under `audit:` with a hard bound
  (see § 5); `world`'s unbounded `worlds/ide/audit/` reached 445 MB.
- **Paused fibers are not persisted** in v1 (§ 3.3).

### 2.6 Forms, controls, code

- A **form** is an instance of a user class `BillSplitter is Form`, where
  `Form is Window` (already decided). Its controls are child instances of
  `ui` classes, reached as members (`this.addItem`) exactly as today (M2's
  per-form names hold).
- **Prototypes** (HANDOFF § 8.4) replace "a control's default props": the
  Toolbox drops a clone of the prototype `ui:button-proto`; a project can
  keep its own prototypes ("my standard OK button") in the World tree.
- **Code is methods on the form's class**, stored one method per entry.
  The **Full Module** projection renders the class as one Wren text for
  reading and editing (§ 4 explains why this reverses a decision, and what
  the projection must do).
- **Handlers** stay methods reached by name (`addItem_Click`, F11's
  `handlers:Click`), plus closures at run time. `world`'s persisted
  `MessageSend` objects (receiver, selector, args) are not adopted: a
  method-by-name is already a persistable shape in Wrench, and the Events
  category in Properties already edits it.
- **`show()` becomes `visible`.** A form is an instance that persists, so
  the VB6 `load → show → unload` cycle has no referent. `visible` is a slot
  (`world` V3 § 6); `Form_Load` runs once when the instance is created and
  `Form_Wake` when a saved world reopens. `showDialog` stays as a call that
  waits.

## 3. Engine: keep the C fork, or port `world`'s interpreter?

### 3.1 What each has today

| Need | C Wren fork (`codebutler/wren` at `fc78a66f`, in a worker) | `world`'s TypeScript interpreter |
|---|---|---|
| Language conformance | the reference implementation | 681 / 802 upstream tests, 97 tracked gaps (`docs/plans/completion-ledger.md`); strings are UTF-16-backed, module environments incomplete |
| Speed | bytecode VM in wasm | tree-walking evaluator; `world` runs its whole UI in it every frame and reserves "profile-then-promote" to TypeScript for hot paths (V3 § 4) |
| Where it runs | one VM per worker (W1), main thread never blocks | Bun process; `async/await` evaluator with `node:async_hooks` context (`src/interpreter/context.ts`) — no worker equivalent |
| Method hot swap | **have**: `wrenReplaceMethods` (`vendor/wren/wren_host.c:204`), used by Edit and Continue | have: `src/runtime/hotswap.ts` |
| Line hook, stepping, frames, locals, evaluate in frame | **have**: `wrenSetLineHook`, `wrenGetStackFrame*`, `wrenEvaluateInFrame`, `wrenInterpretInHook` (W2/F18) | have |
| Read an instance's fields by name | **have**: `wrenGetInstanceFieldCount/Field` (F18) | have (`Mirror`) |
| Field-write events (the mutation substrate) | **fork work**: a `wrenSetFieldHook`, compile-twice like the line hook | have: every slot write dispatches |
| Instantiate without running a constructor; set a field by name | **fork work**: `wrenNewInstance(class)`, `wrenSetInstanceField` — needed to restore a saved world | have |
| Class shape migration (a class gains a field while instances exist) | **host work** over the two above: re-instantiate and copy fields | have (`migration.ts`) |
| Persisted paused fibers | **impossible without frame reification**; `world`'s hybrid replay (HANDOFF § 8.6a) needs a generator-shaped evaluator | have |
| Watchdog / interrupt | **have**: `wrenSetInterruptHook` (W3) | have (in-process) |
| Reaching the desktop | **have**: every generated binding, through `Caller` | port every host module (`src/host/`: filesystem, http, crypto on `node:`) |

`world`'s coupling to its process is not a footnote: 12 files import
`node:fs`, 16 `node:path`, 7 `node:crypto`, 11 `bun:ffi` (the renderer),
and the interpreter's execution context is `node:async_hooks`. The
interpreter (9.1k lines) and runtime (10.7k) are the portable core; the
renderer (11k), host modules (4.8k) and MCP server (3k) are not.

### 3.2 Recommendation: the C fork, conditional on P0

Keep the vendored C VM. Add three primitives to the fork, fork-first
(`.claude/rules/wren.md`), each with a `bun test` on the real wasm:

1. **`wrenSetFieldHook`** — fires on every instance field store with the
   instance, the field index and the old value, in the hooked interpreter
   loop only. This is the mutation substrate for Wren-side state.
2. **`wrenNewInstance(class)`** — allocate an instance without running
   `construct`; plus **`wrenSetInstanceField`** by index (names come from
   the existing field tables). This is how a saved world is restored.
3. **A class-shape migration recipe in the host**: when a hot swap adds or
   removes a field, walk the registry of persisted instances of that class,
   allocate new ones with (2), copy fields by name, and rebind references.
   Not a fork primitive; it depends on (2).

Why this way round: the project's rules (one engine, the fork is the source
of record, generic fixes go up) and the two costs above. What it gives up,
stated plainly: **paused fibers do not survive a reload**; a program that
was mid-`Dialog.prompt` when the browser closed reopens with that fiber
gone and its form intact. `world`'s replay trick depends on an evaluator
that can be rebuilt and driven step by step; a bytecode VM cannot do that
without frame reification, which is a later fork project or never.

**If P0 fails** — the hook costs more than a few percent on the hooked loop,
or restore-without-constructor cannot be made sound — this recommendation
flips to porting `world`'s interpreter into a worker, and the doc should be
read with § 3.1's right-hand column as the plan. That would be a second
Wren in the tree, and the conformance gap would have to be closed to the
reference before Wrench users see it.

### 3.3 Not both

A hybrid (`world`'s interpreter for the image, the C VM for programs) was
considered and rejected: the image *is* the program.

## 4. Decisions this reverses, and decisions that hold

Each reversal is listed so it can be vetoed alone.

**Reversed**

1. **"One real Wren text per form" → methods as objects, with a text
   projection.** The founding plan chose text over a handler dictionary
   because a helper had to be callable by bare name and Full Module view had
   to be real; the blog post recorded that the defect in the first draft was
   *regex*, not text. `world` stores one method per entry and renders the
   class. This proposal does the same: the **Full Module** view is a
   projection of the class's methods into one text, editable, parsed back
   into methods by the existing tokenizer/outline (`sdk/wren/runtime/code-model.ts` already
   splits a class into members). The projection must be bidirectional
   (edit anywhere in the text, land in the right method), keep line
   attribution for errors and breakpoints, and be what the language
   service's `units` see. This is the hardest part of the code half.
2. **Start / End / Restart → a Design/Run toggle.** The program runs from
   the moment its world loads. The status bar's one control flips
   `DesignState.active`; design mode is an interceptor in front of the
   form's own event dispatch (HANDOFF § 2.4). Edit and Continue, the
   "Apply Code Changes" button, the swap plan (`sdk/wren/runtime/edit-continue.ts`) and
   draft recovery are subsumed. The debugger's status line reads
   *Designing* / *Running* / *Paused at …*.
3. **`show()` / `load()` / `close()` → a `visible` slot on a persistent
   instance**, with `Form_Load` once at creation and `Form_Wake` on reopen
   (§ 2.6). `showDialog` stays.
4. **A project file of records → a world bundle.** Still one file, still
   YAML, still sparse and canonical; the schema is `world`'s (§ 2.5).
   `sdk/wren/runtime/project-yaml.ts` is rewritten, not extended. No migration (no
   back-compat).
5. **The IDE is TypeScript → the IDE is Wren in the `ide` layer**, over
   TypeScript widgets (§ 6).

**Held**

- One file per project; Make App writes a snapshot (now: a bundle of the
  app layer with its overrides); `madeFrom` stays.
- No invisible controls on a form. Non-visual things (Timer, Record, Room,
  Signal) are instances in the app layer listed in the World tree — which
  is what the tray was, generalised. They never sit on the surface.
- The designer references objects, never code: Properties edits slots,
  Events picks methods by name, bindings are `Binding` objects.
- Every Wren class the user can touch is generated from TypeScript (`base`,
  `ui`); the only hand-written Wren is `ide`, which is an app.
- Per-axis sizing, Row/Column, styled runs, theme tokens, Krypton, the
  toolbar rule, samples in New Project, no back-compat.
- The worker VM, the watchdog, the debugger.

## 5. History is the audit log

Every mutation — slot set, method update, class add, instance create or
destroy, binding add or remove, override create or revert — is an audit
entry with a timestamp, a subject, a forward operation, an **inverse**, and
a **source**: `you`, a peer's name, `binding`, `butler`, `system`
(HANDOFF § 8.8). The History panel is a view over it, and gains:

- **Durability.** Undo works after a reload, because the inverse is data in
  the bundle, not a closure in a live process. History shows a *Reopened*
  divider where the session boundary was.
- **Scope.** *Undo in: bills · ide overrides · everything* (HANDOFF § 7.11).
  "Undo my last change to the app but keep my Properties tweak" is a
  dropdown, not a mental exercise.
- **Attribution.** A peer's change (§ 8) and an agent's change (§ 9) are
  rows with their name; *Undo Eric's last three* is a selection.
- **A bound.** The log keeps the last N entries and compacts older ones to
  a checkpoint; older history is the VFS's versions. `world`'s
  `worlds/ide/audit/` hit 445 MB with no bound; the bound is not optional.

The window-level `History` panel (`sdk/system/documents/internal/document-history.ts`) already renders
a labelled timeline; the audit log is its new engine, the way F19 swapped a
Y-backed one in.

## 6. The IDE in the image

Wrench's tools become Wren classes in the `ide` layer, each a form built
from `ui` widgets, each with a stable instance id. The heavy widgets stay
TypeScript in `ui`; the panels that compose them are Wren.

| Tool | Class in `ide` | Built from | Replaces |
|---|---|---|---|
| World tree | `WorldTree` | `Tree` | Project + Outline panels (V3 § 7.1): layers → classes / instances / bindings / overrides; ● marks the writable layer; filter field |
| Properties | `Properties` | `PropertyGrid` | today's Properties; header `class: BillSplitter#bills:main · editing bills`; a chain glyph on bound slots; **Revert to ide** on overrides |
| Class tab | `ClassTab` | `SplitView` + `SelectList` + `CodeEditor` | the Code tab: method list left, one method's source right, References below, **Full Module** projection toggle |
| Form tab | `FormTab` | `DesignSurface` | the Design tab, over the *live* form |
| Bindings | `Bindings` | `DataTable` | new: every `Binding` with source, target, transform, last value |
| History | `History` | `HistoryPanel` | History, over the audit log (§ 5) |
| Output | `Output` | `Console` | Output |
| Workspace | `Workspace` | `Console` (prompt) | the Immediate window; `this`-bound evaluation on any selected instance |
| Debugger | `Debugger` | existing debug widgets | Locals / Call Stack / Watches |
| Toolbox | `Toolbox` | `ToolPalette` | Toolbox; drops prototypes |

Consequences worth stating:

- **Editable via itself.** Open the World tree, expand `ide`, open
  `Properties`, change its layout method, and the Properties panel
  re-composes on the next mutation. The change is an override in your app
  (amber ◇), revertible, and it travels with your project — each project
  carries its own IDE tweaks, which is `world`'s "dock layout lives in the
  world" (V3 § 7.11) generalised.
- **The dock layout is world state**: `ide:workspace` holds the `DockLayout`
  arrangement, so it is per project, undoable and shareable.
- **`ide` is developed like any app** (HANDOFF § 7.10): load it as the
  writable layer over `base + ui`, edit, and commit the YAML. Wrench's own
  development becomes a Wrench session.
- The toolkit widgets keep their TypeScript first consumers; nothing here
  adds a widget without one.

## 7. Run, ship, open

- **Design/Run** is one toggle in the status bar (V3 § 5). Design: clicks
  select and drag, the grid and handles show, the Toolbox drops. Run: the
  same widgets fire the same handlers. The IDE chrome is interactive in both.
- **Run standalone** is a command: the form pops out as a plain desktop
  window with no chrome, for "what does it look like to someone else".
- **Make App** writes the bundle to the Droplets folder as today; the made
  app boots `base + ui + app` in its own worker. The Make App sheet shows
  the stack, with `ide` unchecked.
- **Open in Wrench** on a running made app pushes `ide` onto its stack and
  opens the Wrench window around the running program (`world.layers.push`,
  HANDOFF § 7.4). This is the first-pass ideation's "Take It Apart", and
  here it is a layer operation rather than a feature.
- **Safe mode** boots a world without the app layer's overrides, with
  autosave and agents off (HANDOFF § 7.2b, § 11.9), and lists the overrides
  it left off so they can be re-enabled one at a time.
- **Unbrickable**: a control whose handler throws is replaced by a compact
  error placeholder naming the method; siblings keep working; the entry
  lands in Output with a link to the method; a save whose method does not
  parse is refused with the error in place (HANDOFF § 11.9).

## 8. Collaboration

F19's Y.Doc is already keyed the way the world is: forms and modules by id,
one key per field, code as text. The rebuild re-keys it as
`layer / class / method` and `layer / instance / slot`, which is finer and
merges better (a method edit no longer collides with another method's).

One new shape, flagged as speculative: **a layer per person**. A YoreLink
peer's edits land in a writable layer of their own above the host's app
layer; the host sees `eric` in the World tree with its changes, and can
**merge** it into the app layer or keep it. `world`'s sandbox option A
(`DESIGN-NOTES.md` § #24) is this exact overlay for agents; people are the
same case. Whether the default should be shared-layer (today's behaviour)
or layer-per-person is an open question (§ 11).

## 9. Agents

`world`'s thesis (HANDOFF § 2.6): agents get the same primitives as people —
read a class, write a method, inspect an instance, evaluate — and every
action goes through the same audit log. In pc that is Butler, the local
model, and the boundary drawn in the first-pass ideation still holds: the
feature is **audit and sandbox**, not code written on the user's behalf.

- Butler's changes land in a **sandbox layer** with a tinted tab and
  `butler` as the audit source; the user sees **Accept** (merge into the
  app layer) or **Discard** (drop the layer) with the diff in History.
- A made app can publish its own tools (`world` § 16.5 `Tools.define`),
  which in pc is the `Verbs` class on the system scripting mechanism (G3),
  now with per-session attribution in the audit log.

## 10. Phases

XL: its own track, alongside the Coverage track, sequenced after G1 (the
`ui` layer is G1's output). Sizes are the Coverage track's (S one PR,
M two–three, L four+).

| # | Phase | Delivers | First consumer / proof | Size |
|---|---|---|---|---|
| **P0** | Fork spike, go/no-go | `wrenSetFieldHook`, `wrenNewInstance`, `wrenSetInstanceField` in `codebutler/wren`; a `bun test` that serialises an object graph from a running VM, disposes it, restores it into a fresh VM and re-runs a method; hook cost measured with `scripts/bench-wren-hook.mjs` | the fork's test suite + one pc test | M |
| **P1** | The image runtime | `sdk/wren/world/`: layers, namespaced ids, merge (new/shadow/extend), CoW overrides, the audit log with inverses and bound, autosave to a VFS bundle, restore, safe mode | Scribe gains "Save as world" for a script's objects (a small real consumer before Wrench) | L |
| **P2** | `ui`, forms as instances, the interceptor | generated `ui` layer; `Binding`/`Computed` as persisted objects; prototypes; `DesignSurface` as an interceptor over the live form; Properties over slots; `visible`, `Form_Load`/`Form_Wake` | Wrench's Hello and Stopwatch samples as worlds, designed and run with no Start button | L |
| **P3** | The `ide` layer | the tools in § 6 as Wren classes; edit-context headers; the Full Module projection over methods; the language service over method units; dock layout as world state; editing `ide` from inside Wrench with visible overrides | every existing sample rebuilt as a world; Wrench's own `ide` layer developed in Wrench | L |
| **P4** | Ship and open | Make App as a stack; Open in Wrench as a layer push; Run standalone; error placeholders; safe mode UI | Bill Splitter made, opened, taken apart | M |
| **P5** | People and agents | Y.Doc re-keyed to the world; per-person layers (if chosen); Butler sandbox layer with Accept/Discard; verbs with attribution | a two-peer run on a preview deploy | L |
| **P6** | Samples, Help, New Project | every sample as a world with its moment; Help rewritten; the New Project dialog offers worlds | — | M |

P0 is the only phase that can fail, and it is first.

## 11. Open questions for Eric

1. **P0's bar.** What hook cost is acceptable on the hooked loop — the line
   hook's measured overhead is the reference — and is "fibers do not survive
   a reload" an acceptable v1 loss?
2. **The text projection.** Is a bidirectional Full Module view over
   method objects the right answer, or should the class tab's
   method-at-a-time editor be the only editor, with Full Module read-only?
3. **Per-person layers** in YoreLink, or the shared app layer with
   attribution only?
4. **`ide` in Wren from day one**, or P3 first ships the tools in TypeScript
   with the `ide` layer holding only their state, and moves composition
   into Wren tool by tool? (The former is `world`'s V3 lesson — the IDE
   conflated with its host until it was in the world; the latter is safer.)
5. **Prototypes as the default mechanism** (drop a clone of `ui:button-proto`)
   or keep class defaults and add prototypes later?

## 12. What Wrench keeps, retargets, deletes

| Keeps as is | Retargets | Deletes |
|---|---|---|
| `DesignSurface`, `PropertyGrid`, `DockLayout`, `DocumentTabs`, `CodeEditor`, `Tree`, `Console`, `HistoryPanel`, `ToolPalette` | the language service (units = methods and the projection), `code-model.ts` (projection, not store), F19's binding (re-keyed), Make App (bundle), `document-history` (audit engine), the debugger client, samples, Help | `sdk/wren/runtime/project-yaml.ts` (rewritten), `edit-continue.ts`, draft recovery, Start/End/Restart and the run-state machine, `show()`/`load()`/`close()` lifecycle, the Project and Outline panels (folded into the World tree) |

## Mockups

| # | Image | Shows |
|---|---|---|
| 1 | `01-world-tree.png` | the World tree with `base / ui / ide / bills ●`, classes, instances, an override under `bills` |
| 2 | `02-live-form.png` | the Bill Splitter form live under grid and handles; the status bar's Design/Run toggle where Start/End were; Properties header `editing bills` |
| 3 | `03-override-badge.png` | the `ide` Properties class open in a tab with the amber `overrides ide ◇` header, and the Properties panel restyled by the edit |
| 4 | `04-history-audit.png` | History as the audit log: rows by source (you / Eric / binding / butler), a *Reopened* divider, the *Undo in:* scope picker |
| 5 | `05-class-tab.png` | the class tab: method list, one method's source, References, the Full Module projection toggle |
| 6 | `06-make-app-stack.png` | the Make App sheet as a layer stack with `ide` unchecked |
| 7 | `07-open-in-wrench.png` | a running made app gaining the `ide` layer: the Wrench chrome appearing around it |
| 8 | `08-safe-mode.png` | the safe-mode boot banner listing the three overrides left off |
| 9 | `09-error-placeholder.png` | a control replaced by an error placeholder, the form still live, the Output row with a Fix link |
| 10 | `10-layers-as-people.png` | the World tree with `eric` as a layer above `bills`, and **Merge eric's layer** |
| 11 | `11-butler-sandbox.png` | a tinted sandbox tab from Butler with Accept / Discard and its audit rows |

![World tree](./assets/wrench-world-rebuild/01-world-tree.png)

![Live form with the Design/Run toggle](./assets/wrench-world-rebuild/02-live-form.png)

![Override badge](./assets/wrench-world-rebuild/03-override-badge.png)

![History as the audit log](./assets/wrench-world-rebuild/04-history-audit.png)

![Class tab](./assets/wrench-world-rebuild/05-class-tab.png)

![Make App as a layer stack](./assets/wrench-world-rebuild/06-make-app-stack.png)

![Open in Wrench](./assets/wrench-world-rebuild/07-open-in-wrench.png)

![Safe mode](./assets/wrench-world-rebuild/08-safe-mode.png)

![Error placeholder](./assets/wrench-world-rebuild/09-error-placeholder.png)

![Layers as people](./assets/wrench-world-rebuild/10-layers-as-people.png)

![Butler sandbox](./assets/wrench-world-rebuild/11-butler-sandbox.png)
