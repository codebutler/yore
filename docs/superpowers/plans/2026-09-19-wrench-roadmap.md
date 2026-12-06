# Wrench roadmap — shared infrastructure first, proven on existing apps

**Issue:** #2700
**Status:** draft, awaiting review
**Date:** 2026-09-19
**Sequencing decision (Eric, 2026-09-19):** build every reusable piece Wrench
needs as shared infrastructure, land each one by converting an app that
already exists, and only then start the Wrench app. Wrench becomes assembly of
parts that have already survived a real consumer and a reference-render diff.

Design detail lives in the three sibling plans; this file is only the order.

- [dock-layout.md](./2026-09-19-dock-layout.md) — `DockLayout`, `DocumentTabs`
- [wrench-visual-basic-app.md](./2026-09-19-wrench-visual-basic-app.md) — the app
- [wrench-vb6-parity.md](./2026-09-19-wrench-vb6-parity.md) — scope of record

## Rules for every infrastructure step

- One PR = the shared piece **plus** the existing app(s) converted onto it.
  Never an infra-only PR with no consumer.
- The converted app must look and behave the same at rest: reference render
  from `origin/main` on a second port, screenshots read and compared, before
  and after uploaded.
- The hand-rolled code it replaces is **deleted** in the same PR.
- New toolkit classes are named in `.claude/rules/gui-apps.md` in the same
  change; public signatures stay DOM-free.
- Steps are independent unless "needs" says otherwise — they can run in
  parallel worktrees.

## Track I — infrastructure

| # | Shared piece | Proven on (same PR) | Then adopted by | Needs |
|---|---|---|---|---|
| **I1a** (in progress) | **`CodeEditor` defaults** — CodeMirror re-vendor (`@codemirror/search`, `/autocomplete`, `/lint`); find/replace panel in OS chrome, bracket auto-close for every consumer; opt-in `.lineNumbers()`. [PR #1001](https://github.com/codebutler/pc/pull/1001) is open and unmerged, and it leaves I1b as a follow-up. This row is not done until that PR merges. (Indent/outdent already existed via `indentWithTab`.) | **Scribe** (gutter); Text + Spin get find/close-brackets for free | — | — |
| **I1b** | **`CodeEditor.completions(scope)` + `.diagnostics([...])`** — closed-value setters; diagnostics carry 1-based lines, the renderer converts and clamps. | **Scribe** — completion fed by its Dictionary (`App.`, stdlib classes); Run errors become gutter marks, reusing its existing Wren error parsing | — | I1a |
| **I2** | **Wren compile-only check** (spike, then helper in `js/wren/`): wrap source in an uncalled `Fn.new { … }` in a scratch VM. If the trick fails, record that and drop the row. | **Scribe** — syntax errors marked as you pause typing | droplets (pre-flight before register) | I1 |
| **I3** | **`Console` widget** — scrolling output + prompt line + history, the REPL pane as a widget. | **Scribe** REPL pane; **droplets'** console window (`js/scripting/droplets.ts`) | Wrench Immediate window | — |
| **I4** | **Scripting dictionary builder** hoisted from `js/apps/scribe/store.ts` to `js/scripting/` (pure move + tests). | **Scribe** | Wrench Object Browser | — |
| **I5** | **`DocumentTabs`** | **Terminal** tab bar (incl. cross-window tab adoption) | Wrench center well | — |
| **I6** | **`DockLayout` v1** + `DockPanelFrame` (tabs on top) | **Burst** — Properties + Layers panels (its tool palette became a third dock panel on 2026-09-22). **The only existing app that migrates** (the other panel apps are meant to stay simple and keep `SplitView`) | Wrench | — |
| **I8** | **`PropertyGrid`** | **Burst** Properties panel — replaces the hand-rolled rows in `panels.ts` (`colorInput`/`numberInput`/`sectionHead`) | Wrench Properties | I6 helps, not required |
| **I9** | **`ColorPicker`** popover (palette grid + theme tokens + hex). Closes CLAUDE.md's `<input type="color">` known gap. | All four current native-color users: **Burst** (`panels.ts`), **Page**, **Slide**, **Buzz** | Wrench color props + Color Palette panel | — |
| **I10** | **Body-sized window mount** (content-box `width`/`height`, or a `Window` content-size command) in `js/gui-app.ts` / `app-mount.ts`. | **Slide** Play mode — deletes its `+16` / `+44` magic numbers | Wrench run windows | — |
| **I11** | **DockLayout D1** (auto-hide, per-mode layouts) and **D2** (floating) | **Burst** | Wrench run-mode layout | I6 |
| **I12** | **SplitView / TabbedPane / ListDetail housekeeping** (self-grow, slot −1px baked in, **persisted visibility**, `TabbedPane` hosting panes, `ListDetail` defaults). This — not docking — is how the simple panel apps (Scribe, Spin, Viewer, Machines, Internals, Filer, Text…) get their fixes. | the 34 call sites, mechanically | — | — |
| **I13** | Small toolkit gap found by the parity pass: vertical `Slider` | first caller that needs it (Amp/Groove volume) | Wrench F3 | — |
| **I15** | **Print a widget subtree** on `sdk/platform/print.ts` | an existing app with something worth printing (Sheet or Calendar) | Wrench F13 | — |
| **I14** | **`DesignSurface`** — proven on **Slide first** (decided 2026-09-19): Slide's object select / move / resize / create leave the renderer-owned `sdk/platform/slide-surface.ts` and run on the toolkit widget; text runs, the paint layer, and play mode stay where they are. The subtree non-focusable modifier (`SemanticsState.inert`, `Widget.inert`) lands in this same PR, with Slide as its proving consumer. I13 is only the vertical Slider (Wave 3). **Own design note first** (the slide contract bundles all of these), then: geometry leaf + tests → widget + Slide author mode (conversion, parity, and deletion of the replaced author path in one PR) → reference-render parity across card/background layers, paint mode, and Play. | **Slide** | Wrench F1 | — |

`DesignSurface` is the largest Track I item and gates Wrench F1. It can run in
parallel with everything else in Wave 1.

## Track W — Wren runtime (unblocks the debugger, ends the freeze)

`vendor/wren/` builds from **`codebutler/wren`**, the source of record (same
rule as berrry-wine/executor: fixes go to the fork, `build.sh` pins an exact
fork commit, upstream is never contacted — `.claude/rules/wren.md`). W2 is the
first fork change (codebutler/wren#1).

| # | Piece | Proven on |
|---|---|---|
| **W0** | Run the Wren wasm under `bun test` (glue is `MODULARIZE`/ES6 with `FILESYSTEM=0` — likely only a loader shim). Unlocks executed tests for every Wren-side library (prelude, stdlib). | the existing `js/wren/stdlib/*.wren` get their first executed tests |
| **W1** | **Worker-hosted VM, one worker per VM.** `js/wren/` gains a worker backend behind the same `createVM` surface; host calls cross by message, blocking ones through the SAB/`Atomics.wait` pattern the WASI bridge already uses. Each VM owns its worker, so `Atomics.wait` inside a blocking host call waits only that VM. A looping script no longer freezes the desktop, and one VM's modal dialog no longer stalls any other VM. | **Scribe** (an infinite loop stays killable), then droplets, Slide |
| **W2** (PR open) | **Debug hook** in the fork: per-line callback (`wrenSetLineHook`; the interpreter loop is compiled twice, so no hook = the old loop), compiler-recorded local-name tables, fiber stack walk. A stop blocks the worker on `Atomics.wait` (W1); no ASYNCIFY needed. See `docs/wren-debugger.md`. | **Scribe** gets breakpoints, step, locals first |
| **W3** (PR open) | **Watchdog**: a page-side budget of compute without yielding → "Not Responding: End / Wait". End goes through the fork's interrupt hook (`wrenSetInterruptHook`, a safepoint every N loop iterations and calls, within noise) rather than W2's line hook (+62–107% if armed for every run). See `docs/wren-watchdog.md`. | Scribe, droplets (now on workers) |

W0 and W1 stand on their own merits and can start any time; W2 gates Wrench
F18; W3 rides on W2.

## Suggested order

**Start: I1** (decided 2026-09-19).

Wave 1 (parallel, no dependencies): **I1**, **I5**, **I6**, **I9**, **I10**, **I4**, **I14** (long pole — start its design note early)
Wave 2: **I2**, **I3**, **I8**, **I12**
Wave 3: **I11**, **I13**

After Wave 2, Scribe has proven Wrench's code half (completing/diagnosing
editor, console, object browser — on its existing SplitView layout) and Burst
has proven its design half's chrome (docked tool panels, property grid, color
picker). That is the proof.

## Track F — Wrench, after Waves 1–2

F4's Run is also gated on **W1** (one worker per VM). The code tab can be
built against I1; Run does not interpret on the UI thread.

Phases keep their numbers from the Wrench plan; what changes is how little
each one has to invent.

| Phase | Builds new | Assembles from Track I |
|---|---|---|
| F1 Designer skeleton | app spine, `form-model`, menubar | I14, I6, I5, I10 |
| F2 Properties | specs per control, model undo, type-to-edit | I8 |
| F3 Controls + Format | control modules, Format menu, Options | I9, I13 |
| F4 Code + Run | `prelude`, `runtime`, Object/Procedure dropdowns | I1, I10, W1 |
| F5 Depth + tools | events/methods, `MsgBox.show`, Watches (several APIs replaced by M1) | I1, I2, I3, I4 |
| F6 Menus · F7 Projects · F8 Containers + graphics · F10 Make App (F9 removed) | as planned | I11 for run-mode layout |
| F11 Shared handlers + run-time controls (no control arrays) · F17 Drag and drop (`draggable` + data-carrying `dragOver`/`drop`) · F19 Collaboration | as planned (redirected 2026-09-23) | — |
| F12 Libraries: `import` other projects, auto-discovered Toolbox packs, `wrench.*` verbs on the system's scripting (no groups/References/Components/Add-In Manager) | Wren module loader in pc's bridge (`vendor/wren/wren_host.c`) | — |
| F15 UserControls + Make Component from selection | as planned | — |
| F16 Reactive data binding (code + bindings, no Data control) + Document view (replaces OLE) | as planned | — |
| **M1** Runtime language API (§ Modernization), incl. M1.0 delete format migration, Bill Splitter sample | stdlib `Dialog`/`Date` additions | — |
| **M2** Per-form control names | — | — |
| **M3** Designer (M3a parallel-safe beside M1, M3b folded into M1 or after M2) | `CodeEditor.foldRanges` (CodeMirror re-vendor) + design-time hover | I1 |
| F13 Print | `PrintForm`, `Printer` | I15 |
| F14 MDI | **dropped** (Eric, 2026-09-22) | — |
| F18 Debugger | Debug menu, Locals, Call Stack | W2 (+W1) |

## Definition of done for Track I

Every row's proving app shipped on the shared piece with a clean
reference-render comparison; the replaced hand-rolled code is gone; four gates
green; one blog post per session in the same PR as that session's code.

## Modernization order (decided 2026-09-23)

Principle and details: [the Wrench plan § Modernization](./2026-09-19-wrench-visual-basic-app.md#modernization-m-phases-decided-2026-09-23).
Standing rules: no invisible form controls; no backwards compatibility (no
migration, no shims; old APIs are deleted and samples/help/tests rewritten).

1. **Now, in flight:** F6, F11, F17 (building their APIs in the target shape),
   F19 (#1084).
2. **F10 (Make App)** starts after F19 (#1084) merges. It moves `prelude.ts`,
   `runtime.ts`, `run-view.ts` and the control registry to
   `js/wrench-runtime/` — the very files M1 and M2 rewrite. **Recommendation:**
   if #1084 merges before F6/F11/F17 all land, run F10 then, so M1 edits the
   moved files; otherwise hold F10 until M2 has merged. Never run F10
   concurrently with M1 or M2.
3. **M1** after F6, F11 and F17 land (and F10, per step 2).
4. **M3a** may run beside M1.
5. **M2** after M1 (it rewrites the same prelude/runtime, and needs M1.8's
   `this`).
6. **M3b** folded into M1's PR, or after M2 (it shares `props.ts`,
   `form-model.ts`, `project-model.ts`, `runtime.ts` and `code-model.ts` with
   both).
7. **F12, F15, F16** after M2 (imports, components and bindings build on
   per-form names and the M1 API). Their place relative to the Coverage
   track is fixed in that plan's § 3 (F12 after C3 and C0; F15 after C1 and
   F12; F16 after C5a).
8. **Coverage track (G0–G8)** — [2026-09-23-wrench-coverage-track.md](./2026-09-23-wrench-coverage-track.md)
   (revised 2026-09-24 around the bindings generator): the generator and
   the stdlib services, widgets + the generic control host, the chrome/
   data/content annotation pass, the made-app contract, drawing v2, the
   visual kinds, services II, document apps — each proven on a rebuilt
   reference app, run **one phase at a time** in that plan's § 6 order,
   generator first. The C-phase rows in the files table below describe the
   superseded 2026-09-23 revision and are replaced when G0 is launched.

### Files each phase touches (for scheduling)

Paths are under `js/apps/wrench/` unless given in full.

| Phase | Touches | Overlaps |
|---|---|---|
| **M1** | `prelude.ts`, `object-model.ts`, `runtime.ts`, `run-bridge.ts`, `run-dialogs.ts`, `run-view.ts`, `test-run.ts`, `code-model.ts` (handler diagnostic), `form-model.ts` + `project-model.ts` (M1.0 deletes the upgrade paths; `items`/`text` shapes), `props.ts` (form `text`, list rows, `visual` check), `store.ts` (`visual` check only), `print-model.ts`, `print-view.ts`, `controls/{types,registry,button,label,checkbox,radio,groupbox,textbox,listbox,combobox,filelists,hslider,vslider,picturebox}.ts`; **deletes** `controls/{timer,common-dialog,component}.ts`; `samples/*.wrench` (all rewritten; Tip Calculator → Bill Splitter), `sample-catalog.ts`, `samples.test.ts`, the model/prelude/runtime tests, `help.md`; shared: `js/wren/stdlib/{dialog,time}.wren`, `js/wren/stdlib.ts`, Help ▸ Wren reference pages + `js/apps/help/wren-examples.test.ts`, `scripts/e2e/wrench-samples-smoke.mjs`; possibly a small `Input`/`TextArea` command in `sdk/gui` for M1.7's re-applied keys | F10 (moves prelude/runtime/run-view/registry) |
| **M2** | `prelude.ts`, `object-model.ts` (completion per form), `form-model.ts` (`NAME_RE`, `nextName`, reserved set), `project-model.ts`, `project-store.ts`, `store.ts`, `props.ts` (name validation), `runtime.ts`, `code-model.ts` (stub names), `project-properties-view.ts`, samples, `help.md`, F19's collaboration files (#1084: per-form name check) | M1 (all of it — run after), F10 |
| **M3a** | `view.ts` (Form Layout, Color Palette, Object Browser panels + toolbar), `code-view.ts` (Procedure View UI), `store.ts` (`debugKey` only), `object-browser.ts` (deleted), `options-view.ts`, `settings.ts`, `sdk/gui/widgets/code-editor.ts` + `sdk/platform/code-editor.ts` (`foldRanges`, design-time hover), `vendor/codemirror/`, `help.md`, `.claude/rules/gui-apps.md` | M1 and M2 only in `store.ts` (`debugKey` vs. their regions) and `help.md` — safe in parallel |
| **M3b** | `props.ts` (enum labels, window switches, StartUpPosition), `form-model.ts`, `project-model.ts`, `form-chrome.ts`, `runtime.ts` (Remember position at mount), `controls/{types,flowboxes,picturebox,shapes}.ts` (enum labels), `code-model.ts` (delete `sliceProcedure`/`spliceProcedure`) | M1 and M2 (same model files) — fold into M1, or run after M2 |
| **C0** made-app contract | `js/app-registry.ts` (`registerDynamicApp` fields), `js/scripting/{droplets,droplet-manifest}.ts`, `js/wrench-runtime/{made-app,project-model,runtime,prelude}.ts`, `model/{form,library}.ts`, `js/wren/stdlib/tray{,.host}.ts`, `project-properties-view.ts`, `make-app-view.ts` | C4, C8 (same manifest/made-app files — sequence) |
| **C1** chrome controls | `js/wrench-runtime/controls/{toolbar,toolbutton,separator,statusbar,splitview,sidebar,tabs,segmented,searchfield,panel,notice,badge}.ts`, `controls/{registry,types}.ts`, `layout.ts`, `js/apps/toolbar-rule.test.ts` | C5 (`controls/types.ts` container options) |
| **C3** drawing v2 | `vendor/wren/wren_host.c` (local host calls), `js/wren/{index,types,vm-worker,worker-backend}.ts`, `js/wrench-runtime/{scene-builder,scene-decoder,control-host,run-view}.ts`, `controls/{canvas,picturebox,drawing}.ts`, `model/draw.ts` | C4 (consumer), C5 (`control-host.ts`), F12 (`wren_host.c`) |
| **C4** visual kinds | `js/wrench-runtime/{layer-run,made-app,project-model}.ts`, `model/layer.ts`, `js/scripting/droplets.ts`, `js/app-registry.ts`, `js/apps/wrench/{view,index,new-project,new-project-view,project-properties-view}.ts` | C0, C8 (made-app/project-model) |
| **C5** data + content controls | `js/wrench-runtime/controls/{tree,table,listview,icongrid,htmlview,webview,codeeditor,console,mediaplayer,cardtable,lcd,character}.ts`, `model/values.ts`, `control-host.ts` | C1, C3 (`control-host.ts`) |
| **C6** services I | `js/wren/stdlib/{identity,net,markdown,archive,image,storage,notify}{,.host}.ts`, `clipboard*`, `vfs*`, `services.ts`, `stdlib.ts`, `js/scripting/permissions.ts` | none (stdlib tree only) |
| **C7** YoreNet | `js/wren/stdlib/{net,room,presence,nostr,post}{,.host}.ts`, `runtime.ts` (room sweep, one hook) | C6 (`net.ts`), C9 (the sweep line) |
| **C8** documents | `js/wrench-runtime/{made-app,runtime,project-model}.ts`, `model/{document,form}.ts`, `controls/{richtext,sheet,slide,vector,pixeleditor,artboard}.ts`, `js/yorelink/program-share.ts`, `project-properties-view.ts`, `.claude/rules/document-windows.md` | C0, C4 (made-app/project-model) |
| **C9** audio/MIDI/speech | `js/wren/stdlib/{audio,midi,speech}{,.host}.ts`, `runtime.ts` (audio sweep, one hook) | C7 (the sweep line) |
| **C10** system prefs | `js/wren/stdlib/system{,.host}.ts`, `js/settings/*.ts` (hoisted panel seams) | none |
