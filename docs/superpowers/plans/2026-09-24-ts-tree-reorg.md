# Reorganizing the TypeScript tree so Wren can mirror it

**Status:** plan, awaiting Eric's review. Nothing moves until § 5 is answered.
**Date:** 2026-09-24
**Branch of record:** `wrench-integration` at `53ea9ae3b`; G0's VM module-import
plumbing (`wren-gen-g0`, one commit, `dae1abf42`) is the only in-flight change
that touches paths named here.
**Scope:** every module under `js/` and `sdk/`; the public/internal convention
the Wren binding generator reads; the codemod, commit sequence and gate
changes that get us there. Not in scope: any behavior change, any API
rename beyond what a path forces, the deferred Bun-workspace plan
([2026-08-16](./2026-08-16-yoreui-internals-and-packages.md), whose
`@yore/*` bare specifiers cannot load under the no-build-step rule — its
directory section is superseded by § 2; its primitive refactor is untouched).

## 0. Summary

The generator derives a Wren module's import path and class name from the
TypeScript file's path: `sdk/system/files.ts` → `import "system/files" for
Files`. So the tree IS the public Wren library layout, and today's tree
cannot be it: 110 grab-bag files sit directly under `js/`, one service is
split across `js/network/`, `js/buzz/presence.ts` and `js/net-fs/`, the
toolkit's 44 top-level files mix `toolkit.ts` with `mounted-slider-controller.ts`,
and nothing says which module a program may import.

The proposal, in one screen:

```text
sdk/std/        pure library — imports nothing but vendor       (Wren: "std/…")
sdk/gui/        the toolkit                                     (Wren: "gui/…")
sdk/system/     system services: one per machine, always on     (Wren: "system/…")
sdk/net/        network library objects a program creates       (Wren: "net/…")
sdk/lib/        other library objects a program creates         (Wren: "lib/…")
sdk/wren/       the Wren VM, language service, generator, generated/, runtime/
sdk/platform/   private browser realization (renderer, vendors, mechanisms)
apps/<id>/      the 88 programs (was js/apps)
shell/          the desktop session: boot, desktop, taskbar, file-manager chrome
```

**Public vs internal is a path rule, not a tag.** A `.ts` file under
`sdk/{std,gui,system,net,lib}` whose path has no `internal/` segment is
public: programs may import it, and the generator emits a Wren module for
it. Everything under an `internal/` directory, all of `sdk/platform/`, all
of `sdk/wren/` and all of `shell/` is private. A public module that has no
Wren surface (`system/windows/mount`, `system/documents`) carries a
file-level `@wren-hidden`. The class name is the PascalCased basename
(`file-picker` → `FilePicker`); brands override with `@wren-name`
(`yorenet.ts` → `YoreNet`). A class assembled from several files is one
public file that re-exports its internals (`system/dialog.ts` re-exports
`dialog/internal/file-picker.ts`), so the generator follows re-exports and
never needs a second opt-in. Precisely: a re-export from an `internal/`
path is generated in the re-exporting module; a re-export of another
*public* module (`toolkit.ts` re-exporting `each.ts`) is not, so nothing
is generated twice.

**Dependency direction** (each tier imports only tiers above it in this list):

```text
sdk/std → sdk/platform → sdk/gui → sdk/system → sdk/net, sdk/lib → sdk/wren → apps → shell
```

`sdk/platform` keeps its `import type` edge to `sdk/gui` (platform-layering
rule). `sdk/wren` sits above `sdk/system` because the VM's generated
adapters call every service; the one edge the other way (the registry
listing droplets as apps) is inverted in § 4.1 (10). `shell/` may import anything, internals included: it is the
composition root, not an API. `apps/` import public modules only.

**Migration** is mechanical: a committed old→new map, a TypeScript 6 codemod
that runs `git mv` and rewrites every specifier, paired commits per area
(pure move, then import fix), no shims, one freeze day on
`wrench-integration`. It lands before G0's generator PR, because the
generator reads this layout; G0's one plumbing commit rebases trivially.

## 1. Inventory of today's tree

Counts are production files (tests excluded); "apps" is how many of the 88
app directories import the module, "js" how many non-app files do.

### 1.1 `js/` top level — 110 files, no structure

| Group (my classification) | Files | Role | Consumers |
|---|---|---|---|
| App/window lifecycle | `app-registry` (1547 lines), `app-mount` (993), `gui-app` (602), `window-actions` (595), `window-geom-store`, `window-size-plan`, `window-snap-prefs`, `state` | system service | apps 75 (`gui-app`), 29, 22, 13; js 44, 22 |
| Document windows | `document-window` (848), `document-history`, `document-restore`, `doc-export`, `doc-export-record`, `follow-by-id`, `linked-history`, `undo-history` (500), `version-history`, `history-float-placement`, `float-owner-follow` | system service + pure history | apps 10, 10 (`follow-by-id`), 8 (`undo-history`) |
| Dialogs & pickers | `dialog` (905), `file-picker` (487), `run-dialog` (574), `open-with-dialog`, `properties-window`, `quick-look` (639) | system service / shell chrome | apps 33 (`dialog`), 14 (`file-picker`) |
| File manager chrome | `folder-view` (1258), `path-bar`, `places-tree`, `icon-menu`, `drop-action`, `external-drop`, `file-transfer` | shared UI over the VFS | filer, desktop, picker |
| File handling | `file-opener`, `file-creator`, `file-actions`, `file-handlers`, `type-detect`, `magic`, `magic-core`, `magic-worker` | system service | apps 4, js 9 |
| Identity | `identity`, `identity-storage`, `identicon`, `screen-names`, `address-book` | system service | apps 12, js 36 |
| Preferences & environment | `app-state` (per-app storage), `accent-prefs`, `anim-speed`, `cursor`, `cursor-colors`, `font-families`, `mobile`, `ui-environment`, `boot-flags` | system service | apps 22 (`ui-environment`), 10 (`app-state`), 9 (`mobile`) |
| Audio / speech | `audio`, `system-sounds`, `midi-playback` (+ `tts/`) | system service | apps 6 |
| Messaging | `bus`, `notify`, `keyboard`, `clipboard`, `url-schemes`, `activity`, `awareness`, `awareness-model`, `awareness-state`, `resource-lock`, `host-commands` | system service | apps 17 (`bus`), 6, 5, 5 |
| Pure leaves | `time`, `errors`, `diff-lines`, `fts`, `markdown`, `pixel-draw`, `fancytext`, `code-editor-commands`, `command-palette` | pure | apps 10 (`time`), 9 (`errors`) |
| Engine hosting | `emscripten-slot`, `emscripten-types`, `engine-boot-gate`, `make-worker`, `guest-services`, `ninep-tcp` | library / vnet-internal | apps 5, 3 |
| Yore Shell commands | `ssh-client`, `ifconfig-command`, `ping-command` | library | terminal |
| Desktop / boot / session | `main`, `boot-session`, `boot-readout`, `bootstrap-ui`, `bsod`, `startup`, `system-defaults` (882), `preview-stamp`, `screensaver-orchestrator`, `screensaver-runner`, `virtual-desktops`, `window-shortcuts`, `meta-tracker`, `long-press`, `dev-hmr`, `dev-hmr-client`, `canvas-grid`, `desktop-obstacles`, `clipart`, `icon-glyph` | shell (mostly) | js only, except `canvas-grid` (apps 10), `desktop-obstacles` (6), `icon-glyph` (2) |

Messy parts: the file names carry no layer (`state.ts` is "shared
cross-module state", imported by five apps); `ui-environment.ts` is a
19-line shim over the platform that 22 apps import to hand a dialog its
environment; `app-state.ts` imports three app modules (`apps/egg/state`,
`apps/egg/graveyard`, `apps/groove/store`); `app-registry.ts` imports every
manifest, so the *service* every app calls is also the shell's app table.

### 1.2 `js/` service and library directories

| Dir | Files | Role | Consumers (apps / js) | Notes |
|---|---|---|---|---|
| `vfs/` | 23 | system service (files) | 41 / 59 | apps also import `entries`, `open-write`, `iso-mount`, `plugins/classic-mac/basilisk-sidecars` |
| `network/` | 4 | system service (YoreNet fabric) + its tray/status chrome | 12 / 26 | chrome lives here only for e2e.yml's `guest` path filter (#843) |
| `net-fs/` | 11 | system service (Neighbors) | 5 / 13 | apps import `identity`, `hostnames` |
| `net-web/` | 17 | system service (`yore://` hosting, always on) | 3 / 3 | |
| `vnet/` (+`overlay/`, `proxy/`, `wan/`) | 68 | system service (virtual network) + sockets | 3 / 21 | sockets are library objects; the stack is a service |
| `buzz/` (+`proxy/`) | 25 | presence roster (system), chat rooms (library), IRC/OSCAR gateway (system) | 3 / 1 | `protocol.ts` imports `apps/buzz/manifest.ts` and `store.ts` |
| `mail/` | 5 | system service (YorePost) + preview-renderer registry | 2 / 0 | `store.ts`/`protocol.ts` import `apps/mail/mail-model` |
| `nostr/` | 9 | system service | 2 / 3 | |
| `yorelink/` | 8 | library object (collab session) + invite crypto (pure) + share dialogs | 7 / 1 | |
| `folder-sync/` | 16 | system service (sync) + its tray/status chrome | 1 / 2 | |
| `packages/` | 15 (+6 manifests) | system service (disc packages) | 6 / 2 | |
| `scripting/` | 9 | system service (droplets, dictionary, system events, permissions) | 5 / 14 | |
| `kernel/` (+`wasi/`), `tty/` | 14 + 3 | system service (WASI processes) | 6 / 8 | apps import `wasi/futex` (10 files) |
| `shell/`, `ash/` | 6 + 5 | Yore Shell interpreter (library) | 1 / 1 | the name collides with "the desktop shell" |
| `shell-server/` | 15 | system service (ssh/telnet host) | 2 / 1 | |
| `linux/` | 15 (+1 `.js`) | Linux guest engine host | 2 / 2 | imports `apps/machines/disk-overlay.ts` (4×) |
| `wasm-worker/`, `guest-ctl/`, `guest-agent/` | 13 + 3 + 1 | emulator worker harness (library) | 2 / 0 | |
| `wasm-fs/`, `sync-fs/` | 2 + 3 | VFS → MEMFS bridges (library) | 5 / 0 | two dirs, one concern |
| `card-engine/` | 4 | pure deck/history + persist/sfx (library) | 2 / 0 | |
| `lib/` | 2 | toy-shell (library) | 9 / 0 | a grab-bag name with one thing in it |
| `tts/` (+`voices/`) | 13 | system service (speech) | 3 / 1 | |
| `components/` | 1 | `seek-bar` (a self-contained element) | 2 / 0 | the last classic component |
| `chirp/`, `beacon/`, `blog/` | 10 + 6 + 2 | app-internal code hoisted by mistake | 1 / 0 each | `chirp/*` imports `apps/chirp/store`; `beacon/rss` imports `blog/` |
| `gecko/` | 5 | Surf's Gecko controller | 1 / 0 | vendors already hold `gecko-*` |
| `stuffit/` | 3 `.js` | wasm glue (Archiver) | 1 / 0 | |
| `wren/` (+`bindings/`, `language/`, `stdlib/`) | 91 | Wren VM, worker, language service, debugger, hand descriptors | 6 / 37 | G0 deletes `stdlib/*` and adds `gen/`, `generated/` |
| `wrench-runtime/` (+`controls/`, `model/`) | 84 | the run-time host for Wren programs (Form, Control, Program, made-app) | 1 / 1 | G1 regenerates `controls/*` from widgets |
| `desktop/`, `taskbar/`, `window-manager/`, `window-effects/`, `cyber-fx/` | 4 + 12 + 8 + 1 + 4 | shell — except `taskbar/tray.ts` (apps 15) and `window-manager/{window-instance,window-policy-state,index}` (apps 14, 11, 11) | | the tray *model* is app API; the taskbar that draws it is not |
| `system/` | 1 | `transpile.ts`, the headless twin of `sw.js` | 0 / 0 | the name I want for services is taken by one build-infra file |

### 1.3 `sdk/`

| Dir | Files | Role | Notes |
|---|---|---|---|
| `gui/` top level | 44 | toolkit public surface **and** internals side by side | apps import `toolkit` (340 files), `reactive` (87), `view` (82), `menu` (33), `widget-kernel` (18), `card-table` (10), `shortcuts` (7), `color-scheme`, `each`, `design-surface-geom`, `drag-reorder`, `property-font`, `inline-completion`, `test-environment`; the other ~28 (`mounted-*`, `check-transaction`, `split-divider`, …) are internals with no marker |
| `gui/widgets/` | 135 | widget implementations | private by convention only; one app imports `widgets/window-body.ts`, one imports `internal/window-frame/frame-node.ts` |
| `gui/internal/window-frame/` | 10 | the one dir already named as private | |
| `gui/fixtures/` | 10 | test fixtures | |
| `platform/` top level | 76 | mechanisms (audio, storage, input, lifecycle, window, clipboard, canvas, …) | 48 app files import 13 of them directly: `lifecycle` (26), `storage` (24), `input` (24), `audio` (15), `canvas` (13), `viewport`, `display`, `system-info`, `scheduling`, `tab`, `code-editor-collaboration`, `rich-text`, `ui-environment` |
| `platform/renderer/` | 107 | DOM/Skia realization + closed contracts | apps import `renderer/types.ts` (25), `canvas-values-contract` (10), `vector-canvas-contract` (3) and a tail of one-offs (`skia-*`, `yoga-layout`, `base-styles` — internals) |
| `platform/vendors/` | 33 | vendored engine hosts | 13 app files import worker hosts (wine, machines, executor, scummvm, dosbox, tic80, …) |
| `platform/types/` | 1 | `browser.ts` | |

Messy parts: the toolkit's public surface is "whatever apps happen to
import"; `sdk/platform` is documented as private but 38 apps reach into it,
and the value contracts they legitimately need (`canvas-values-contract`,
`renderer/types`) have no public home; `reactive.ts` (the `Signal` the brief
puts in the pure library) is a toolkit file.

### 1.4 Cross-cutting

- 14 non-app files import `js/apps/**` (§ 4.1 lists each with its fix).
- Tests are co-located (`424` under `js/`, `200` under `sdk/`) and move with
  their modules.
- Path-bearing artifacts outside the tree: `boot.js:54`, `sw.js:198`,
  `vite.config.mts:13,221,237` (`/js/ui` is a dead path — the dir does not
  exist), `dev-server.py`, 5 tsconfigs, `package.json` globs, 17
  `scripts/check-*.mjs` with path literals, 249 `/js/…` references in
  `scripts/e2e/`, 13 workflows, `scripts/build-help-index.mjs`'s category
  map, `CLAUDE.md` (120 path mentions) and 16 rules files (§ 4.5).

## 2. The target tree

### 2.1 Rules

1. **Areas.** `sdk/std`, `sdk/gui`, `sdk/system`, `sdk/net`, `sdk/lib` are
   the public areas; `sdk/wren`, `sdk/platform`, `shell`, `apps` are not.
   A module joins `system` only if it exists once per machine and runs
   whether or not a program does; `net`/`lib` only if a program constructs
   and disposes it; `std` only if it has no effect outside the program.
2. **Public = no `internal/` segment.** `sdk/system/files.ts` and
   `sdk/system/files/follow.ts` are public; `sdk/system/files/internal/user-fs.ts`
   is not. A gate (§ 4.4) rejects an `apps/**` import of any path with an
   `internal/` segment, of `sdk/platform/**` (delete-only ledger for the 13
   modules apps use today), of `sdk/wren/**` except its public tooling
   modules, and of `shell/**`.
3. **One public file = one Wren module = one class** named by the
   PascalCased basename. Hyphens split words (`file-picker` → `FilePicker`).
   `@wren-name` overrides brands. `@wren-hidden` at file level marks a
   public TypeScript module with no Wren surface. Several files that form one
   class are re-exported from the public file. This retires `@wren-service`
   (§ 5, question 3), and it renames four of G0's classes to their
   basenames: `VFS` → `Files`, `App` → `Apps`, `Win` → `Windows`,
   `Timer` → `Timers` (`Timers.after(…)`). Decision 1 (no back-compat)
   covers it; G0 adopts the basenames rather than carrying `@wren-name`.
4. **The generator's input is exactly the public set** of
   `sdk/{std,gui,system,net,lib}` plus hand-written `.wren` files at the
   mirrored path (`sdk/std/json.wren` → `import "std/json" for JSON`).
   VM plumbing `.wren` (`runtime.wren`, `ensure.wren`) lives in `sdk/wren/`
   and is not a module.
5. **`Signal` is std.** `sdk/gui/reactive.ts` → `sdk/std/signal.ts`;
   `toolkit.ts` keeps re-exporting `signal`/`computed`/`effect`, so no app
   changes. (§ 5, question 2.)
6. **Chrome leaves services.** A service's tray icon or status window is a
   shell subscriber (`shell/tray/yorenet.ts`), as CLAUDE.md already says of
   YoreNet. Filters that keyed on the service dir (#843) key on the
   service's public file instead.
7. **Names are single lowercase words where a word exists.** `files` not
   `vfs`, `speech` not `tts`, `neighbors` not `net-fs`, `web` not `net-web`,
   `storage` not `app-state`, `desktops` not `virtual-desktops`. Hyphens
   remain where the concept is two words (`shell-server`, `chat-proxy`,
   `toolkit-app`).
8. **Everything else is a move.** No file is merged, split or renamed
   beyond its path in this plan, except the eight seams in § 4.1.

### 2.2 The tree

```text
sdk/
  std/          signal errors time timers* diff fuzzy fts pixel identicon json.wren
  gui/          toolkit view menu card-table shortcuts color-scheme each widget-kernel commands
                design-surface-geom drag-reorder property-font inline-completion
                code-editor-commands command-palette seek-bar test-environment
                internal/{widgets,window-frame,fixtures,…the 28 internals}
  system/       apps windows desktops documents dialog notify tray keyboard bus clipboard storage
                appearance environment identity contacts files icons audio midi speech screensaver
                awareness locks commands urls wallpaper scripting packages kernel shell-server
                yorenet presence neighbors web nostr mail chat-proxy sync vnet settings*
                <name>/internal/…  and public sub-modules:
                  windows/mount windows/toolkit-app files/follow (@wren-hidden)
                  mail/previews (@wren-hidden)  scripting/dictionary  kernel/futex (@wren-hidden)
                (file-picker, file-opener, type-detect, iso-mount are re-exported by their
                 public file, so `Dialog.pickPath`, `Files.open`, `Files.kind`, `Files.mountIso`)
  net/          room* chat yorelink socket fetch* ssh
                yorelink/invite yorelink/share (@wren-hidden)
  lib/          history markdown toy-shell cards/{deck,history,persist,sfx} emscripten wasm-fs emulator/… linux/… sh/… blog/… clipart fancytext
                history/linked (@wren-hidden)
  wren/         index vm-worker worker-client droplets … language/ bindings/ gen/* generated/* runtime/ (was wrench-runtime)
  platform/     unchanged, plus transpile.ts (was js/system/transpile.ts) and vendors/stuffit/
apps/           the 88 apps, unchanged inside; chirp/, beacon/, surf/gecko/, machines/guest-agent/ take back their hoisted dirs
shell/          main boot-session boot-readout bootstrap-ui bsod startup system-defaults preview-stamp
                screensaver-runner window-shortcuts meta-tracker dev-hmr dev-hmr-client cyber-fx/
                desktop/ taskbar/ run-dialog file-manager/ (folder-view path-bar places-tree icon-menu
                quick-look properties-window open-with-dialog drop-action external-drop version-history)
                tray/{yorenet,yorenet-status,sync,sync-status}
```

`*` = does not exist yet; named by the coverage track (G0 `timers`, G6a
`fetch`, G6b `room`, G6d `settings` — one module, `Settings.screensaver`,
`Settings.appearance`, … re-exported from `settings/internal/<panel>.ts`)
and placed here so those phases create files at their final paths.

`file-manager/` is in `shell/`, not `sdk/system/files/`, because it is chrome
(Filer, the desktop and the picker share it) and its two program consumers
are Filer and the picker. Filer importing `shell/file-manager/*` is the one
sanctioned `apps → shell` edge, ledgered like the platform imports; the
picker (`system/dialog`) importing it is a `system → shell` edge that
inverts in § 4.1 (7) by moving the picker's browse view into
`sdk/system/dialog/internal/`. If that inversion is judged too costly, the
alternative is `sdk/system/files/internal/ui/` with Filer importing a public
`system/files/browser` — say which (§ 5, question 6).

### 2.3 Mapping: `js/` top level

| Old | New | Kind |
|---|---|---|
| `js/main.ts` | `shell/main.ts` | shell |
| `js/boot-session.ts`, `boot-readout.ts`, `bootstrap-ui.ts`, `bsod.ts`, `startup.ts`, `system-defaults.ts`, `preview-stamp.ts`, `screensaver-runner.ts`, `window-shortcuts.ts`, `meta-tracker.ts`, `dev-hmr.ts`, `dev-hmr-client.ts` | `shell/<same>.ts` | shell |
| `js/run-dialog.ts` | `shell/run-dialog.ts` | shell |
| `js/folder-view.ts`, `path-bar.ts`, `places-tree.ts`, `icon-menu.ts`, `quick-look.ts`, `properties-window.ts`, `open-with-dialog.ts`, `drop-action.ts`, `external-drop.ts`, `version-history.ts` | `shell/file-manager/<same>.ts` | shell (see § 2.2 note) |
| `js/boot-flags.ts`, `mobile.ts`, `ui-environment.ts` | `sdk/system/environment.ts` re-exports; files → `sdk/system/environment/internal/` | system, `@wren-hidden` |
| `js/app-registry.ts` | `sdk/system/apps.ts` (service) + `sdk/system/apps/internal/` after § 4.1 (1) splits the manifest table into `shell/app-table.ts` | system |
| `js/window-actions.ts` | `sdk/system/windows.ts` | system |
| `js/app-mount.ts` | `sdk/system/windows/mount.ts` | system, `@wren-hidden` |
| `js/gui-app.ts` | `sdk/system/windows/toolkit-app.ts` | system, `@wren-hidden` |
| `js/window-manager/*` (8), `window-geom-store.ts`, `window-size-plan.ts`, `window-snap-prefs.ts`, `state.ts`, `float-owner-follow.ts` | `sdk/system/windows/internal/` | system-internal |
| `js/virtual-desktops.ts` | `sdk/system/desktops.ts` | system |
| `js/document-window.ts` | `sdk/system/documents.ts` | system |
| `js/document-history.ts`, `document-restore.ts`, `doc-export.ts`, `doc-export-record.ts`, `history-float-placement.ts` | `sdk/system/documents/internal/` | system-internal |
| `js/follow-by-id.ts` | `sdk/system/files/follow.ts` | system, `@wren-hidden` |
| `js/undo-history.ts` | `sdk/lib/history.ts` (imports `gui/history-timeline`, so not std) | library |
| `js/linked-history.ts` | `sdk/lib/history/linked.ts` | library, `@wren-hidden` |
| `js/dialog.ts` | `sdk/system/dialog.ts` (also re-exports `pickPath`) | system |
| `js/file-picker.ts` | `sdk/system/dialog/internal/file-picker.ts` | system-internal |
| `js/notify.ts` | `sdk/system/notify.ts` | system |
| `js/keyboard.ts` | `sdk/system/keyboard.ts` | system |
| `js/bus.ts` | `sdk/system/bus.ts` | system |
| `js/clipboard.ts` | `sdk/system/clipboard.ts` | system |
| `js/url-schemes.ts` | `sdk/system/urls.ts` | system |
| `js/app-state.ts` | `sdk/system/storage.ts` (after § 4.1 (2)) | system |
| `js/accent-prefs.ts`, `anim-speed.ts`, `cursor.ts`, `cursor-colors.ts`, `font-families.ts`, `js/window-effects/prefs.ts` | `sdk/system/appearance.ts` re-exports; files → `sdk/system/appearance/internal/` | system |
| `js/identity.ts` | `sdk/system/identity.ts` | system |
| `js/identity-storage.ts`, `screen-names.ts` | `sdk/system/identity/internal/` | system-internal |
| `js/identicon.ts` | `sdk/std/identicon.ts` | pure |
| `js/address-book.ts` | `sdk/system/contacts.ts` | system |
| `js/audio.ts` | `sdk/system/audio.ts` | system |
| `js/system-sounds.ts` | `sdk/system/audio/internal/system-sounds.ts` | system-internal |
| `js/midi-playback.ts` | `sdk/system/midi.ts` | system |
| `js/activity.ts`, `awareness.ts`, `awareness-model.ts`, `awareness-state.ts` | `sdk/system/awareness.ts` re-exports; files → `sdk/system/awareness/internal/` | system |
| `js/resource-lock.ts` | `sdk/system/locks.ts` | system |
| `js/host-commands.ts` | `sdk/system/commands.ts` | system |
| `js/screensaver-orchestrator.ts` | `sdk/system/screensaver.ts` | system |
| `js/canvas-grid.ts`, `desktop-obstacles.ts` | `sdk/system/wallpaper.ts` re-exports; files → `sdk/system/wallpaper/internal/` | system |
| `js/file-opener.ts`, `type-detect.ts`, `magic.ts`, `magic-core.ts`, `magic-worker.ts` | `sdk/system/files/internal/`; `files.ts` re-exports `openFile`/`detectKind` | system-internal |
| `js/file-creator.ts`, `file-actions.ts`, `file-handlers.ts`, `file-transfer.ts` | `sdk/system/files/internal/` | system-internal |
| `js/time.ts` | `sdk/std/time.ts` | pure |
| `js/errors.ts` | `sdk/std/errors.ts` (`YoreError`; `@wren-hidden` — Wren aborts carry strings) | pure |
| `js/diff-lines.ts` | `sdk/std/diff.ts` | pure |
| `js/fts.ts` | `sdk/std/fts.ts` | pure |
| `js/markdown.ts` | `sdk/lib/markdown.ts` (imports `renderer/base-styles`, so not std) | library |
| `js/pixel-draw.ts` | `sdk/std/pixel.ts` | pure |
| `js/fancytext.ts`, `clipart.ts` | `sdk/lib/fancytext.ts`, `sdk/lib/clipart.ts` | library, `@wren-hidden` |
| `js/code-editor-commands.ts`, `command-palette.ts`, `long-press.ts` | `sdk/gui/` (`long-press` → `sdk/gui/internal/`) | toolkit |
| `js/icon-glyph.ts` | `sdk/system/icons.ts` (imports the VFS, so not gui) | system, `@wren-hidden` |
| `js/components/seek-bar.ts` | `sdk/gui/seek-bar.ts` | toolkit (port candidate) |
| `js/emscripten-slot.ts`, `emscripten-types.ts`, `engine-boot-gate.ts` | `sdk/lib/emscripten.ts` re-exports; files → `sdk/lib/emscripten/internal/` | library, `@wren-hidden` |
| `js/make-worker.ts` | `sdk/platform/make-worker.ts` | platform |
| `js/guest-services.ts`, `ninep-tcp.ts` | `sdk/system/vnet/internal/` | system-internal |
| `js/ssh-client.ts` | `sdk/net/ssh.ts` | library |
| `js/ifconfig-command.ts`, `ping-command.ts` | `sdk/lib/sh/internal/commands/` | library-internal |
| `js/system/transpile.ts` | `sdk/platform/transpile.ts` | platform |

### 2.4 Mapping: `js/` directories

| Old | New | Kind |
|---|---|---|
| `js/apps/**` | `apps/**` (contents unchanged) | programs |
| `js/desktop/`, `js/taskbar/` (minus `tray.ts` model), `js/cyber-fx/` | `shell/desktop/`, `shell/taskbar/`, `shell/cyber-fx/` | shell |
| `js/taskbar/tray.ts` | split (§ 4.1 (4)): model → `sdk/system/tray.ts`; drawing stays `shell/taskbar/tray.ts` | system + shell |
| `js/window-effects/` | folded into `sdk/system/appearance/internal/` | |
| `js/vfs/index.ts` | `sdk/system/files.ts` | system |
| `js/vfs/entries.ts`, `open-write.ts`, `iso-mount.ts` | `sdk/system/files/internal/`, re-exported from `files.ts` | system-internal |
| `js/vfs/{backends,plugins}/**`, `broadcast`, `host-mount`, `iso-builder`, `iso9660`, `mime`, `mounters`, `static-fs`, `user-fs`, `user-write-policy`, `versions-policy` | `sdk/system/files/internal/` | system-internal |
| `js/network/index.ts` | `sdk/system/yorenet.ts` (`@wren-name YoreNet`) | system |
| `js/network/presence.ts` | `sdk/system/presence/internal/protocol.ts` | system-internal |
| `js/network/tray.ts`, `status-window.ts` | `shell/tray/yorenet.ts`, `shell/tray/yorenet-status.ts` | shell |
| `js/buzz/presence.ts` | `sdk/system/presence.ts` | system |
| `js/buzz/net.ts`, `protocol.ts`, `sounds.ts`, `debug.ts` | `sdk/net/chat.ts` (+ `chat/internal/`) after § 4.1 (3) | library |
| `js/buzz/service.ts`, `proxy/**` | `sdk/system/chat-proxy.ts` + `chat-proxy/internal/` | system |
| `js/net-fs/index.ts` | `sdk/system/neighbors.ts` | system |
| `js/net-fs/identity.ts`, `hostnames.ts` | `sdk/system/neighbors/{identity,hostnames}.ts` | system (public sub-modules) |
| `js/net-fs/*` rest | `sdk/system/neighbors/internal/` | |
| `js/net-web/index.ts` | `sdk/system/web.ts` | system |
| `js/net-web/{storage,config,request-log,render,protocol}.ts` | `sdk/system/web/<same>.ts` | system (public sub-modules, `@wren-hidden` where TS-only) |
| `js/net-web/*` rest | `sdk/system/web/internal/` | |
| `js/vnet/index.ts` | `sdk/system/vnet.ts` | system |
| `js/vnet/{overlay,proxy,wan}/**`, rest | `sdk/system/vnet/internal/` (+ `vnet/wan/config.ts` public, e2e reads it) | |
| socket API (today inside `vnet/`) | `sdk/net/socket.ts` | library |
| `js/mail/api.ts` + `net.ts` | `sdk/system/mail.ts` re-exports both | system |
| `js/mail/preview-renderers.ts` | `sdk/system/mail/previews.ts` | system, `@wren-hidden` |
| `js/mail/store.ts`, `protocol.ts` | `sdk/system/mail/internal/` (+ `apps/mail/mail-model.ts` hoisted here, § 4.1 (3)) | |
| `js/nostr/index.ts` | `sdk/system/nostr.ts` | system |
| `js/nostr/*` rest | `sdk/system/nostr/internal/` (`relays`, `nip05`, `blossom`, `audit`, `ensure` re-exported) | |
| `js/yorelink/y-session.ts` | `sdk/net/yorelink.ts` (`@wren-name YoreLink`) | library |
| `js/yorelink/invite.ts`, `share-dialogs.ts` | `sdk/net/yorelink/invite.ts`, `share.ts` (`@wren-hidden`) | |
| `js/yorelink/*` rest | `sdk/net/yorelink/internal/` | |
| `js/folder-sync/index.ts` | `sdk/system/sync.ts` | system |
| `js/folder-sync/tray.ts`, `status-window.ts` | `shell/tray/sync.ts`, `sync-status.ts` | shell |
| `js/folder-sync/*` rest | `sdk/system/sync/internal/` (`invite` public) | |
| `js/packages/install.ts` | `sdk/system/packages.ts` | system |
| `js/packages/*` rest, `manifests/` | `sdk/system/packages/internal/` (`status`, `gz`, `registry`, `files-install`, `file-store` re-exported) | |
| `js/scripting/system-events.ts`, `permissions.ts`, `droplet-manifest.ts` | `sdk/system/scripting.ts` re-exports | system |
| `js/scripting/droplets.ts` | `sdk/wren/droplets.ts` (the runner needs the VM; § 4.1 (10)) | tooling |
| `js/scripting/dictionary.ts`, `dictionary-model.ts`, `object-model-doc.ts`, `safe-jsonable.ts`, `vfs-script-events.ts` | `sdk/system/scripting/dictionary.ts` (public) + `scripting/internal/` | |
| `js/kernel/index.ts` | `sdk/system/kernel.ts` | system |
| `js/kernel/wasi/futex.ts` | `sdk/system/kernel/futex.ts` | system, `@wren-hidden` |
| `js/kernel/*` rest, `js/tty/` | `sdk/system/kernel/internal/` | |
| `js/shell/`, `js/ash/` | `sdk/lib/sh/` (`sh.ts` = today's `shell/index.ts`; rest `sh/internal/`) | library |
| `js/shell-server/index.ts` | `sdk/system/shell-server.ts` | system |
| `js/shell-server/*` rest | `sdk/system/shell-server/internal/` (`config` public) | |
| `js/linux/disk-journal-store.ts` | `sdk/system/files/internal/` (VFS persistence the VFS imports; § 4.1 (9)) | system-internal |
| `js/linux/` rest | `sdk/lib/linux/` (`linux.ts` = `kernel-service`; rest `internal/`) after § 4.1 (5) | library, `@wren-hidden` |
| `js/wasm-worker/`, `js/guest-ctl/` | `sdk/lib/emulator/` (`emulator.ts` = `worker-host`; rest `internal/`) | library, `@wren-hidden` |
| `js/guest-agent/` | `apps/machines/guest-agent/` | app-internal |
| `js/wasm-fs/`, `js/sync-fs/` | `sdk/lib/wasm-fs.ts` re-exports; files → `sdk/lib/wasm-fs/internal/` | library, `@wren-hidden` |
| `js/card-engine/` | `sdk/lib/cards/{deck,history,persist,sfx}.ts` | library |
| `js/lib/toy-shell*.ts` | `sdk/lib/toy-shell.ts` (+ `toy-shell/internal/types.ts`) | library, `@wren-hidden` |
| `js/tts/index.ts` | `sdk/system/speech.ts` | system |
| `js/tts/*` rest | `sdk/system/speech/internal/` | |
| `js/chirp/`, `js/beacon/` | `apps/chirp/service/`, `apps/beacon/service/` | app-internal |
| `js/blog/` | `sdk/lib/blog/` | library, `@wren-hidden` (`scripts/build-blog-feed.mjs` imports it) |
| `js/gecko/` | `apps/surf/gecko/` | app-internal |
| `js/stuffit/` | `sdk/platform/vendors/stuffit/` | platform |
| `js/wren/**` | `sdk/wren/**` (same shape; `stdlib/` is deleted by G0) | tooling |
| `js/wren/stdlib/json.wren` | `sdk/std/json.wren` | pure |
| `js/wrench-runtime/**` | `sdk/wren/runtime/**` | tooling (§ 5, question 4) |

### 2.5 Mapping: `sdk/`

| Old | New |
|---|---|
| `sdk/gui/reactive.ts` | `sdk/std/signal.ts` |
| `sdk/gui/fuzzy.ts` | `sdk/std/fuzzy.ts` |
| `sdk/gui/widgets/**` | `sdk/gui/internal/widgets/**` |
| `sdk/gui/fixtures/**` | `sdk/gui/internal/fixtures/**` |
| `sdk/gui/{bind-keyed,bind-widget,button-behavior,card-table-geom,check-behavior,check-transaction,dither,dock-layout-model,drag-math,editing-session-contract,floating-layer,focus-scope,history-timeline,input-routing-scope,list-navigation,motion-preference,mounted-check-controller,mounted-check-input,mounted-slider-controller,mounted-slider-input,mounted-window-state,progress-model,semantic-group-scope,slider-behavior,slider-model,split-divider,table-grid-model,window-content-fit}.ts` | `sdk/gui/internal/<same>.ts` |
| `sdk/gui/{toolkit,view,menu,card-table,shortcuts,color-scheme,each,widget-kernel,commands,design-surface-geom,drag-reorder,property-font,inline-completion,test-environment}.ts` | unchanged (public) |
| `sdk/platform/**` | unchanged |

`widget-kernel.ts` stays public only because 18 app files import it; whether
they should is a platform-layering question, not a tree question.

## 3. Wren's import list

One line per public, non-hidden module. `*` = created by a later phase at
this path.

```wren
import "std/signal"    for Signal
import "std/time"      for Time, Date
import "std/timers"    for Timer, TimerHandle          // * G0
import "std/diff"      for Diff
import "std/fuzzy"     for Fuzzy
import "std/fts"       for Fts
import "std/pixel"     for Pixel
import "std/identicon" for Identicon
import "std/json"      for JSON                         // hand-written .wren

import "gui/toolkit"   for Button, Slider, Box, …        // every Widget subclass
import "gui/menu"      for Menu
import "gui/shortcuts" for Shortcuts
import "gui/card-table" for CardTable

import "system/apps"        for Apps
import "system/windows"     for Windows
import "system/desktops"    for Desktops
import "system/documents"   for Documents
import "system/dialog"      for Dialog
import "system/notify"      for Notify
import "system/tray"        for Tray
import "system/keyboard"    for Keyboard
import "system/bus"         for Bus
import "system/clipboard"   for Clipboard
import "system/storage"     for Storage
import "system/appearance"  for Appearance
import "system/identity"    for Identity
import "system/contacts"    for Contacts
import "system/files"       for Files, Entry, WriteHandle
import "system/audio"       for Audio
import "system/midi"        for Midi
import "system/speech"      for Speech
import "system/screensaver" for Screensaver
import "system/awareness"   for Awareness
import "system/locks"       for Locks
import "system/commands"    for Commands
import "system/urls"        for Urls
import "system/wallpaper"   for Wallpaper
import "system/scripting"   for Scripting
import "system/scripting/dictionary" for Dictionary
import "system/packages"    for Packages
import "system/kernel"      for Kernel
import "system/shell-server" for ShellServer
import "system/yorenet"     for YoreNet
import "system/presence"    for Presence
import "system/neighbors"   for Neighbors
import "system/web"         for Web
import "system/nostr"       for Nostr
import "system/mail"        for Mail
import "system/chat-proxy"  for ChatProxy
import "system/sync"        for Sync
import "system/vnet"        for Vnet
import "system/settings"    for Settings                 // * G6d

import "net/room"      for Room                          // * G6b
import "net/chat"      for Chat
import "net/yorelink"  for YoreLink
import "net/yorelink/invite" for Invite
import "net/socket"    for Socket
import "net/fetch"     for Fetch, Response               // * G6a
import "net/ssh"       for Ssh

import "lib/history"       for History
import "lib/markdown"      for Markdown
import "lib/cards/deck"    for Deck
import "lib/cards/history" for History
import "lib/cards/persist" for Persist
import "lib/cards/sfx"     for Sfx
```

Hidden (TypeScript-only) public modules, for completeness: `std/errors`,
`gui/{view,each,widget-kernel,commands,design-surface-geom,drag-reorder,property-font,inline-completion,code-editor-commands,command-palette,seek-bar,test-environment}`,
`system/{environment,icons,windows/mount,windows/toolkit-app,files/follow,mail/previews,kernel/futex,neighbors/*,web/*,vnet/wan/config,shell-server/config,sync/invite}`,
`net/yorelink/share`, `lib/{history/linked,toy-shell,emscripten,wasm-fs,emulator,linux,sh,blog,clipart,fancytext}`.
The two `History` classes (`lib/history`, `lib/cards/history`) collide only
if one program imports both; Wren's `as` handles it.

## 4. Migration

### 4.1 Ten seams to invert first (small semantic PRs, before any move)

Each is a real upward or cross-tier import the map cannot hide.

1. **App table out of the registry.** `js/app-registry.ts` imports every
   `apps/*/manifest.ts`. Split: the registry keeps the service; a new
   `shell/app-table.ts` imports the manifests and calls
   `registerApps(table)` at boot. `sdk/system/apps.ts` then imports nothing
   from `apps/`.
2. **`app-state.ts` stops importing `apps/egg/*` and `apps/groove/store`.**
   Whatever it reads from them (a migration or a schema) moves into those
   apps, calling the storage API.
3. **Service dirs stop reaching into app stores.** `js/chirp/*` and
   `js/beacon/*` move back into their apps (they have one consumer each).
   `js/mail/{store,protocol}` import `apps/mail/mail-model`: hoist
   `mail-model.ts` into the service. `js/buzz/protocol.ts` imports
   `apps/buzz/{manifest,store}`: the two types it needs move into
   `protocol.ts`. `js/linux/*` import `apps/machines/disk-overlay.ts` (4×):
   hoist it into `sdk/lib/emulator/`.
4. **Tray model vs tray drawing.** `js/taskbar/tray.ts` becomes two files:
   `sdk/system/tray.ts` (`add`/`update`/`remove` over a signal list) and
   `shell/taskbar/tray.ts` (renders the list). Same shape as the YoreNet
   fabric/chrome split.
5. **Linux host ↔ Machines.** After (3), `sdk/lib/linux/` imports nothing
   from `apps/`.
6. **`Signal` to std.** `sdk/gui/reactive.ts` → `sdk/std/signal.ts` with
   `toolkit.ts` re-exporting; `sdk/gui` gains its one `std` import.
7. **Picker browse view.** `file-picker.ts` imports `folder-view` and
   `path-bar`, which go to `shell/file-manager/`. Either move the picker's
   browse view under `sdk/system/dialog/internal/` (the plan's default) or
   keep the file manager in `sdk/system/files/internal/ui/` (§ 5, question 6).
8. **Sockets out of the vnet stack.** The socket-creating exports of
   `js/vnet/index.ts` become `sdk/net/socket.ts` over `sdk/system/vnet.ts`.
   Pure re-export until G6b gives it a Wren shape.
9. **`disk-journal-store` is VFS persistence.** `js/vfs/index.ts` imports
   `js/linux/disk-journal-store.ts` (which imports nothing); it moves into
   `sdk/system/files/internal/` so `system/files` never imports `lib/linux`.
10. **Droplet provider out of the registry.** `js/app-registry.ts` imports
    `scripting/droplets.ts`, which imports the VM — a `system → wren`
    edge against the ladder. The registry gains `registerAppProvider(fn)`;
    `shell/app-table.ts` registers the droplet provider beside the
    manifests (same mechanism as seam 1). `droplets.ts` then lives in
    `sdk/wren/`, and Filer/desktop chrome import it from `shell/`.

### 4.2 The codemod

`scripts/migrate-tree.mjs`, TypeScript 6 (`typescript-api`), driven by a
committed `docs/superpowers/plans/2026-09-24-ts-tree-map.json` (`{ "old":
"new" }`, directory entries allowed). It:

- runs `git mv` for every entry (a directory entry moves the tree, tests
  included, and rewrites nothing);
- rewrites every relative specifier in `.ts`/`.tsx`/`.js`/`.mjs` under
  `sdk/`, `shell/`, `apps/`, `scripts/`, `vendor/*/pc-*.js`: static
  `import`/`export … from`, dynamic `import()`, `new URL("…", import.meta.url)`
  (workers), `import type`; a specifier is resolved against the pre-move
  tree, mapped, and re-relativized from the file's post-move location;
- rewrites the string paths outside the graph: `/js/…` URL strings in
  `scripts/e2e/**` (249), the tsconfig `include`/`exclude` globs, the
  `package.json` `lint`/`format`/`test` globs, `boot.js:54`, `sw.js:198`,
  `vite.config.mts` (app-root detection, HMR client path, the dead `/js/ui`
  becomes a real path or is deleted), `dev-server.py`, the 13 workflows'
  path filters, `scripts/build-help-index.mjs`'s category map;
- `--check` re-runs the rewrite and fails on any specifier that would still
  change (the post-move gate), `--new-files` moves and rewrites files a
  rebased branch added under old paths.

The map file is the durable artifact: an in-flight branch rebases with
`git rebase` (rename detection carries edits to moved files) and then
`bun scripts/migrate-tree.mjs --new-files` for anything it created.

### 4.3 Commit sequence (one freeze day on `wrench-integration`)

Each area is one PR of paired commits: `chore(tree): move <area>` (pure
`git mv`, tree broken) then `chore(tree): rewrite imports for <area>`
(codemod output only). **Run the `git mv` and its commit in one step** — on
this machine Paseo worktrees share the index with Eric's terminal, and a
staged rename left between steps is swept into his next commit. Then `bun run lint && bun run format:check && bun run
typecheck && bun test` green before the next area starts. Order:

| # | Area | Moves (approx.) | Depends on |
|---|---|---|---|
| 0 | § 4.1 seams, as their own PRs, any order | — | — |
| 1 | `sdk/std` (signal, fuzzy, time, errors, history, diff, fts, markdown, pixel, identicon, json.wren) | 12 files | 0.6 |
| 2 | `sdk/gui/internal` (widgets, fixtures, 28 internals) + the four `js/` toolkit helpers | ~190 files | 1 |
| 3a | `sdk/system`: files, dialog, documents, windows, apps, desktops, storage, appearance, environment | ~70 files | 0.1, 0.2, 0.4, 0.7 |
| 3b | `sdk/system`: identity, contacts, bus, keyboard, clipboard, urls, notify, tray, audio, midi, speech, screensaver, awareness, locks, commands, wallpaper, scripting, packages, kernel, shell-server | ~80 files | 3a |
| 3c | `sdk/system`: yorenet, presence, neighbors, web, nostr, mail, chat-proxy, sync, vnet; `shell/tray/*` | ~180 files | 3b, 0.3, 0.8 |
| 4 | `sdk/net`, `sdk/lib` | ~90 files | 3c |
| 5 | `sdk/wren` (+ `runtime/`) | 175 files | 4; **after** G0's plumbing commit is merged |
| 6 | `shell/` (everything left in `js/` except `apps/`) | ~45 files | 5 |
| 7 | `apps/` (`git mv js/apps apps`; `js/` disappears) | 788 files, 3 hoisted dirs return | 6 (§ 5, question 1) |
| 8 | docs and rules (§ 4.5), `.screenshots` untouched | — | 7 |

Areas 1–4 are ~85% of the specifier churn and can be reviewed as
mapping-table diffs; areas 5–7 are near-pure renames. If the freeze day
slips, stop after any area: every area leaves the gates green.

### 4.4 Gates

Changed:

- `tsconfig.json` include → `sdk/**/*.ts`, `shell/**/*.ts`, `apps/**/*.ts`.
- `tsconfig.nodom.json` (apps, no DOM) → `apps/**`, `sdk/wren/runtime/**`.
- `tsconfig.programs-nodom.json` → `shell/**`, `apps/**`,
  `sdk/{std,gui,system,net,lib,wren}/**` — the invariant "everything but
  `sdk/platform` compiles without `lib.dom`" is unchanged; its glob is.
  `tsconfig.gui.nodom.json` folds into it. `tsconfig.calc.nodom.json` →
  `apps/calc/`.
- `jsconfig.json` → the surviving `.js` (`sdk/lib/linux/internal/pcm-worklet.js`,
  `sdk/platform/vendors/stuffit/*.js`).
- `package.json`: `lint`/`format`/`test` globs → `sdk shell apps scripts`.
- The 17 `scripts/check-*.mjs` with path literals: `check-calculator-imports`
  (12 literals), `check-app-platform-dom`, `check-retained-boundary`,
  `check-retained-widget-layout`, `check-public-toolkit-api` (+ allowlist),
  `check-classic-path`, `check-platform-imports`,
  `check-gui-realization-imports`, `check-app-canvas-facade`,
  `check-window-policy-dom`, `check-vnet-route-names`, `check-sharedjs-dom`,
  `check-deprecated-widget-el`, `check-app-structural-dom`, `check-app-nodom`,
  `check-workflow-paths`, `check-programs-nodom` (its `^js/` regex). The
  codemod rewrites the literals; a human reads each diff.
- `e2e.yml`'s `guest` filter: `js/network/index.ts` + `presence.ts` →
  `sdk/system/yorenet.ts` + `sdk/system/presence/internal/protocol.ts`
  (not `presence/**`, which would pull the Buzz roster into the filter).

New:

- `scripts/check-public-imports.mjs` — `apps/**` imports only
  `sdk/{std,gui,system,net,lib}/**` paths without an `internal/` segment,
  `sdk/wren/{index,language/*,outline,diagnostics,…}` (an explicit list), or
  a sibling inside the app. Everything else is in a delete-only ledger
  seeded from today's 48 platform imports and Filer's file-manager imports.
- `scripts/check-layer-direction.mjs` — the tier order of § 0 as import
  rules per area (`sdk/std` imports only `vendor/`; `sdk/gui` never imports
  `system|net|lib|wren|shell|apps`; `sdk/system` never imports
  `net|lib|wren|shell|apps`; `sdk/net`/`lib` never import `wren|shell|apps`;
  `sdk/wren` never imports `shell|apps` (it may import `system`, `net`,
  `lib`: the generated adapters call every service); `sdk/platform` imports `sdk/gui`
  only as `import type`). Seeded with a ledger for anything the move exposes.
- `scripts/build-wren-bindings.mjs --check` (G0) reads the public set of
  § 2.1 rule 4 and fails on a public non-hidden module with no doc comment.

Retired: nothing until the ledgers reach zero; then
`check-sharedjs-dom` and `check-app-platform-dom` are subsumed by the two
new gates.

### 4.5 Rules and docs that change

- `CLAUDE.md`: "App SDK surface" becomes the area table of § 2.2 with the
  public/internal rule; "No cross-app imports" adds "and no `internal/`
  imports"; every `js/<x>` path (120) is rewritten. "Naming" gains rule 7.
- `.claude/rules/platform-layering.md`: the tier ladder of § 0 replaces the
  three-box diagram; `sdk/system`, `sdk/net`, `sdk/lib`, `sdk/std` get one
  paragraph each; the review questions add "is this module in the right
  tier".
- `.claude/rules/gui-apps.md` (60 paths), `wren.md` (37 — § Bindings is
  rewritten by G0 anyway; this plan changes only its paths), `workers.md`,
  `document-windows.md`, `yorelink.md`, `disc-packages.md`,
  `sdl-emscripten.md`, `linux.md`, `terminal.md`, `ci-workflows.md`,
  `freeze-diagnosis.md`, `executor.md`, `wine.md`: path rewrites only.
- `docs/superpowers/plans/2026-09-23-wren-bindings-generation.md` § 5.4
  (retire `@wren-service`, add the path rule and file-level `@wren-hidden`)
  and its `js/wren/gen/`, `js/wren/generated/`, `js/timers.ts` paths;
  `2026-09-23-wrench-coverage-track.md` G0/G1/G6 file lists.
- `scripts/build-help-index.mjs` category map → the areas.
- The deferred 2026-08-16 plan gets a one-line note that § 2 here
  supersedes its directory tree.

### 4.6 Sequencing against G0 and later phases

- **Reorg first, then G0's generator.** The generator derives Wren paths
  from this layout; writing it against `js/` and re-pointing it later is
  wasted work. G0's merged plumbing commit (VM `modules`, `loadModuleFn`)
  is 13 files under `js/wren/` and rebases by rename detection. G0's
  generator PR then targets `sdk/wren/gen/`, `sdk/wren/generated/`,
  `sdk/std/timers.ts`, and annotates modules at their new paths:
  `sdk/system/{clipboard,files,dialog,identity,storage,notify,apps,bus}.ts`,
  `sdk/std/{time,timers}.ts`, `sdk/system/windows.ts` — with the classes
  named by basename (`Files`, `Apps`, `Windows`, `Timers`; § 2.1 rule 3), so
  G0's droplet sample reads `Files.read(…)` and `Timers.after(…)`.
- **G1 onward do not start until area 7 has merged.** Each later phase
  creates its new modules at the paths § 2.2 marks `*`.
- **In-flight branches** (`wrench-*`, `wren-*`) rebase once after area 7
  using `--new-files`; the freeze day is announced on the Wrench
  orchestration table.

## 5. Open questions for Eric

1. **Root rename.** Areas 6–7 rename `js/` to `shell/` + `apps/`. It is the
   cleanest end state (`js/` would hold only the shell and the apps, and
   nothing in it is JavaScript) and is fully mechanical, but it is also the
   churn that touches every e2e script, workflow and doc. Alternative: stop
   after area 5 and keep `js/{apps,…}` as the programs root. My
   recommendation: do it; the Wren mirror does not depend on it, so it can
   be the last PR and dropped without unwinding anything.
2. **Where `Signal` lives.** The brief puts it in the pure library
   (`std/signal`); today it is `sdk/gui/reactive.ts`. Moving it makes
   `sdk/gui` import `sdk/std` (harmless; std imports nothing). Keeping it
   under `gui/` reads as "Signal is a UI thing", which F16's data binding
   contradicts. Recommendation: `std/signal`.
3. **Retire `@wren-service`.** § 9 of the bindings plan decided on one
   opt-in tag. With the path rule, the opt-in is the location and the
   opt-out is file-level `@wren-hidden`; the tag would only duplicate the
   filename. The same rule names the classes by basename, which renames
   G0's `VFS`/`App`/`Win`/`Timer` to `Files`/`Apps`/`Windows`/`Timers`.
   Recommendation: retire the tag, name by basename, and add `@wren-hidden`
   on a module to § 5.4.
4. **`wrench-runtime` → `sdk/wren/runtime/`.** It is the run-time host for
   any Wren program (made apps included), so it is neither Wrench's nor
   public. Alternative: `apps/wrench/runtime/` with made apps importing an
   app (banned) or `sdk/lib/forms/` as a public library. G1 shrinks it to
   Form/Program/made-app. Recommendation: `sdk/wren/runtime/`.
5. **Reorg before G0's generator, with a freeze day.** The alternative is
   G0 first (its generator hard-codes `js/` paths, then moves). The freeze
   costs one day of merges on `wrench-integration`; the alternative costs a
   second pass over the generator and its docs. Recommendation: reorg first.
6. **The file manager's home.** `shell/file-manager/` (chrome; Filer's one
   ledgered `apps → shell` import) or `sdk/system/files/internal/ui/` (a
   public `system/files/browser` for Filer, no `apps → shell` edge, but a
   1258-line view inside a service). Recommendation: `shell/file-manager/`
   — Filer is the shell's file manager wearing an app manifest.
