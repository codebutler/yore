# Mac App Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A packaged Yore app is a proper Mac document app: its own `.app` bundle with id, icon, version and document types; files and URLs opened from Finder reach the running app; Quit asks about unsaved documents; and the macOS menu bar is generated from the focused window's commands.

**Architecture:** `build-app.ts` grows a bundler that writes `<Label>.app` with an `Info.plist` derived from the app's manifest (`opens`/`openMimes`/`openExts` → `CFBundleDocumentTypes`), an `.icns` rendered from the manifest icon, the native libraries, and an ad-hoc signature (reusing `scripts/native/package-compiled-desktop.mjs`). The native app object gains an app delegate bridge (opened files and URLs, terminate requests, menu actions) delivered as app-wide events. A TypeScript `MenuBarController` turns `paletteGroups(focusedWindow)` into a menu description and pushes it to an `NSMenu` builder whenever the focused window or a command's state changes.

**Tech Stack:** Bun, Objective-C++ (AppKit `NSMenu`, `NSApplicationDelegate`, Apple Events), `iconutil`, `codesign`.

**Spec:** `docs/superpowers/specs/2026-11-24-standalone-apps-design.md` (Goals 3, 10, 11, 14; plan 4 of 5).

**Depends on:** plan 3 (`NativeSkiaApp`, focused-window tracking in `NativeWindowHost`); plan 2 for opening real files.

## Global Constraints

- Bundle id `computer.yore.<app id>`; name the manifest `label`; version from the repository's `package.json` `version`; icon from the manifest `icon` (`px-*` glyph rendered on Yore's app-icon tile at 16–1024 px).
- `CFBundleDocumentTypes`: `opens` + `openExts` + `openMimes`, and `secondaryOpens`, all with `LSHandlerRank` `Alternate`: a Yore app never claims to be the system default for a type.
- Info.plist carries `NSCameraUsageDescription` and `NSMicrophoneUsageDescription` for every app (spec Goal 14); signing stays ad-hoc; no notarization, no sandbox (later).
- Menu bar: app menu (About <label>, Hide <label>, Hide Others, Show All, Quit <label> ⌘Q) built natively; then one menu per palette group in `paletteGroups` order with File (`doc.*`), Edit (`edit.*`, titled exactly "Edit" so macOS adds Emoji & Symbols and Start Dictation), the app's groups, Window (`window.*`/`toolbar.*`, registered as `NSApp.windowsMenu`, with "Cycle Through Windows ⌘`"), and Help (registered as `NSApp.helpMenu`, holding the app's help command if any). Labels, shortcuts, enabled and checked follow the commands live. The title palette stays.
- A shortcut that is a menu key equivalent runs once (from the menu), never twice.
- No app-specific branches; nothing in this plan names an app.

## Review Focus

1. **⌘Q with two dirty documents.** Each prompt appears in turn; Cancel on either aborts the quit and leaves both windows open. Task 3 tests it.
2. **A file opened before the app finished starting** (double-click a document in Finder when the app is not running). It must open once the app is ready, not be dropped. Task 2 tests queueing.
3. **A command whose label or enabled state changes while its menu is open** (Undo after typing). The open menu updates or is correct on next open; nothing stale runs. Task 4 tests label change propagation.
4. **The same chord in a text field.** ⌘C in a focused text field copies the field's selection through the Edit menu item, exactly once. Task 4 tests key equivalents do not double-fire.
5. **An extension two apps claim** (`.txt` for Text and Wrench). Each bundle lists it as Alternate; nothing changes the user's default handler. Task 1 asserts the rank.

---

### Task 1: The `.app` bundle

**Files:**
- Create: `scripts/native/scriptc/standalone/bundle.ts`, `scripts/native/scriptc/standalone/info-plist.ts`, `scripts/native/scriptc/standalone/info-plist.test.ts`, `scripts/native/scriptc/standalone/app-icon.ts`
- Modify: `scripts/native/scriptc/standalone/build-app.ts` (`--bundle <out>.app`), `scripts/native/package-compiled-desktop.mjs` (export its dylib copy, load-path rewrite and signing helpers)

**Interfaces:**
- `export function infoPlist(manifest: AppManifest & { id: string }, version: string): string` (XML).
- `export async function renderAppIcon(icon: string, out: string): Promise<void>` — PNGs at 16, 32, 64, 128, 256, 512, 1024 via the Skia renderer, then `iconutil -c icns`.
- `export async function bundleApp(options: { id: string; executable: string; resources: string; library: string; rtc?: string; out: string }): Promise<void>`.

- [ ] **Step 1: Write the failing tests:** `infoPlist(textManifest, "0.1.0")` has `CFBundleIdentifier` `computer.yore.text`, `CFBundleName` `Text`, one document type whose extensions include `txt` and `md` with `LSHandlerRank` `Alternate`, and both usage descriptions; a manifest without `opens`/`openExts`/`openMimes` has no `CFBundleDocumentTypes`.
- [ ] **Step 2: Run** `bun test scripts/native/scriptc/standalone/info-plist.test.ts` — FAIL.
- [ ] **Step 3: Implement** the plist, icon and bundler.
- [ ] **Step 4: Run** — PASS. Build `Text.app`; `codesign --verify` passes; `plutil -lint` passes; Finder shows the icon; right-click a `.txt` → Open With lists Text. Screenshot.
- [ ] **Step 5: Commit** `feat(standalone): package an app as a Mac .app bundle`.

### Task 2: Opened files and URLs

**Files:**
- Modify: `metal.mm` (app object: forward `application:openURLs:`/opened files — SDL3 delivers opened files as `SDL_EVENT_DROP_FILE` with window 0 — and a `kAEGetURL` Apple Event handler for URLs; app-wide events `open-file` and `open-url`), `objects.ts`, `abi.ts`, `symbols.ts`, `scripts/native/scriptc/standalone/presentation.ts`
- Test: `scripts/native/scriptc/standalone/open-requests.test.ts`

**Interfaces:** `export function createOpenRequests(open: { file(path: string): Promise<void>; url(url: string): Promise<void> }): { push(event: { kind: "file" | "url"; value: string }): void; ready(): void }` — queues until `ready()`, then delivers in order; files go to the app module's `openFile(path)` (via the app runtime's file opener for the running app), URLs to `dispatchUrl`.

- [ ] **Step 1: Write the failing tests:** two files pushed before `ready()` are delivered in order after it; one pushed after is delivered at once; a failing open reports through the fault host and the next still runs.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS. Manual: with Text.app not running, double-click a `.txt`: Text opens it; with Text running, drop a second file on the Dock icon: it opens in a second window.
- [ ] **Step 5: Commit** `feat(standalone): files and URLs opened from Finder reach the app`.

### Task 3: Quit and logout with unsaved documents

**Files:** Modify `metal.mm` (`applicationShouldTerminate:` → `NSTerminateLater` and an app-wide `terminate-request` event; `ys_app_reply_terminate(app, int allow)`), `objects.ts`, `presentation.ts`; Test: `scripts/native/scriptc/standalone/quit.test.ts`.

**Interfaces:** `export async function quitAllWindows(windows: readonly Window[], close: (win: Window) => Promise<boolean>): Promise<boolean>` — closes front to back through the window system's close (which runs document prompts); stops at the first refusal and returns `false`.

- [ ] **Step 1: Write the failing tests:** three windows, the second refuses: the first is closed, the third untouched, result `false`; all accept: `true`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement**; reply `allow = result`.
- [ ] **Step 4: Run** — PASS. Manual: two dirty Text windows, ⌘Q, Cancel on the second → both prompts in turn, quit aborted, app still running.
- [ ] **Step 5: Commit** `feat(standalone): quit asks about unsaved documents`.

### Task 4: The menu bar from commands

**Files:**
- Create: `sdk/platform/native/menu-bar.ts` (description type + native push), `scripts/native/scriptc/standalone/menu-bar-controller.ts`, `scripts/native/scriptc/standalone/menu-bar-controller.test.ts`
- Modify: `metal.mm` (`ys_app_set_menu(app, const char* json)` builds the `NSMenu` tree; item selection posts an app-wide `menu-command` event with the command id; standard app-menu items handled natively), `objects.ts`, `abi.ts`, `symbols.ts`

**Interfaces:**
- `export interface MenuBarItem { readonly id: string | null; readonly label: string; readonly shortcut: string | null; readonly enabled: boolean; readonly checked: boolean | null; readonly separator?: true; readonly children?: readonly MenuBarItem[]; }` and `export interface MenuBarDescription { readonly appLabel: string; readonly menus: readonly { title: string; role: "file" | "edit" | "window" | "help" | null; items: readonly MenuBarItem[] }[] }`.
- `export function menuBarFor(win: Window | null, appLabel: string): MenuBarDescription` — from `paletteGroups(win)` (`sdk/gui/internal/palette-model.ts:187`) and each `Command`'s `getLabel`/`shortcutHint`/`isEnabled`/`isChecked`/`getChildren`; chords in Yore notation (`mod+shift+z`) are passed through and translated natively.
- `export function startMenuBar(native: NativeSkiaApp, focused: () => Window | null, appLabel: string): () => void` — an `effect` that recomputes `menuBarFor` and pushes it when it changes; `menu-command` events run `win.command(id)?.run()` on the focused window.

- [ ] **Step 1: Write the failing tests:** a window with `edit.undo`, `doc.save` and an app group `View` gives menus File, Edit, View, Window in that order with Edit's role `edit`; changing a command's label re-pushes once; `isEnabled` false is reflected; a `menu-command` event runs the command exactly once; a key chord that the menu handles is not also run by the window keymap (the controller marks those chords as menu-owned and the standalone key path skips them).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the description, the controller and the native builder.
- [ ] **Step 4: Run** — PASS. Manual: Text.app's menu bar shows File/Edit/…/Window/Help; Edit has Emoji & Symbols and Start Dictation; Help's search finds "Word Wrap"; ⌘` cycles two Text windows; Undo's label follows edits. Screenshots.
- [ ] **Step 5: Commit** `feat(standalone): the macOS menu bar from window commands`.
