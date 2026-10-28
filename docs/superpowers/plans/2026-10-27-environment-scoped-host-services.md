# Environment-scoped host services: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The toolkit reaches windows, floating dock panels, files, engine/web/PDF sessions and persisted widget state through the widget's **UI environment**, never a page-global singleton — so a headless run (Wrench's Tests panel, the design preview) supplies its own and cannot touch the real desktop.

**Why:** A security review of the Tests-panel sandbox found escapes a member-name deny-list can't close: a test's `Window.new().show()` opens a real desktop window (and through it clipboard, print, web views, Gecko), `DockLayout.float` mounts a real tool window, `persistKey` writes the page's real storage, `Image.file` reads real files. The cause is five page-global seams in `sdk/gui`. `DocumentLayout`'s drag coordinator already scopes by environment (`document-drag.ts`); this generalizes it. Eric chose the generic fix over a narrow patch (2026-10-27).

**Architecture:** `UiEnvironment` gains a typed, closed **host services** slot. The desktop attaches its implementations after it is built (shell/system own them, as today). A sandbox environment (headless, recording renderer) attaches recording/in-memory/absent ones. Widgets that read a host service before they are mounted defer the read to the moment they join an environment. Wren calls carry the caller's environment (`Caller.environment`) into window presentation. The five globals and their binders are deleted.

**Tech Stack:** TypeScript, bun:test, agent-browser.

## Global Constraints

- The five seams, all moved: window presenter (`sdk/gui/internal/window-presenter.ts`), dock float host (`sdk/gui/internal/dock-float-host.ts`), file source (`sdk/gui/internal/file-source.ts`), engine / web-content sessions (`sdk/gui/internal/engine-sessions.ts`) and the PDF engine (`sdk/platform/pdf.ts` `pdfEngine`) as used by `PdfPages`, and persisted widget state (`sdk/platform/renderer/persistent-storage.ts` as used by widgets: SplitView, DockLayout, DocumentLayout, PropertyGrid, ToolPalette, the colour-picker recents, DataTable's `table-grid-model`). After this work no `sdk/gui` widget reads any of them through a module-level global.
- Non-widget users of `storageHost()` (apps, services, shell, renderer internals, debug flags) are unchanged — only widget-state persistence moves.
- Layering (`scripts/check-layer-direction.mjs`): service interfaces are declared in `sdk/gui/internal` (or `sdk/platform` where they already live); `sdk/platform/ui-environment.ts` may refer to gui types with `import type` only. Implementations stay where they are today (shell, `sdk/system/*`) and are attached to the desktop environment at boot.
- An absent service is explicit (renderer-boundary rule 3): a window presented where no window host exists throws "no window host"; a dock layout with no float host doesn't offer Float; an engine/web view/PDF with no session factory reports "unavailable"; files with no file source show nothing and report unavailable; widget state with no store is simply not persisted. Never fall back to a global.
- Visible desktop behaviour is unchanged: windows, floating panels, saved split widths and dock layouts, file lists, images, engines, web views, PDFs, colour recents, table column persistence all work as before in DOM and `?renderer=skia`. Persisted keys and values are unchanged (no user data loss).
- Detached widgets: a host-service read that happens before mount moves to "when the widget first has an environment" (a kernel hook), applied before first paint so nothing flickers.
- The sandbox: `program-host.ts` creates a headless `UiEnvironment` per run (recording renderer, manual scheduler) whose host services are: windows → recorded (kept as program windows, never forwarded to the page), dock float → absent, files → backed by the run's Files fake, sessions → absent, widget state → in-memory. Form controls, program windows and the test VM's windows mount into it; both VMs' `Caller.environment` is it. The Tests runner's `DESKTOP_REFUSED_MEMBERS` name list is deleted (those members now act on the sandbox environment) — the `system/**`/`net/**` tier refusal, shared-member refusal and stand-ins stay. The design preview keeps `"all"`.
- Debug: `localStorage["yore.gui.hostDebug"]="1"` → `[gui-host]` lines when a widget resolves a host service (which environment, present/absent).
- Gates: `bun run lint && bun run format:check && bun run typecheck` and each task's tests; never the full suite.

## Review Focus

1. A Wren test file calling `Window.new().title("X").show()` with a page presenter installed: the page presenter is never called; the window is a recorded program window.
2. The program under test calling `DockLayout.floating()` + `float("a")`: no real tool window; Float is unavailable.
3. `persistKey` on a SplitView/DockLayout in a test: the page's real storage is untouched; the desktop app's saved layout under the same key is intact.
4. `Image.new().file("/Home/Documents/x")` in a test reads the Files fake, never the real VFS.
5. On the real desktop (DOM and Skia): Burst floats a panel; Help's split width persists across reopen; Filer lists files and shows image thumbnails; Surf/Gecko and Viewer (PDF) load; Wrench's document layout and dock persist; colour-picker recents survive a reopen.

---

### Task 1: Host services on `UiEnvironment`

**Files:**
- Create: `sdk/gui/internal/host-services.ts` — the closed interfaces: `WindowHost` (the current `WindowPresenter` contract: `present`, `titleMenu?`), `DockFloatHost` (current), `FileHost` (`fileUrl(path)`, `listFolder(path)` — current `file-source.ts` contract), `SessionHost` (`engine(kind)`, `webContent()`, `pdf()` → factory or null), `WidgetStateStore` (`read(key): string | null`, `write(key, value: string | null)`), and `UiHostServices` = `{ windows?, dockFloat?, files?, sessions?, widgetState? }`; plus `hostServicesOf(environment)` and `attachHostServices(environment, services)` (once; a second attach throws).
- Modify: `sdk/platform/ui-environment.ts` (a slot for host services, typed via `import type`)
- Modify: `sdk/gui/test-environment.ts` (`recordingEnvironment({ host? })` attaches the given or default sandbox services: in-memory store, recorded windows, absent others)
- Modify: `sdk/gui/widget-kernel.ts` — a hook a widget can register to run once when it first has an environment (`whenEnvironment(fn)`): immediate if mounted in one, else at mount before first paint.
- Test: `sdk/gui/internal/host-services.test.ts`, `sdk/gui/widget-kernel` tests

**Interfaces:**
- Produces: the types above, `hostServicesOf(env): UiHostServices`, `attachHostServices(env, s)`, `kernel.whenEnvironment(fn: (env: UiEnvironment) => void): void`.

- [ ] Steps: failing tests (attach once; read back; recording environment defaults; `whenEnvironment` runs immediately when mounted with an environment, on mount otherwise, never when mounted without one, once) → implement → `bun test` the files + `bun run typecheck` → commit `feat(gui): host services travel with the UI environment`.

### Task 2: Desktop attaches its services; widgets read persisted state through the environment

**Files:**
- Modify: `shell/desktop-runtime.ts` (attach `windows` from today's presenter body ~227-260, `dockFloat` from `sdk/system/windows/toolkit-app.ts` `floatDockPanel`, `files` from `sdk/system/files/internal/browser-file-operations.ts`'s source, `sessions` from `shell/engines.ts` + `shell/bootstrap-pdf.ts`, `widgetState` over `storageHost().local` with today's key format) to the installed desktop environment — for every desktop environment the shell creates (DOM, canvas, Skia)
- Modify: SplitView, DockLayout, DocumentLayout, PropertyGrid, ToolPalette, ColorPickerPanel (+ `recentColors`/`rememberColor`, and the Wren `Toolkit.recentColors` via `Caller.environment`), `table-grid-model.ts`/DataTable — read via `whenEnvironment` + `hostServicesOf(env).widgetState`, write the same way; no widget imports `persistent-storage.ts` any more
- Test: each widget's test file: state written in one recording environment is read back by a new widget mounted in an environment sharing the store; a widget mounted in an environment with no store doesn't persist and doesn't throw; key strings unchanged (assert exact keys)

- [ ] Steps: failing tests → implement → tests + typecheck + lint + format → commit `refactor(gui): widgets persist their state through the environment`.

### Task 3: Files and sessions through the environment

**Files:**
- Modify: `widgets/image.ts` (`Image.file`), `widgets/file-list.ts`, `widgets/folder-list.ts` → `whenEnvironment` + `files`; `widgets/engine-surface.ts`, `widgets/web-view.ts`, `widgets/pdf-pages.ts` → `sessions` (replace the "has an environment" gates with "the environment has the session factory"; absent → today's unavailable messages); `sdk/platform/renderer/skia-pdf-pages.ts` keeps working (renderer-side PDF use may stay on the platform seam if it's renderer-internal — say which)
- Delete: the getters/binders of `file-source.ts`, `engine-sessions.ts` (or reduce to types), the `setDockFloatHost` side effect in `toolkit-app.ts`, the file-source side effect in `browser-file-operations.ts` — moved into the desktop attach (Task 2)
- Test: widget tests for present/absent services; `apps/surf/tab-view.test.ts`, engine-surface/web-view/pdf-pages/file-lists/image tests updated to attach services

- [ ] Steps: failing tests → implement → tests + typecheck + lint + format → commit `refactor(gui): files and sessions come from the environment`.

### Task 4: Windows and floating panels through the environment

**Files:**
- Modify: `widgets/window.ts` (`present`/`show(..., environment?)`: the window host comes from the explicit environment, else the owner window's environment, else throw "no window host"; `titleMenu` likewise), `sdk/gui/form.ts`, `widgets/dock-layout.ts` (`dockFloat` from its own environment), the generated Wren `show` adapter (`sdk/wren/generated/gui/toolkit/host.ts` ~1958 — via the generator, passing `c.environment`; regenerate), `sdk/wren/bindings/dispatch.ts` (`Caller.environment` default stays `desktopEnvironment()` for desktop programs)
- Modify: TypeScript callers of `Window.show()`/`present()` that relied on the global (grep) — pass an environment (system code has `desktopEnvironment()`)
- Delete: `window-presenter.ts`'s global presenter/`setWindowPresenter` (keep types if needed), `dock-float-host.ts`'s global
- Test: window/form/dock-layout tests; `shell/desktop-runtime.test.ts`; `apps/help/wren-examples.test.ts` (it set a presenter)

- [ ] Steps: failing tests → implement → regenerate bindings → tests + typecheck + lint + format → commit `refactor(gui): windows and floating panels are presented by the environment`.

### Task 5: The sandbox environment in program-host

**Files:**
- Modify: `sdk/wren/runtime/testing/program-host.ts` (create a headless `UiEnvironment` per run with recorded windows, in-memory widget state, files backed by the run's `fakes.files`, no float host, no sessions; mount form controls and program windows into it; set both VMs' `Caller.environment` to it — the Tests runner's test VM too (`runner.ts`); delete the page-presenter forwarding (`pagePresenter`, `endedPresenters`))
- Modify: `sdk/wren/stdlib.ts` — delete `DESKTOP_REFUSED_MEMBERS` and `refuseMember` for the toolkit members it listed (they now act on the sandbox); keep tier/shared-member refusals and stand-ins; keep `Program.disc` refused if it's a `system/` member (it is — via the tier rule or an explicit member if needed)
- Modify: `sdk/wren/runtime/design-preview.ts` (uses the same sandbox environment; `"all"` unchanged)
- Test: `runner.test.ts` / `program-host.test.ts` / `design-preview.test.ts` — the reviewer's four probes as regression tests with a page presenter / real storage / real file source / real float host installed and spied: never called. Plus: a test that builds `Window.new()` with widgets and prints via the fake Printer still passes; `Surface.open`/popover/listbox from a test opens on the sandbox environment (recorded), not the page.

- [ ] Steps: failing tests → implement → tests (testing/*, design-preview, stdlib, bindings, `apps/wrench/samples.test.ts`) + typecheck + lint + format → commit `fix(wrench): test runs and previews get their own UI environment`.

### Task 6: Real-desktop regression pass

- [ ] Gates.
- [ ] agent-browser, DOM and `&renderer=skia`, against a `main` reference worktree: Review Focus 5 item by item (Burst float/dock; Help split width persists across reopen; Filer list + thumbnails; Surf page load; Viewer PDF; Wrench document layout + dock persist; colour-picker recents; a DataTable column resize persists), plus opening a few app windows (Calc, Text, Settings) and a Wren program window from Scribe. Screenshot pairs; read every PNG; report identical / intended / regression.
