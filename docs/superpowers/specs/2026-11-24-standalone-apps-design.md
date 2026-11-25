# Standalone apps: one Yore app as a real Mac app

## Intent

A packaged single app (`build-app.ts` today on the Bun host, a ScriptC
executable later) should behave like a native macOS application that happens
to wear the Yore look, not like a tiny YoreOS desktop inside a Mac window.

- Every top-level Yore window is a real macOS window, drawn only with the Yore
  frame. No macOS title bar or traffic lights.
- The Yore titlebar and its buttons act on the real window: drag moves it, the
  edges resize it, minimize sends it to the Dock, maximize zooms it, close
  closes it.
- Yore's active/inactive frame styles follow macOS focus. Switching to another
  Mac app paints every Yore window inactive.
- The binary carries only what the app uses, not the whole of YoreOS.
- Documents are real Mac files chosen in native macOS Open/Save panels. No Yore
  VFS in a standalone app.

All of this sits in runtime seams (window host, file backend, folder lookup), so
ScriptC executables inherit it once that compiler can build the apps.

## Goals

1. **Native windows.** One borderless OS window per top-level Yore window (main
   windows, dialogs, secondary windows, document windows). Menus, popovers and
   other floating surfaces are borderless child OS windows so they can extend
   past their parent's edge.
2. **Frame wired to the OS.** Hit-testing maps the Yore titlebar to the
   window's drag region and the frame edges and grip to its resize regions.
   The caption buttons call the OS: minimize, zoom/restore, close. Roll Up and
   Tile stay Yore behaviours on the real window's geometry.
3. **Focus.** Window activation follows macOS. Each window's Yore active state is
   true only while it is the key window of the frontmost app. The app has a Dock icon
   and a menu bar entry with at least About, Hide, Quit (⌘Q), and ⌘` cycles the
   app's windows.
4. **Single-app runtime.** The packaged app boots only the window system, the
   app lifecycle, and the host services its own code imports. A service it
   reaches that the standalone host does not provide fails with a clear
   "not available in a standalone app" error, never a silent desktop fallback.
   The binary's size and module count are measured for Calc and Glyphs before
   and after.
5. **Files with selectable backends.** The public Files API
   (`sdk/system/files.ts`) is served by one of several backends the host binds:
   - **Yore VFS** (browser, full desktop): today's inode store, mounts,
     version history and sessions.
   - **Host filesystem** (standalone): real files at real paths. Operations it
     cannot offer (version history, sessions, checkpoints, mounts, Neighbors
     sharing) fail with `ENOTSUP`, and the UI built on them (History panel,
     Revert to ▸, Name This Version…) shows them as unavailable.
6. **Named folders instead of hard-coded paths.** A Files API to ask for a
   folder by meaning: home, documents, desktop, music, pictures, trash, and the
   calling app's data folder. Each backend answers with its own real paths:

   | Folder | Yore VFS | Host filesystem (macOS) |
   |---|---|---|
   | home | `/Home` | `~` |
   | documents / desktop / music / pictures | `/Home/Documents`, … | `~/Documents`, … |
   | trash | `/Home/Trash` | the macOS Trash (move-to-trash API) |
   | app data | `/Home/Library/<app id>` | `~/Library/Application Support/Yore/<app id>` |
   | shared (Neighbors) | `/Home/Shared` | unavailable |

   Every hard-coded `/Home…` path in `apps/` (about 82 files) is replaced by
   these lookups. Games (`/Home/Games`, five uses) becomes a named `games`
   folder: `/Home/Games` on the VFS, `~/Documents/Games` on the host.
7. **Native Open/Save panels.** `openFileDialog`, `openFolderDialog` and
   `saveFileDialog` (`sdk/system/dialog.ts`) use NSOpenPanel / NSSavePanel on
   the standalone host and return real paths. So does the private `pickPath`
   that document Move and Export use (`sdk/system/documents.ts`,
   `doc-export.ts`). Browser and desktop keep Yore's own dialogs.
8. **Documents keep drafts.** A new document still auto-saves as a draft, in
   the app data folder's `Drafts` (`<app data>/Drafts`, replacing the
   hard-coded `/Home/Library/<appLabel>/Drafts`). Move… and Export… open the
   native panel to give it a real place. Crash safety and the document
   lifecycle are unchanged; there is no separate in-memory "Untitled" model.
9. **Shared Yore settings.** Standalone apps share one Yore-wide store in
   `~/Library/Application Support/Yore/` for the identity keypair and system
   preferences (accent, appearance, speech voice and the other Settings
   panels' values). Changing the accent in one standalone app reaches the
   others. App-specific state stays in each app's data folder.

10. **A Mac document app.** Each packaged app has its own bundle id, icon
    (from its manifest icon) and version, and declares the file types it
    opens (`CFBundleDocumentTypes`), so Finder's Open With, double-clicking a
    file and dropping one on the Dock icon open it. A file or URL opened while
    the app runs reaches the running instance through the app's `openFile` /
    `openUrl`. Quit and logout with unsaved documents run the document close
    prompts and can be cancelled.
11. **The macOS menu bar from commands.** The menu bar is built from the
    focused window's `Command`s, using the same groups as the title palette:
    the app menu (About, Hide, Quit), File (`doc.*` and the app's File
    commands), Edit (`edit.*`), the app's own groups, and Window (`window.*`).
    It follows the focused window and the commands' enabled/checked state.
    Keyboard shortcuts, Services, Help search, Emoji & Symbols and Dictation
    work as in any Mac app. The title palette stays. No app declares menus.
12. **Per-window platform features.** What the single-window native desktop
    already has works per OS window: text input and IME, the VoiceOver
    accessibility tree, the right scale per display (moving between displays
    included), pixel cursors, drag and drop between the app's windows and
    with other apps, and printing.
13. **Appearance and window behaviour.** Dark mode follows macOS; the Yore
    accent stays a Yore setting. Sheets attach to their parent; DockLayout
    floats are utility windows above their owner; windows work across
    multiple displays.
14. **Entitlements.** The bundle declares the camera (and microphone) usage so
    macOS asks on the app's behalf.

## Non-goals

- A single file with every dylib inside. The `.app` bundle with signed
  libraries is the unit (see `docs/native-desktop-packaging.md`); Bun extracts
  embedded dylibs to `$TMPDIR`, which we do not do.
- Data migration. Pre-release: app data moves to `/Home/Library/<app id>` with
  no migration of existing desktop profiles.
- Cross-app handoffs standalone (Calendar → Mail compose, `loadAppModule` of
  another app), tray icons, YoreNet sharing. They report "not available in a
  standalone app". Mapping tray icons to macOS menu-bar items is later work.
- Version history on Mac files.
- Windows/Linux hosts. The seams stay platform-neutral; only macOS is built.
- A toolkit for apps outside this repository: no project templates, external
  SDK packaging or versioned public API. Scope is the Yore apps in this repo.
- Later: system notifications and Dock badges, tray icons as menu bar extras,
  native full screen, window restoration after relaunch, Open Recent,
  notarization and the App Sandbox.
- Slimming Wrench (`.wap`) packages. A packaged Wrench app (Calc) still binds
  every generated Wren service (`fullGeneratedBindings`); per-module lazy Wren
  bindings driven by the program's `import`s are later work. TypeScript apps
  (Glyphs) are slimmed now. Wrench apps still gain native windows, files and
  panels.

## Anti-goals

- Any branch on app id, title or window class in the window host, file backend
  or runtime (CLAUDE.md: no shared layer knows about a specific app).
- Path rewriting: no layer that silently maps `/Home/...` to another place.
  Apps ask for folders by meaning.
- Two sets of chrome (macOS title bar plus Yore frame), or a Yore frame whose
  buttons only move a drawing inside a larger OS window.
- A standalone app that silently behaves like the desktop when a service is
  missing (renderer-boundary rule 3: unbound seams fail loudly).

## Current state

- `scripts/native/scriptc/standalone/` (PR #2463, open) runs one app on the Bun
  host: `runPackagedApp` → `presentPackage` → `runStandaloneWindow` creates
  **one** decorated SDL window (`sdk/platform/native/skia/metal.mm`,
  `SDL_WINDOW_RESIZABLE`) and draws the app's frontmost Yore window, frame
  included, inside it.
- `startPackagedSession` boots `createDesktopRuntime`, the desktop host
  services, a catalog VFS over a SQLite user FS, and `startAppProviders` (every
  app manifest), then `openApp(initialApp)`.
- `sdk/system/files/internal/files-binding.ts` already routes the public Files
  API to whichever filesystem the host binds; an operation the bound filesystem
  lacks already raises `ENOTSUP`.
- SDL3 provides borderless windows, a hit-test callback
  (`SDL_SetWindowHitTest`) for drag and resize regions, minimize/maximize, and
  focus events (already handled in `metal.mm`).

## Approaches

**A. A single-app runtime composed from what the app imports (chosen).** A new
composition sets up the window system, lifecycle, the host-filesystem backend
and the host services the app's code imports, each bound lazily on first use;
anything unbound fails loudly. The package's import graph then decides what
ships.

B. Keep `createDesktopRuntime` and disable parts (today's approach). Cheap, but
the desktop composition and every manifest still ship. Rejected: misses the goal.

C. A manifest list of required services per app. Explicit, but drifts from the
code and needs every manifest edited. Rejected.

## Decided

- One OS window per top-level Yore window; menus/popovers as borderless child
  windows.
- Active/inactive follows macOS focus; Dock icon, app menu, ⌘Q, ⌘`.
- Approach A.
- Private app data in `~/Library/Application Support/Yore/<app id>`.
- Real files, real filesystem, no Yore VFS standalone; Files API has
  backends.
- Named-folder API; all hard-coded `/Home` paths removed; no migration.
- Native NSOpenPanel/NSSavePanel standalone, including document Move/Export.
- Drafts kept, in the app data folder (option b).
- Identity and system preferences shared across standalone apps.
- TypeScript apps slimmed first; Wrench packages later.
- Scope: the repo's apps only.
- The macOS menu bar is generated from the focused window's commands.

## Plans

1. Named folders (`docs/superpowers/plans/2026-11-24-named-folders.md`).
2. Host-filesystem backend and native Open/Save panels.
3. Native windows: borderless OS windows, frame hit-testing, focus, per-window
   platform features, sheets and utility windows.
4. Mac app integration: bundle identity and file types, the menu bar from
   commands, open-while-running, quit with unsaved documents, entitlements.
5. Single-app runtime and the shared settings store.

## Builder calls (made while writing, open to correction)

- **Window host:** SDL3 in `sdk/platform/native/skia/metal.mm`, grown from one
  window to many; not the AppKit feasibility addon. If a physical titlebar
  drag or live resize starves the Bun loop, work stops and that is reported:
  no shipping a known stall, no in-process AppKit pump.
- **Scope of the path removal:** `sdk/` and `shell/` too (about 100 more
  files: the document library root, the Startup folder, dialog start folders,
  Wren Help examples), not only `apps/`.
- **Whole-filesystem uses** (Wine's `Z:`, Machines' 9p share, DOSBox mounts,
  pickers rooted at `/Home`) use the `home` folder: `/Home` on the VFS, `~` on
  the host.
- **A Wrench app's own `.wap`** loads from the package's resources, not through
  a catalog VFS.

## Constraints and risks

- **AppKit window tracking.** A titlebar drag or live resize enters AppKit's
  tracking loop, which can starve the Bun event loop
  (`sdk/platform/native/macos-host/README.md` leaves physical drag/resize as an
  open gate). The window host must keep rendering and input sane during a drag,
  and this must be measured with a real drag, not synthetic events.
- **Shadows and rounded corners.** A borderless macOS window may lose the
  system shadow. The Yore frame's own look decides; verify visually.
- **Hit-test ownership.** Yore decides which pixels are titlebar, edges and
  buttons (`buildWindowChrome`), so the hit-test answer must come from the
  laid-out frame, not fixed sizes, and update when the frame look changes
  (compact/utility titlebars, `noResize`).
- **Window-system policy stays shared.** Activation order, modal parents,
  owned windows (DockLayout floats, sheets) are shared policy; the native host
  only realizes them (`.claude/rules/platform-layering.md`).
- **Browser and desktop unchanged in behaviour.** Their Files backend is the
  VFS; only the folder lookups replace literals.

## Left to the builder

- Exact Files API names for the folder lookup (`sdk/system/files.ts`, generated
  into Wren too) and how "the calling app" is known (caller context).
- How child surfaces (menus, popovers, tooltips) map to child OS windows and
  how their positioning uses screen coordinates.
- The bundle's Dock icon (from the app's manifest icon) and menu wording.
- The order of work, measurements and tests, per the plan.

## Verification

- A packaged Calc and Glyphs: no macOS title bar; drag, resize, minimize, zoom
  and close from the Yore frame act on the real window; clicking another Mac
  app paints the frame inactive; ⌘Q and ⌘` work. Screenshots of each.
- A multi-window app (a dialog, a menu hanging past the edge) shows separate OS
  windows.
- Text in a standalone package opens and saves a real file in `~/Documents`
  through the native panels; its History shows as unavailable.
- Module count and binary size for Calc and Glyphs before and after.
- Browser and full desktop: existing tests plus a visual check that apps still
  find their data under `/Home/Library/<app id>`.
