# Wrench — the Coverage track

**Status:** plan, awaiting Eric's review. Nothing is built by this document.
**Date:** 2026-09-23
**Branch of record:** `wrench-integration` at `cd6770f1e` (#1104) plus the
open PRs #1106–#1109 and the local `wrench-m2-per-form-names` branch (M2 +
M3b; not on origin yet).
**Supersedes for scheduling:** the gap analysis
[2026-09-23-wrench-app-coverage-gaps.md](./2026-09-23-wrench-app-coverage-gaps.md)
(which ranks but does not schedule) and bindings phase 4 in
[2026-09-23-wren-bindings-generation.md](./2026-09-23-wren-bindings-generation.md).

> **For agentic workers:** this is a track plan. Each C-phase gets its own
> executable plan (`docs/superpowers/plans/<date>-wrench-<phase>.md`, written
> with `superpowers:writing-plans`) when it is launched; the orchestrator
> schedules phases from § Schedule and the per-phase file lists.

Principles in force (Eric's decisions, restated so every phase is checked
against them): no VB6 nostalgia; no invisible form controls (non-visual
services are code APIs); no backwards compatibility (no migrations, shims or
aliases — replaced APIs are deleted and samples, help and tests rewritten);
use an existing system API before inventing one; no app-specific branches in
shared layers, apps stay DOM-free; expensive compute runs in a worker; every
code surface is the shared `CodeEditor`; the toolbar rule
(`.claude/rules/gui-apps.md`); every binding is a typed descriptor (a new
control is a descriptor + `build`, a new service is a descriptor + `.host.ts`
— never hand-written Wren or a hand dispatch table).

## 0. What changed since the gap analysis

The gap analysis was written against `wrench-modernize-plan` (#1085). Since
then M1 (#1096), bindings phases 0–2, F6/F11/F17, F10 Make App (#1092), the
toolbar work (#1101/#1104) and the code-editor work have landed on
`wrench-integration`. Every gap was re-checked against `cd6770f1e`:

| Gap | Then | Now | Evidence |
|---|---|---|---|
| **L1** Make App | blocked (88) | **closed** | #1092 merged: `js/scripting/droplets.ts` `registerAs` registers a `.wrench` droplet as `kind: "app"` under `droplet:<stem>`; `js/wrench-runtime/made-app.ts` maps show/hide/openFile/onQuit onto one run in `mode: "app"`. Samples are not pre-installed (F10 decision). |
| **L2** URL scheme | blocked (23) | open, resized | `registerDynamicApp` (`js/app-registry.ts:496-515`) accepts no `scheme`, and the made-app id `droplet:<stem>` contains a colon so the registry's implicit scheme claim can never match (`droplet-manifest.ts` says so on purpose). Needs an explicit `scheme` field and an `openUrl` on the made-app module — the dispatcher (`js/url-schemes.ts:111-136`) already calls `mod.openUrl`. |
| **L3** file-type ownership | blocked (25) | open | no `opens`/`openExts`/`openMimes`/`secondaryOpens`/`creates` on the dynamic manifest; the static `AppManifest` (`app-registry.ts:204-242`) has all of them, so it is a pass-through. |
| **L4** scripting verbs | blocked (14) | open | no `verbs`/`scripting`/`events` on the dynamic manifest; F10 decisions record "No scripting verbs yet". `createAppDispatcher` + `js/scripting/dictionary.ts` (`jsMethod`, `scriptClass`) are the dispatcher. |
| **L5** tray / background | blocked (13) | open | no `hideOnClose`/`trayIds` on the dynamic manifest; `taskbar/tray.ts` `add/update/remove/flashActivity` has no stdlib service. |
| **L6** visual kinds | blocked (20) | open | `registerDynamicApp` takes a `kind` string but the module shape is windowed-only; `registerLayer` (`js/canvas-grid.ts:160`) already takes `CanvasPrimitive`s through `GridDrawState.add`, so the layer kind and drawing v2 share one vocabulary. |
| **L7** document windows | blocked (9) | open | `runtime.ts:601` mounts every form with `mountToolkitWindow({ app: info.app, … })`; no `mountToolkitInstanceWindow`, no `document:` cfg. |
| **L8** N windows of a form | blocked (8) | open | `Form` is `construct: false`, one instance per class registered by the boot source; M2 (local branch) keeps that shape. |
| **C1** Toolbar/StatusBar | blocked (35) | open | coverage report: `Toolbar`, `ToolButton`, `StatusBar`, `Spacer`, `ToolbarSeparator` bound by no control. #1104 gave the toolkit the menu caret, overflow and shortcut hints, so a Wrench Toolbar control inherits them. |
| **C2** SplitView/Sidebar | blocked (20) | open | unbound. |
| **C3** Tabs/Segmented | blocked (15) | open | unbound. |
| **C4** Tree · **C5** DataTable · **C7** virtual lists/IconGrid · **C8** HtmlView/WebView · **C9** CodeEditor · **C11** media · **C12** CardTable · **C13** Console · **C14** LcdDevice | blocked | open | all unbound. #1106/#1107 grow `CodeEditor`'s value surface and add `js/wren/language/` (one resolver for hover, completion, Go to Definition) — a Wrench `CodeEditor` control gets those for free once #1107 merges. |
| **C6/P1** drawing v2 | blocked (30) | open, unchanged | `controls/drawing.ts` is still an op list (`drawCall` appends; PictureBox commits `canvas.scene(drawingScene(drawing))` when calls pause), one host call per graphics call, no frame event. `Canvas.onWorkerFrameDue` exists in the toolkit and is unbound. |
| **C10** domain documents | blocked (5) | open | unbound; #1109 changes `Sheet`/`RichTextEditor` contracts (wait for it). |
| **S1–S10** services | blocked | open | `STDLIB_SERVICES` = VFS, Clipboard, Dialog, Timer, TimerHandle, Date, Font (descriptors) + hand-written `App`/`Bus`/`Win`/`Time`/`JSON`/`Runtime`/`FolderAction` `.wren`. No identity, network, audio, prefs, notify, formats. |
| **P2** property round trips | open | open | every getter is one host call (`prelude.ts`); no batch read. Closed by F16's bindings (below), not by a C-phase. |
| **P3** engine-class | impossible | impossible | unchanged. |

Baseline for the progress report: **17 of 116 toolkit widgets (15 %) are
reachable from Wren** (`bun scripts/report-wren-binding-coverage.mjs`), 7
descriptor services, 21 control types, **2 apps feasible now** (clock,
reversi; calc needs L4/L8), 63 blocked, 23 poor fit.

Two counts: `now` — the app can already be written as a project; `after` —
the phase that closes its last gap. The per-app table in the gap analysis is
still the ledger; § 4 turns it into a script.

## 1. Goal and scope

_(filled in below)_

## 2. Phases

_(filled in below)_

## 3. F12 / F15 / F16 placement

_(filled in below)_

## 4. Acceptance strategy

_(filled in below)_

## 5. Risks and open questions for Eric

_(filled in below)_

## 6. Schedule

_(filled in below)_
