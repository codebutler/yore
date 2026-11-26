# Platform Roots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make each platform an explicit thing: one composition root per platform that binds every host seam, and one seam registry that a test holds complete, so YoreOS and the macOS app platform differ in exactly the places the registry names.

**Architecture:** A platform is a composition root under `shell/platforms/`: `yoreos.ts` (today's desktop composition, used by the browser and the Bun desktop hosts) and `macos-app/` (the standalone app, moved out of `scripts/native/scriptc/standalone/`). `shell/platforms/seams.ts` lists every seam (a `bind*` function exported from `sdk/platform/` or `sdk/system/`) with, per platform, the binder that fills it — a real implementation, the shared implementation, or an explicit `unavailable("…")` binder that throws "<feature> is not available in a standalone app". A test scans the tree for `bind*` exports and fails when one is missing from the registry or a platform has no entry for it. Platform-specific native code lives in `sdk/platform/native/macos/`; portable native code (SDL windows, `node:fs`) stays in `sdk/platform/native/`.

**Tech Stack:** TypeScript, Bun tests, the TypeScript 6 AST API (`typescript-api`) for the scan, as the other repo gates use.

**Spec:** `docs/superpowers/specs/2026-11-24-standalone-apps-design.md` (Goal 15; plan 2 of 6). Plans 3–6 put their bindings into these roots.

**Depends on:** the standalone launcher (PR #2463, `scripts/native/scriptc/standalone/`) merged, or this branch stacked on it.

## Global Constraints

- Platforms: `yoreos` (browser host and Bun desktop host share one composition; host-specific bootstraps `shell/bootstrap-ui.ts`, `shell/bootstrap-canvas-ui.ts`, `scripts/native/desktop-composition.ts` stay host adapters under it) and `macos-app`.
- No silent fallback: a seam a platform does not provide is bound to `unavailable(name)`, never left unbound for a caller to fall back from (`.claude/rules/platform-layering.md` rule 3). The Yore file picker becomes an explicit `FilePanelHost` the YoreOS root binds (plan 3 adds the macOS one).
- Product code leaves `scripts/`: only build tooling (`build-app.ts`, `build.ts`, bundling, graph tools) stays under `scripts/native/scriptc/standalone/`.
- Mac-only native code (`/.vol` lookup, Trash, panels, `NSMenu`, app delegate, bundle Info.plist) lives in `sdk/platform/native/macos/`.
- No behaviour change for YoreOS in this plan; the macOS app keeps behaving as PR #2463 left it until later plans change it.

## Review Focus

1. **A seam bound twice** (a host bootstrap and the root both bind it): the registry must name one owner; binding twice throws today ("already bound") and must keep throwing. Task 3 tests it.
2. **A seam added later without a registry entry:** the scan fails `bun run typecheck` naming the file and function. Task 3 tests it with a fixture.
3. **`unavailable` reached at run time:** the error names the feature and the platform, and is reported through the fault host, not a crash screen loop. Task 2 tests the message.
4. **The browser boot path** after the move: `shell/main.ts` still boots, and every e2e smoke that imports `shell/desktop-runtime-composition.ts` follows the rename. Task 1 checks with a browser boot.
5. **Import cycles** introduced by the registry importing every binder: it imports binders lazily per platform, so the browser bundle never loads `macos-app` code. Task 3 asserts `shell/platforms/macos-app/**` is absent from the browser entry's graph.

---

### Task 1: The YoreOS root

**Files:**
- Create: `shell/platforms/yoreos.ts` (moved from `shell/desktop-runtime-composition.ts`, `createDesktopRuntime` keeps its name and signature)
- Modify: every importer of `shell/desktop-runtime-composition.ts` (`shell/desktop-runtime.ts`, `shell/bootstrap-ui.ts`, `shell/bootstrap-canvas-ui.ts`, `scripts/native/desktop-composition.ts`, tests); delete the old file (`bun scripts/migrate-tree.mjs`-style move so `migrate-tree --check` passes)

- [ ] **Step 1:** Move the file with `git mv` and update imports.
- [ ] **Step 2: Run** `bun run typecheck` and `bun test shell/ scripts/native/desktop.test.ts` — PASS.
- [ ] **Step 3:** Browser check: `bun run dev -- --port <p>`, open `?user=x&saver=0&welcome=0`, open Calc; native desktop: `bun run native:…` launch boots (or the desktop smoke test).
- [ ] **Step 4: Commit** `refactor(shell): the YoreOS platform root`.

### Task 2: The macOS app root

**Files:**
- Create: `shell/platforms/macos-app/{launch,presentation,session,window}.ts` (moved from `scripts/native/scriptc/standalone/`), `shell/platforms/unavailable.ts`, `shell/platforms/unavailable.test.ts`
- Modify: `scripts/native/scriptc/standalone/build-app.ts` (the emitted `main.ts` imports `shell/platforms/macos-app/launch.ts`), `scripts/native/scriptc/standalone/tsconfig.json`, the standalone tests

**Interfaces:**  `export function unavailable(feature: string, platform: "macos-app" | "yoreos"): never` throws `YoreError(`${feature} is not available in ${platform === "macos-app" ? "a standalone app" : "YoreOS"}`, "ENOTSUP")`.<T>(feature: string, platform: …): T` returns a proxy-free object whose every method calls `unavailable` (typed per seam at the call site, no `any`).

- [ ] **Step 1: Write the failing test:** `unavailable("Version history", "macos-app")` throws with `code` `ENOTSUP` and message `Version history is not available in a standalone app`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3:** Move the files, implement `unavailable`.
- [ ] **Step 4: Run** the test, `bun test scripts/native/scriptc/standalone shell/platforms`, and build + launch standalone Glyphs — unchanged behaviour (search `arrow` → 44 results).
- [ ] **Step 5: Commit** `refactor(standalone): the macOS app platform root`.

### Task 3: The seam registry and its completeness gate

**Files:**
- Create: `shell/platforms/seams.ts`, `shell/platforms/seams.test.ts`, `scripts/check-platform-seams.mjs`, `scripts/check-platform-seams.test.ts`
- Modify: `shell/platforms/yoreos.ts` and `shell/platforms/macos-app/launch.ts` (bind through the registry), `scripts/typecheck.mjs`, `package.json` `test` list, `sdk/system/dialog/internal/file-picker.ts` (the Yore picker as a `FilePanelHost` implementation the YoreOS root binds; with no host bound the dialogs throw "File panels are not bound")

**Interfaces:**
- `export type Platform = "yoreos" | "macos-app";`
- `export interface SeamEntry { readonly seam: string; readonly module: string; readonly owner: Record<Platform, "shared" | "platform" | "unavailable">; }` — `seam` is the `bind*` function name, `module` its repo path; `owner` says which root binds it and how. Bindings themselves stay in the roots; the registry is the checked list.
- `export const SEAMS: readonly SeamEntry[]`.
- `findBindExports(source: string): string[]` in the gate script: exported functions named `bind[A-Z]…` (AST, not regex).
- The gate fails when an exported `bind*` in `sdk/platform/**` or `sdk/system/**` (outside tests) has no `SEAMS` entry, when an entry names a function that no longer exists, or when a root's bound set (recorded by a test harness that boots each root with fakes) differs from its `owner` column.

- [ ] **Step 1: Write the failing tests:** `findBindExports` finds `bindFoo` and ignores `bindingFor` and non-exported functions; booting the YoreOS root with fakes records exactly the seams marked `shared`/`platform` for `yoreos`; the macOS root likewise, and every `unavailable` seam throws the Task 2 message when called; `shell/platforms/macos-app/**` is absent from `shell/main.ts`'s import graph (`inspectImportGraph`).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the registry (every current `bind*` — about 63 modules — classified), the gate, the roots' use of it, and the explicit Yore file-panel binding.
- [ ] **Step 4: Run** the tests, `bun run typecheck` (gate prints its line), and the browser check from Task 1 including an Open dialog in Text.
- [ ] **Step 5: Commit** `feat(platforms): a checked registry of host seams per platform`.

### Task 4: Docs

**Files:** `.claude/rules/platform-layering.md` (a "Platforms" section: the two roots, the registry, `unavailable`, where macOS native code goes), `CLAUDE.md` (one line in "App SDK surface" pointing at it).

- [ ] **Step 1:** Write the sections.
- [ ] **Step 2: Run** `bun run format:check`.
- [ ] **Step 3: Commit** `docs: platforms and the seam registry`.
