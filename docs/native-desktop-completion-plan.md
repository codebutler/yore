# Native desktop completion plan

**Issue:** #2706 (related: #2247, #2266, #2558, #2650)
Status: remaining M4 (browser-to-native profile migration) and M12 (distributable signed/notarized release & hardware parity) work after [master epic #1264](https://github.com/codebutler/yore/issues/1264) closed is tracked in #2706.

The original evidence and milestone inventory below started at the historical
baseline. Architecture decisions in this update supersede its early host
proposals; historical evidence is not a statement of today's remaining work.
[PR #1221](https://github.com/codebutler/yore/pull/1221) delivers the shared desktop
and native GPU foundation, not completion of this entire plan. Review/merge of
that bounded PR and later application/OS parity are separate epic milestones.

Historical baseline: `origin/main` / `6fe6311af71d3d4efd64d452409b8ba7cf7c9bf2`

First target: macOS arm64, one SDL3 window with Metal presentation, Bun runtime

Objective: **Complete the full native desktop effort through reviewed milestones.**

## Authority, scope, and completion rule

This document defines “the entire plan” for the active objective. Completion
means that Yore boots, runs, logs out, restarts, retains and migrates user data,
and provides the complete frozen desktop and application roster in a native
macOS process whose desktop host is not a browser page or webview and does not
depend on a service worker. It also means every exit gate in this document has
passed and the implementation PR is open.

The earlier [renderer reorientation](./renderer-reorientation-20260919.md)
remains current-source evidence. Its capability-admission and “supported UI” stages are safe interim
steps only. They do not permit final completion to be declared while required
features or roster applications are hidden, disabled, silently replaced, or
left on a browser-only path. Scope reduction requires the user's explicit
decision; absence of time, a difficult dependency, or a typed “unsupported”
result is not scope reduction.

The original static roster was frozen to the 92 `APPS` entries in `sdk/system/apps.ts` at
`6fe6311af`. Work added to main after that baseline is reconciled once, just
before the PR is opened: classify and test changed/new entries or obtain an
explicit scope decision. This gives the work a finite target without letting
the final branch regress changes that landed meanwhile. The reviewed integration
inventory now contains 91 apps (94 until Chopper was removed by Eric's decision
on 2026-10-01, then 93 until Teapot moved into Wrench's examples on 2026-10-10,
then 92 until Glider was removed on 2026-10-11); the original 92-app baseline remains a historical starting point, not a reason to omit the integrated additions. Runtime-generated Wren
droplets are not extra frozen roster entries, but their registration, launch,
persistence, and teardown behavior is part of the shell acceptance suite.

The first accepted milestone remains the browser-free Calculator CPU render.
It proves that one unchanged production retained tree can use Yoga and the
pinned CanvasKit without DOM. It does not prove native bootstrap, the desktop,
live input, editing, accessibility, persistence, workers, or any other app.

## Non-negotiable product constraints

- The desktop, shell, ordinary retained UI, and renderer host are never a
  browser page or webview. A narrowly isolated web/document content peer may be
  considered for a domain that genuinely requires it, but only after an
  explicit architecture decision: it must implement a closed domain contract,
  remain incapable of hosting shell/UI policy, and never become a generic DOM
  escape hatch. Arbitrary `http:`/`https:` navigation may additionally use the
  operating system's external handler through explicit, user-visible policy
  and a typed result. External handoff alone does **not** implement Surf's
  in-app behavior; full Surf/web-document parity still requires an actual
  in-process or isolated-process content-peer design, or an explicit user scope
  decision.
- Shared semantic policy stays above renderer adapters. Activation, ordering,
  modality, focus ownership, menus, dialogs, sheets, drag decisions, portable
  clipboard transformations, and session lifecycle are not reimplemented in
  AppKit. The native host reports raw values and realizes requested effects.
- Native objects remain private. No `NSWindow *`, `NSView *`, `NSEvent *`,
  accessibility object, pointer, file descriptor, or generic native handle
  enters `sdk/gui`, `js/`, an application, or a public command facade.
- UI presentation services stay distinct from module loading, workers,
  storage, networking, audio/media, OS integration, and application-domain
  services. There will be no giant `UiEnvironment` and no generic command bus.
- CanvasKit `0.42.0` carries a reviewed line-height patch and Yoga is pinned to
  `f42d532…` plus the `e97b4fd…` grid integration. Neither dependency is
  blindly swapped. Exact tabs and `break-all` require native SkParagraph source
  and binding work; text is not considered supported until a reproducible
  vendor-patch review and its tests pass.
- A synthetic Cocoa or semantic event can test routing, but cannot prove IME,
  drag/drop, VoiceOver, native launch, clean-machine packaging, or OS clipboard
  integration. Those gates require the real native system.
- macOS is the first release target, not a universal host assumption. The
  service contracts and value protocols must remain portable and contain no
  AppKit types or behavior assumptions; Windows and Linux host implementations
  are follow-up targets unless a frozen-roster requirement forces a portable
  implementation earlier.

## Historical baseline evidence and gaps

These statements describe the original baseline, not the current branch. See
`blog/2026-10-17-ninety-one-windows.md` and `#2706` for current
completion status. Retained requirements still apply unless explicitly replaced:

| Area | Current evidence | Consequence for this plan |
|---|---|---|
| Browser bootstrap | `boot.js` registers `sw.js`, waits for control, may reload to obtain isolation, then imports `shell/main.ts`. `sw.js` transpiles `.ts`/`.tsx`, stamps COOP/COEP, revalidates assets, and owns local media proxy/cache routes. | Native startup needs its own module/asset/media path. It cannot import `boot.js` or depend on service-worker behavior. |
| Desktop bootstrap | `shell/main.ts` imports browser side effects, calls `installDocumentBaseSheets()` and `mountBootCurtain()`, awaits `initVFS()`, then `runBootSession()` and `startSession()`. | Extract an explicit host-neutral session composition root. Importing `shell/main.ts` is not native boot. |
| Logout/restart | `shell/boot-session.ts` stores `yore.session.loggedOut` in `sessionStorage`, kills processes, waits 450 ms, then calls `location.reload()` through `sdk/platform/lifecycle.ts`. Factory reset also reloads. | A native session must tear down and rebuild in-process with durable flush and generation boundaries; no reload surrogate. |
| Runtime test | `sdk/platform/runtime.ts::hasDocumentRuntime()` is only `typeof window !== "undefined"`. | Replace browser detection with explicit installed runtime capabilities; do not install fake globals merely to make this return true. |
| Renderer inventory | The capability matrix verifies 78 `WidgetKind` values, 18 of 29 generic command families reaching late Skia exits, and 10 of 17 frame commands reaching late exits. | Successful Skia mount is not admission. Every required operation needs preflight, implementation, and lifecycle evidence. |
| Desktop mount | `sdk/system/windows/mount.ts` constructs `DomWidgetRenderer` and calls DOM roots. `canvas-ui-environment.ts` rejects a second root. `skia-renderer.ts::drawSurface()` can compose multiple roots but has no complete desktop router/policy. | Move renderer/target selection into a desktop host and implement a genuine shared multi-root desktop. Do not add `NativeWindowHandle`. |
| Editing | `sdk/gui/internal/editing-session-contract.ts` defines lifetime, sequence, revision, replacement, composition, and undo correlations but is not integrated into production. Canvas/Skia key paths currently report `inText: false`. | Integrate the protocol into DOM and native peers and prove native behavior with actual IMEs. |
| Text | The current semantic vocabulary already includes whitespace and breaking modes. Native probes show exact CSS tab stops and `break-all` cannot be expressed by exposed CanvasKit 0.42 APIs. | Extend the reviewed CanvasKit source patch/bindings reproducibly; do not insert invisible characters or create a JS text-layout authority. |
| Font baseline | The CPU Calculator now requires `ui`, `mono`, and `display` roles before mounting; all five scenarios and 28 PNGs pass. | This is a corrected bounded baseline, not evidence that native font discovery/fallback or the desktop passes. |
| VFS | `sdk/system/files/internal/user-fs.ts` opens IndexedDB at line 140. Its records have stable inode IDs, parent/name lookup, atomic content+prior-version transactions, named forks, append-part blobs, trash metadata, and version retention. | The native store and migration must preserve these invariants and histories, not merely copy visible files. |
| VFS process coordination | `sdk/system/files.ts` uses `BroadcastChannel` when available and `navigator.storage.estimate()` for quota. | Native invalidation and quota/disk-space services need explicit implementations and failure results. |
| Other persistence | Direct IndexedDB owners include `yore-beacon`, `yore-chirp`, `yore-chat`, `yore-identity`, `yore-netfs`, `yore-netweb`, `yore-nostr`, `yore-host-mounts`, `wire`, and mode-specific Linux disk-journal databases, in addition to `yore-vfs`. Settings and domain data also use localStorage. | Inventory/export/import/version every data owner. A VFS-only migration is data loss. |
| Storage facade | `sdk/platform/storage.ts` catches unavailable local/session storage and often returns `null`, `false`, or nothing. | Unavailability must be reported as unavailable in native mode; a swallowed access failure cannot count as persistence success. |
| Clipboard | `sdk/platform/clipboard.ts` uses `navigator.clipboard`, `window.getSelection`, DOM field `instanceof` checks, and `document.execCommand` for portable-link paste. | A raw native text bridge is necessary but insufficient. Preserve portable-link transformation and focused-edit insertion as shared semantic policy. |
| Audio | `sdk/platform/audio.ts::ensureAudio()` constructs `window.AudioContext`; worklet loading and graph nodes are browser implementations. | Supply a native audio engine and move reusable DSP/worklet logic behind explicit audio ports. |
| Workers/SAB | `sdk/platform/make-worker.ts` contains a service-worker Blob shim. `sdk/lib/emulator.ts` directly creates `Worker`, `SharedArrayBuffer`, `ImageData`, and rAF. WASI, Wine, Linux, Machines, DOSBox, Executor, ScummVM, TIC-80 and others use workers/SAB. | Build worker entry artifacts and a Bun/native worker transport; prove Atomics, termination, backpressure, transfer, and restart in fresh processes. |
| Accessibility | `SemanticsState` already carries closed roles, labels, values, focusability, selection, expanded/checked/busy/live state, but Skia has no macOS accessibility projection. | Project the semantic tree into private `NSAccessibility` peers and test with VoiceOver. |
| No-DOM gates | `check-app-nodom.mjs` filters compiler diagnostics to `apps`; `check-programs-nodom.mjs` filters to `js/`; `tsconfig.calc.nodom.json` is unfiltered but includes only Calculator view/renderer support, not normal bootstrap. | Add an unfiltered native boot/runtime graph compile and fresh-process full-registry launch/restart probes. Existing green gates cannot prove the desktop. |

## Target architecture

The composition root owns several narrow services. Presentation is only one of
them. `UiEnvironment` already exists; the aggregate and the other interface
names in the following sketch are **proposed illustrative composition**, not
current source:

```ts
// PROPOSED — design sketch, not current source.
interface DesktopRuntimeServices {
  readonly ui: UiEnvironment;             // retained mount/input/geometry only
  readonly modules: ModuleRuntime;         // app and worker artifact resolution
  readonly workers: WorkerRuntime;         // messages, SAB, termination
  readonly storage: DurableStorageRuntime; // settings + versioned domain stores
  readonly vfs: VfsRuntime;                // paths/inodes/files/forks/versions
  readonly network: NetworkRuntime;         // HTTP, sockets, peers, reach policy
  readonly audio: AudioRuntime;             // PCM/MIDI/mixing/devices
  readonly media: MediaRuntime;             // decode/camera/document frames
  readonly os: OsIntegration;               // clipboard, external URL, launch state
  readonly diagnostics: DiagnosticsRuntime;
}
```

Widgets receive closed semantic values and the specific service they need.
`UiEnvironmentServices` can remain focused on geometry, preferences,
scheduling, keyboard, assets, and fonts. Persistence for `SplitView`,
`DataTable`, window geometry, and similar semantic policy must be injected by a
mount/session-owned persistence scope rather than the current module-global
store, but that does not make arbitrary databases part of the renderer.

The implemented native boundary is `sdk/platform/native/skia/`: Bun FFI calls a
closed C ABI whose C++/Objective-C++ implementation owns Skia and SDL/Metal
resources. `scripts/native/desktop.ts` supplies host capabilities to the same
`shell/desktop-runtime.ts` and `shell/boot.ts` used by the browser. AppKit objects
remain private; the host does not assemble an alternate shell.

### Selected macOS realization

Native rendering uses compiled Skia Ganesh Metal with an exact drawable/frame
receipt. The shared environment acquires the surface only while drawing,
presents only successfully completed work with current geometry, and releases
on every path. Normal presentation has no CPU readback; explicit screenshots
and exports are separate operations. Browser rendering retains CanvasKit and
Yoga remains WASM. The Node-API/JSI candidate and its proof dependencies were
removed; Bun FFI is the production direction, not a disposable-only probe.

Native source/dependency checkouts and compiled libraries stay in an external
verified cache. Development loads TypeScript and assets directly from the
checkout without bundling or copying application code. Release packaging is a
separate milestone. SDL text events alone do not establish editing/IME parity;
editing, accessibility, host clipboard, and packaging gates remain open where
not specifically verified.

Yore's application windows remain semantic roots composed inside the one
native surface. Turning each one into an `NSWindow` is not the first target and
would violate the single-policy design unless separately specified.

## Ordered implementation milestones

Each milestone may expose typed interim unavailability. That protects users
and tests while migration is in progress; it is not a final-completion escape.
Every exit gate is cumulative unless the gate explicitly says it is a bounded
probe.

### Milestone 0 — Freeze evidence, ownership, and reproducibility

1. Preserve `6fe6311af` as the roster/behavior baseline. Generate, review, and
   commit a machine-readable list of the 92 static registry entries, manifest
   kind, file/URL handlers, special widget kinds, workers, WASM/assets, storage
   owners, network/audio/media needs, and browser-only calls. Do not edit the
   existing capability matrix to serve this purpose; link it as widget/command
   evidence.
2. Turn every capability-matrix late exit into an owned work item. Required
   commands used by normal shell/app lifecycle must be implemented before
   mount; optional operations return typed unavailable/failure results.
3. Record exact CanvasKit/Yoga manifests, patches, artifact hashes, build
   containers/toolchains, and focused fixtures. CanvasKit `0.42.0` is the
   latest released version checked for this plan; the Yoga base is one
   documentation-only commit behind then-current main and newer than stable
   `3.2.1`. Freshness is rechecked immediately before any vendor change.
4. Add the text vendor proposal as an explicit dependency: SkParagraph/native
   bindings must implement exact tab stops and native grapheme `break-all`,
   while normal/emergency behavior, whitespace normalization, intrinsic size,
   measurement, and paint retain one native authority. Extend the existing
   reviewed source patch and build recipe; never hand-edit generated WASM/CJS
   or declarations.
5. Define evidence labels used throughout the project: `unit`, `CPU`,
   `browser-real`, `native-synthetic`, `native-real`, `VoiceOver-real`,
   `clean-machine`, and `unavailable`. Reports must say `unavailable`, not
   `pass`, when the required OS facility or test hardware is absent.

Exit gates:

- the frozen roster artifact names exactly the 92 entries listed later in this
  document and has no unowned dependency row;
- every one of 78 widget kinds, 29 command families, and 17 frame commands has
  an implementation/admission owner and a required verification level;
- the current five Calculator scenarios still produce and visually preserve
  all 28 expected PNGs after waiting for `ui`, `mono`, and `display` fonts;
- vendor manifests and patch rebuild instructions reproduce byte-identical
  current artifacts before a new text patch is attempted;
- no vendor or generated artifact changes without reviewed source diff,
  provenance update, generated hash update, focused native tests, full suite,
  and visual comparison.

### Milestone 1 — Prove the macOS host seam early

Do this before committing to extensive worker, storage, media, or networking
dependency choices.

1. Build the pinned Skia C ABI/Objective-C++ library with the Apple toolchain.
   Load it through Bun FFI; assert SDL/AppKit calls occur on the main thread.
2. Create one `NSApplication`/`NSWindow`/`NSView`, integrate AppKit event
   pumping with Bun tasks, and exchange only closed resize, scale, focus,
   pointer, key, close-request, and frame-due values.
3. Initialize the pinned native Skia and shared fonts, acquire a Metal surface,
   mount the unchanged Calculator tree, and present it. Preserve exact frame
   ownership across logical resize and backing-scale changes.
4. Exercise native pointer/key input and deterministic close/teardown. Inject
   FFI-library-load, window-create, surface-allocation, and present failures and make
   each observable.
5. Perform bounded `NSTextInputClient` and `NSAccessibility` feasibility probes
   to establish that the view can become first responder and publish a private
   accessibility element. These probes do not claim editing or accessibility
   completion.
6. Prove the FFI library loads from a minimal self-contained app-bundle layout, not
   only the repository and not through an unbundled Homebrew dylib.

Exit gate: a fresh Bun process opens a real native window, renders the complete
unchanged Calculator, handles pointer/key/resize/scale/close, continues running
Bun timers while AppKit events flow, tears down repeatedly without late
callbacks, and reports every forced failure. Record `native-real` artifacts.
The shared GPU development host has bounded launch/input/teardown evidence.
Keep real IME, accessibility and clean-machine packaging acceptance separate;
those are not established by the successful Calculator path.

### Milestone 2 — Build a native runtime and artifact graph

The browser and native entries become adapters over one explicit boot graph.
The current `shell/main.ts` side-effect import chain is evidence to extract, not a
native entry point.

1. Split boot into a host-neutral composition function plus browser/native
   entry adapters. Browser-only modules (`bsod`, mobile detection, document base
   sheets, compositor install, boot curtain DOM, service-worker flags) remain in
   the browser adapter. Host-neutral sequencing preserves VFS before login,
   login before session services, startup items before final tray bootstrap,
   then desktop reveal and initial URL intent.
2. Define explicit runtime capability selection. Remove decisions based on
   `hasDocumentRuntime()` from the native graph; browser compatibility may keep
   a browser adapter, but no fake `window`, `document`, `navigator`, or storage
   global is installed in native production.
3. Create a deterministic native release build. Compile TypeScript and every
   dynamic app/worker entry ahead of time with a versioned manifest. Preserve
   lazy app loading and current literal `.ts` source imports in development,
   while release resolution maps logical modules to compiled artifacts. Include
   source maps for diagnostics without requiring network access.
4. Enumerate every font, CanvasKit/Yoga WASM/data file, worker, worklet/DSP
   asset, icon, help document, engine runtime, seed file, ROM, disk, and package.
   Bundle the required redistributable runtime/assets. Preserve the existing
   disc-package, optional-download, and user-supplied ROM/media policies for
   optional or unlicensed content; record their resolvers, hashes/licenses,
   installed state, and typed missing-content flow without declaring the app
   itself unavailable. Do not add unlicensed ROMs or every multi-gigabyte disc
   to the release. Resolve all classes through a root-confined asset/package
   service; reject traversal and report missing/hash-mismatched content.
5. Replace service-worker-only media upload/proxy/cache behavior with owned
   network/cache services. Preserve content limits, hashes, MIME, cache policy,
   and explicit remote-origin security rules.
6. Add a native release graph check that fails on browser entry imports,
   service-worker assumptions, unmanifested dynamic imports, unresolved worker
   URLs, or runtime network fetches for packaged mandatory assets.

Illustrative boot shape; all names below are **proposed**:

```ts
// PROPOSED — replaces implicit shell/main.ts module side effects.
const runtime = await createDesktopRuntime(nativeAdapters);
const session = await runtime.boot({ initialIntent });
await session.showLogin();
await session.start();
// Logout/restart call session.stop() and construct a new generation in-process.
```

Exit gates:

- an unfiltered TypeScript compile starts at the native entry and includes its
  entire normal runtime/module graph, with no path-based diagnostic filtering;
- a fresh-process **runtime scaffold** probe loads the normal static registry,
  instantiates and disposes Calculator through a recording/CPU environment,
  rebuilds the composition root, repeats, then exits with no ambient
  timers/resources. This does not claim a normal desktop launch; that
  integration gate follows Milestones 3–5;
- a clean offline scaffold launch resolves all mandatory bundled
  code/assets/WASM/workers from the app bundle and verifies manifest hashes;
- browser `boot.js`/`sw.js` behavior still passes browser regression tests.

### Milestone 3 — In-process bootstrap, login, logout, restart, and crash boundary

1. Introduce a session controller with explicit generations and states such as
   `cold`, `storage-open`, `login`, `starting`, `running`, `stopping`,
   `stopped`, and `failed`. State names are proposed; the contract must be
   closed and transitions exhaustive.
2. Render the boot curtain, login, mobile/display notice where applicable,
   lock, logoff, factory-reset confirmation, and crash UI as semantic retained
   roots. The native host only paints and routes them.
3. Replace `sessionStorage` logged-out flags and `location.reload()` with
   `stop(reason)`: stop accepting launches, settle or explicitly abandon
   pending prompts according to policy, request app flush, quit/kill every
   process, stop tray/network/saver/awareness/scripting services, terminate
   workers, release mounts and renderer roots, flush durable stores, dispose
   the UI environment, and then create a new generation at login.
4. Define restart separately from logout: restart preserves authenticated user
   choice and rebuilds the runtime; logout returns to login with no app/session
   resources. Factory reset closes stores, atomically removes the selected data
   root after confirmation, recreates schemas, then enters first-run login.
5. Add bounded flush deadlines and a visible diagnostic when a component fails
   to stop. Never sleep 450 ms and assume data is safe. A forced stop records
   which owner was abandoned.
6. Install process-level fatal error and unhandled rejection capture without
   browser events. Write a crash marker and structured ring log outside the
   mutable database transaction; on next launch validate/recover stores and
   offer diagnostics rather than looping.

Exit gates:

- cold boot → login → desktop → app launch → logout → login → desktop → restart
  → desktop works three times in one native process without page reload;
- no previous-generation root, process, timer, worker, socket, audio stream,
  accessibility peer, native callback, or session correlation survives;
- intentional crash during app write, VFS transaction, engine journal flush,
  and renderer frame either recovers the last committed state or reports a
  bounded recovery action; no silent partial state;
- browser login/logout/reload behavior remains functional until the shared
  controller is adopted there, then exercises equivalent semantic states.

### Milestone 4 — Durable storage, migration, upgrades, and recovery

Storage ownership is explicit and separate from UI. Build a registry whose
rows include owner, current schema, durability requirement, export/import
codec, migration chain, reset scope, quota policy, and recovery test.

Required current owners include:

- `yore-vfs` (`sdk/system/files/internal/user-fs.ts`), including files and version rows;
- `yore-beacon` (`js/beacon/store.ts`) and `yore-chirp`
  (`js/chirp/store.ts`);
- `yore-chat` (`apps/buzz/storage.ts`), `yore-identity`
  (`sdk/system/identity/internal/identity-storage.ts`), `yore-netfs` (`sdk/system/neighbors/identity.ts`),
  `yore-netweb` (`sdk/system/web/internal/db.ts`), and `yore-nostr`
  (`sdk/system/nostr/internal/audit.ts`);
- `yore-host-mounts` (`sdk/platform/host-directory.ts`), `wire`
  (`apps/wire/partials-db.ts`), and each mode-specific database in
  `sdk/lib/linux/internal/disk-journal-store.ts`;
- every localStorage-backed setting/domain record found by the inventory,
  including identity-adjacent preferences, window geometry, desktop positions,
  wallpaper/taskbar/saver/audio/network state, app state, engine settings, and
  debug flags where retention is intended;
- VFS-backed mail, documents, app versions, machine CBHD overlays/snapshots,
  BoxedWine overlays, Executor files/resource forks, Linux state baselines, and
  append-built large files;
- service-worker Cache Storage media objects and any packaged/user media index.

Implementation requirements:

1. Use a versioned native durable backend under a per-user application-support
   data root, separate from application binaries. A bundled SQLite-backed
   metadata implementation plus content-addressed/blob files is a candidate,
   not a foregone dependency; select it after the host gate with crash/locking
   measurements and package it self-contained.
2. Preserve stable inode IDs across rename/move and migration; root identity;
   parent/name uniqueness; type/creator/xattrs; timestamps; original/trash
   paths; desktop positions; aliases; named forks such as `forks.rsrc`; append
   part order; MIME/original names; and version metadata.
3. Commit current content mutation and its prior-version snapshot in one
   durable transaction. Preserve version retention and byte accounting from
   `versions-policy.ts`. Enforce parent/name uniqueness in the new store after
   a deterministic preflight for legacy collisions.
4. Provide crash-safe writes: temporary content, fsync/atomic rename or
   transactional blob reference, metadata commit, orphan reclamation, WAL
   checkpoint policy, integrity check, and recoverable journal replay. Large
   Linux/machine/engine disk journals remain incremental; never rewrite
   multi-gigabyte images merely to emulate IndexedDB blobs.
5. Replace `BroadcastChannel` with a process/session change bus that preserves
   inode-aware notifications. If multiple processes are later allowed, add an
   explicit IPC sequence log; do not silently assume single-process ordering.
6. Replace `navigator.storage.estimate()` with filesystem capacity and reserve
   policy. Distinguish unknown, unavailable, insufficient, and I/O failure.
7. Replace local/session storage with typed durable and ephemeral stores.
   Guarded legacy calls that return null/false must fail the native graph or
   emit explicit unavailable results until migrated; they cannot “work” by
   swallowing missing globals.
8. Ship a versioned browser export and native import bundle for existing users.
   Include every database/store above, local settings, Cache Storage media, VFS
   versions/forks/parts, and integrity hashes. Import into a staging data root,
   validate counts/references/hashes/inodes, then atomically activate. Keep the
   original export and prior native data until user-confirmed success.
9. Add forward migrations, rollback-safe backup, downgrade refusal, and release
   upgrade tests. Never make application upgrade imply factory reset.

Illustrative transaction; this is **proposed**, not current source:

```ts
// PROPOSED — one logical mutation, one durable commit.
await durable.transaction(async (tx) => {
  const before = await tx.vfs.readById(inode);
  await tx.versions.capture(before);
  const content = await tx.blobs.stage(nextBytes);
  await tx.vfs.replaceContent(inode, content, nextMetadata);
});
```

Exit gates:

- export a populated browser profile containing each storage owner, import it
  on a clean native install, and compare identities, record counts, settings,
  inode/path graph, forks, append streams, content hashes, histories, trash
  restoration, peer identity, app data, and engine journals;
- kill the process at every enumerated transaction phase and recover to exactly
  pre- or post-commit state;
- upgrade through every shipped native schema fixture while retaining data;
- full-disk, read-only, permission-denied, corrupt-row/blob, stale-lock, and
  missing-export cases produce actionable diagnostics and no false success.

### Milestone 5 — Complete renderer contracts and the semantic multi-root shell

1. Add preflight capability admission over the initial snapshot and every
   inserted subtree. During migration, rejection is typed and names widget,
   operation, required capability, and owner. For the final frozen roster,
   every required capability is implemented.
2. Replace all generic Skia command/frame defaults with exhaustive branches.
   Required lifecycle commands (`configure`, `set-appearance`, ownership,
   detach, geometry, activation, drag clamp/snap, title editing where used) may
   not fail after mount.
3. Move `app-mount.ts` off direct `DomWidgetRenderer`, `desktopRoot()`, modal DOM
   roots, and returned `WindowHandle`. The installed desktop host mounts
   semantic `Window`; renderer peers remain private registries keyed by
   lifetime-bound `frameId()`.
4. Build one shared desktop model above adapters: root order, activation,
   normal/modal/overlay/system tiers, ownership, focus, capture, visibility,
   virtual desktops, viewport constraints, authored/persisted geometry, and
   failure rollback. Browser and native adapters consume the same decisions.
5. Extend `drawSurface(target, trees)` with a surface-wide input router:
   front-to-back hit test, one cross-root pointer-capture owner, hover
   transitions, wheel target, keyboard focus, modality filtering, teardown,
   and stale-root rejection.
6. Realize the entire shell as retained roots: boot/login/lock/crash surfaces;
   desktop wallpaper/icons/marquee/context menu; taskbar/start/quick launch,
   task buttons/previews/tray/clock/volume; normal windows and owner groups;
   menus/submenus/select popovers/tooltips; dialogs, sheets, file/open-with/run
   dialogs; notifications; virtual desktops; screensavers/wallpapers/games;
   and system overlays.
7. Implement every current transition with renderer-neutral state and Skia
   paint: open/show/hide; activate/deactivate; drag/resize/snap; minimize and
   taskbar restore; maximize/unmaximize; collapse/expand; close Fade/Burn/Dust;
   sheet attach/open/reverse-close and parent motion; menus/popovers; task
   previews; virtual-desktop changes; lock/login/boot reveal; saver takeover;
   reduced-motion and interruption/cancellation. The host supplies time/frame
   cadence only.
8. Replace DOM compositor window mirroring with retained/offscreen Skia root
   snapshots for task previews. Preserve suspension versus display-pacing as
   separate concepts.
9. Complete ordinary layout/paint parity demanded by the roster, including
   stack layout, scrollbars/clipping, paper/CardTable/control recipes, borders,
   masks/textures/transforms, images, font fallback, and the reviewed
   SkParagraph tabs/breaking patch. No application-name branches.

Exit gates:

- native cold boot reaches a complete desktop containing every expected shell
  element, not merely a painted window;
- a fresh native process loads the normal static registry, launches and closes
  an ordinary app through the real desktop host, restarts the session, launches
  it again, and exits with no ambient resources. This is the deferred normal
  registry integration gate from Milestone 2;
- two ordinary windows, an owned dialog, a sheet, nested menus, a popover, a
  tooltip, and a task preview overlap correctly; paint order equals hit order;
- capture, focus, activation, modality, ownership, and teardown behave the same
  in DOM and Skia reference journeys;
- every transition above passes deterministic state tests and inspected native
  recordings/screenshots, including interruption, reduced motion, disposal,
  and failed allocation;
- no renderer/platform layer branches on application name/title/executable;
- all five Calculator CPU scenarios/28 PNGs and known-good browser shell visual
  comparisons remain unchanged except reviewed intentional differences.

### Milestone 6 — Native input, editing/IME, clipboard, drag/drop, and accessibility

#### Pointer and keyboard

Translate AppKit mouse, trackpad, wheel, gesture, modifier, repeat, and key
events into existing closed input samples. Preserve logical-point coordinates,
backing scale, button state, click count, pressure only if semantically added,
capture cancellation, focus loss, and shortcut/default-prevention disposition.
The semantic desktop selects targets and activation; AppKit does not.

Printable text is never synthesized from `keyDown`. Keys carry physical keys,
shortcuts, navigation, and command intent; editing text comes from the native
text-input peer. Pointer lock for games/engines must have explicit acquire,
relative-motion, escape/release, focus-loss, and unavailable results.

#### Editing and IME

1. Integrate `editing-session-contract.ts` into plain `Input`/`TextArea`, title
   editing, code/rich/sheet/slide editors, and any engine text bridge that
   claims host editing. Bring the DOM adapter onto the same protocol so native
   semantics are not a fork.
2. The private AppKit peer implements `NSTextInputClient` (or uses a private
   TextKit peer after a documented spike): marked text, selected/marked UTF-16
   ranges, replacement range, insert, unmark, attributed substring as needed,
   command selectors, and first rect/character mapping.
3. Bind the peer to `EditingSessionId` plus mounted lifetime. Sequence and
   revision every observation; acknowledge programmatic replacements; drop
   stale peers/events after blur, remount, disposal, or session restart.
4. Convert retained caret geometry through root/window/backing/screen spaces for
   candidate UI. Update it after text layout, window movement, scroll, resize,
   and scale change.
5. Initially admit only composition/undo policies proven by real behavior.
   `defer`, `cancel`, `reset`, and `preserve` remain distinct; unsupported
   combinations reject explicitly. Do not claim undo preservation because a
   synthetic replacement appeared to work.

#### Clipboard

1. Add a raw OS pasteboard service for typed text, file URLs, images, and
   declared future formats with permission/failure results. AppKit objects stay
   private.
2. Keep internal↔external URL conversion from `sdk/system/clipboard.ts` as shared
   policy. Replace `window.getSelection`, DOM `instanceof`, `execCommand`, and
   DOM input dispatch with semantic selection and editing-session insertion.
3. Preserve the current “last Yore copy” mirror only as explicitly
   best-effort state; do not present it as the actual OS clipboard.
4. Test copy/cut/paste in plain, code, rich, sheet/slide, terminal, guest, and
   file contexts, including unavailable/denied pasteboard and stale focus.

#### Drag and drop

1. Keep internal file/reorder/window drag policy in the semantic tree and
   desktop router. Realize native outbound drag images/pasteboard lazily and
   translate inbound file promises/URLs/bytes into closed dropped-file values.
2. Preserve internal move/copy, folder/trash targets, desktop position, external
   imports, nested drop-target arbitration, hover effect, cancellation, and
   security-scoped resource lifetime. A native path is data, never a persistent
   unrestricted host handle.
3. Add large-file streaming, duplicate/conflict, package/file-type, directory,
   and rejected/sandbox-boundary cases.

#### Accessibility

1. Project `SemanticsState` into a private `NSAccessibility` tree with stable
   mounted identities, parent/child order, role/subrole, title/description,
   values/ranges, checked/selected/expanded/busy state, enabled/hidden state,
   actions, frames, focus, live announcements, and text selections.
2. Window, modal, menu, sheet, popover, taskbar, desktop, and virtualized-list
   relationships follow the shared semantic desktop. Offscreen/hidden roots are
   not exposed as active. Recycled rows cannot retain stale accessibility IDs.
3. Accessibility actions enter the same semantic activation/editing/scroll
   paths as pointer/keyboard input; AppKit peers contain no app behavior.

Exit gates:

- actual macOS input sources cover dead keys and at least one multi-stage IME:
  marked updates, candidate UI, selection replacement, commit, cancel, blur,
  refocus, window move/resize/scale, programmatic replacement, unmount, and
  logout during composition. Record OS/input source and UTF-16 session trace;
- synthetic tests pass for routing but are labeled `native-synthetic`, never
  IME proof;
- system clipboard round-trips portable links and focused semantic insertion,
  and file/image types where claimed;
- Finder↔Yore and Yore↔Finder drag/drop plus internal desktop/Filer/trash flows
  work with real native drags;
- VoiceOver can launch an app, traverse desktop/taskbar/window/menu/dialog and
  ordinary controls, read values/state, edit text, activate actions, follow a
  modal/sheet, and return focus on close. If VoiceOver is unavailable, the gate
  is `unavailable` and the milestone cannot pass.

### Milestone 7 — Workers, WASM, shared memory, and transport

1. Inventory every worker entry and protocol, including Butler, compression,
   TTS, WASI/shell, Linux, Machines backends, DOSBox, Executor, ScummVM, TIC-80,
   Teapot, Wine/BoxedWine/rootless paint, and supporting hash/state workers.
2. Compile each entry into the release manifest. Replace `sdk/platform/make-worker.ts`'s
   service-worker Blob workaround with a runtime `WorkerRuntime`; keep the
   browser workaround only in the browser adapter.
3. Verify Bun worker module loading, errors with filename/source maps,
   transferable ownership, `MessagePort`, structured clone, termination,
   process shutdown, and fresh-session restart. If a worker API is missing,
   implement a narrow native thread/process adapter behind the same protocol;
   do not install a fake browser worker global.
4. Define SAB allocation/ownership separately from browser isolation. Native
   startup does not need COOP/COEP, but every `SharedArrayBuffer`/Atomics
   protocol still needs memory-order, wakeup, cancellation, capacity,
   generation, and crash behavior. Preserve blocking waits on worker threads
   and forbid them on the AppKit/JS main thread.
5. Replace page `ImageData`/OffscreenCanvas/rAF handoffs with renderer-owned
   pixel/frame values and display-paced commit acknowledgements. Preserve
   worker-owned canvas one-way transfer, hidden/preview pacing, trailing frame,
   backpressure, and late-frame rejection.
6. Keep WASM imports and memory features exact. Validate threads/SIMD/bulk
   memory requirements, `locateFile`, filesystem callbacks, clocks/randomness,
   and worker-relative assets for each engine. Package all modules locally.

Exit gates:

- every worker protocol has start/ready/error/stop/late-message tests and is
  restarted in a new desktop generation;
- SAB futex, disk, framebuffer, audio, network, and rootless-paint paths pass
  stress, saturation, cancellation, and forced-worker-death tests;
- full engines never block AppKit event delivery beyond the defined frame/input
  budget;
- no worker or WASM asset is fetched from the network during offline startup.

### Milestone 8 — Networking, peers, and protocol compatibility

Networking is a runtime/domain service, not a renderer command. Inventory and
preserve the wire-level behavior in `js/network`, `sdk/system/web/internal`, `sdk/system/neighbors/internal`,
`sdk/system/vnet/internal`, `sdk/net/yorelink/internal`, `sdk/system/shell-server/internal`, Buzz, Wire, Chirp, Cards,
Doom, Mail/Calendar invites, collaboration, guest networking, and engine socket
bridges.

1. Provide native HTTP(S), WebSocket, DNS, TCP/UDP where required, TLS trust,
   proxy, reach-policy/consent, online/offline observation, cancellation,
   timeout, redirect, streaming, and diagnostics services. Keep URLs, headers,
   bytes, addresses, and errors value-shaped.
2. Preserve peer identity and protocol codecs. For browser WebRTC/Trystero
   dependencies, make an explicit decision after a protocol inventory:
   package a compatible native RTC implementation, introduce a compatible
   relay/WebSocket provider, or isolate a peer engine. The choice must
   interoperate with existing browser peers and ship self-contained.
3. Keep yore6/vnet routing, DHCP/DNS/reach/firewall, guest proxy registration,
   shell-server SSH/Telnet/TCP behavior, and Wine/Linux/VM guest sockets behind
   their current protocol/domain seams. Do not special-case an application in
   the network runtime.
4. Move service-worker `/media-proxy` and `/media-upload` behavior into explicit
   native services with scheme/domain allow policy, size limit, content hash,
   MIME validation, cache ownership, cancellation, and failure reporting.
5. Make secrets and peer keys durable through the storage registry with
   platform credential storage where appropriate; diagnostics redact them.

Exit gates:

- native↔browser and native↔native peers pass discovery, invite, identity,
  presence, messaging, document collaboration, file transfer/resume, and
  disconnect/reconnect tests on real relays/peers;
- HTTP/WebSocket/TCP/UDP/DNS and guest-network paths pass offline, timeout,
  invalid certificate, proxy denial, malformed packet, backpressure, restart,
  and data-retention cases;
- no service-worker endpoint or browser online event remains in the native
  graph; browser networking regressions pass on the preview deployment.

### Milestone 9 — Native audio, media, camera, documents, and web content

#### Audio and speech

Replace the `window.AudioContext` mechanism in `sdk/platform/audio.ts` with an
`AudioRuntime` adapter. The macOS implementation may use AudioUnit/AVAudioEngine
privately; callers retain value-level tone, PCM, mixer, DAC, analyser, MIDI,
stream, and master-gain contracts. Port AudioWorklet processors to packaged DSP
workers/native callbacks with measured scheduling and backpressure. Cover
FluidSynth/MIDI, system sounds, games, engines, TTS/speech settings, microphone
policy if demanded, device change, sleep/wake, interruption, and teardown.

#### Media and camera

Implement audio/video decode, playback clock, pause/seek/end/error, thumbnails,
pixel frames, and camera permission/capture through a private media adapter
(AVFoundation is the macOS candidate). Frames cross as owned buffers or
renderer resources with explicit lifetime, never native objects. Preserve
Chirp/Amp/Cam behavior and engine audio. Package or document supported
codecs; unsupported media reports a typed format error, not a blank surface.

#### Editors and document surfaces

Implement actual retained/native peers for every domain surface in the matrix:
plain editing, CodeEditor, RichTextEditor, TerminalSurface, Sheet, Slide,
VectorCanvas, PDF pages/thumbnails, Canvas modes, WASM-4, Flash, and engine
surfaces. Reuse shared editing, undo, selection, clipboard, printing/export,
accessibility, and lifetime contracts. Vendor libraries may remain private
implementation details only if they run without making the desktop a DOM host.

#### Web and HTML content

Make a written architecture decision before implementing `web-view` and
`html-document` parity:

- static/trusted markdown, mail, help, archive preview, and generated app HTML
  should prefer a retained sanitized document model with explicit resources,
  selection, links, search, accessibility, and print/export;
- Surf and sites requiring a real browsing engine need a narrowly isolated
  in-process or separate-process content peer with a closed navigation,
  history, download, permission, input, accessibility, crash, and pixel/surface
  contract. It may not host shell chrome, arbitrary toolkit widgets, or expose
  DOM/native handles to apps;
- external OS URL handling is an additional explicit action, never silent and
  never counted as implementing Surf history/tabs/content/interactions;
- Retro's current same-origin WebView/EmulatorJS route should be replaced by a
  worker/engine surface if feasible rather than treating emulator UI as web
  content.

The selected content peer must have process/site isolation, navigation and
scheme allowlists, download mediation into VFS, permission UI, storage/cookie
ownership, resource limits, crash recovery, keyboard/IME/clipboard/a11y
integration, and an offline/packaging story. If full in-app web behavior cannot
be delivered, final scope requires the user's explicit decision.

Exit gates:

- real native audio device output passes timing, simultaneous streams, volume,
  mute, interruption, sleep/wake, underrun, and teardown tests;
- media and camera use real files/devices and real permission denial/revocation;
- each domain surface passes command/result, edit/history, import/export,
  failure, stale completion, remount, and disposal suites;
- web/document journeys prove actual in-app behavior, isolation, navigation,
  downloads, IME/clipboard/accessibility, crash containment, and policy. An OS
  browser opening successfully is not this gate.

### Milestone 10 — Core desktop release before full app rollout

Before broad app work, cut an internal native build containing the complete
shell plus Calculator and the service exercisers needed to prove boot, storage,
ordinary controls, editing, menus/dialogs/sheets, multiwindow, workers,
networking, audio, clipboard/drag, accessibility, and crash recovery. These
exercisers are tests/fixtures, not fake replacement apps.

Exit gates:

- install on a clean macOS machine, launch from Finder without Terminal, work
  fully offline for core and bundled features, and run provisioned optional
  ROM/disc/package content offline after installation; log in/out/restart,
  retain data across process and version restart, and uninstall/reinstall
  without deleting the data root unless explicitly requested. Network apps
  additionally require real online tests; offline mode must fail them clearly
  rather than masquerade as success;
- real native launch, IME, VoiceOver, clipboard, drag/drop, audio, worker/SAB,
  networking, sleep/wake, scale/resize, crash recovery, and diagnostics gates
  pass or are explicitly `unavailable` (which blocks promotion);
- no browser page/webview hosts the shell or ordinary UI, and no public native
  handle facade exists;
- browser Calculator and shell regressions plus all repository gates pass.

### Milestone 11 — Implement and verify every frozen-roster application

The following is the minimum current-source capability inventory for the 92
static entries in `APPS` at `6fe6311af`. It was built from the registry,
manifests, application sources, and the domain/native-surface callers in the
capability matrix. The generated Milestone 0 inventory is authoritative for
additional requirements discovered by imports or runtime traces; this table is
not permission to omit them.

For each row, “journey” means: launch through the normal registry in a fresh
native process; enumerate and inspect all expected UI; exercise the named
capabilities and meaningful create/open/edit/save/reopen behavior; test
multiwindow/background/tray/service lifecycle where present; quit and relaunch;
restart the desktop; verify retained data; inject primary failure; check
keyboard and VoiceOver; and compare the corresponding browser journey. Optional
content is provisioned according to its current package/user-content policy.

#### Productivity, communication, system, and native-surface apps

| Registry id | Minimum required native capabilities and app-specific journey |
|---|---|
| `surf` | Full in-app web-content architecture decision and implementation: navigation/history/address/search, input/IME, links, downloads to VFS, permissions, isolation, crash recovery, accessibility, and external-open action. OS external handoff alone is not parity. |
| `spin` | CodeEditor, retained/sanitized preview content, VFS documents, tabs/navigation, editing/undo/IME, share/export, and preview failure. |
| `buzz` | Login and multiple chat/IM windows, text editing/IME, persisted chat/script data, presence/peer protocols, sounds, tray/background lifecycle, invites and reconnect. |
| `butler` | Worker-hosted model/tool loop, network and local-model paths, settings storage, assistant character semantics, speech/audio, tool permission/failure, cancellation, and restart. |
| `wire` | Peer discovery/library/search, resumable file transfer, partials database, VFS import/export, drag/drop, wishlist/settings, offline/reconnect, integrity and conflict cases. |
| `chirp` | Network timeline/posting, identity/data store, media player/image content, compose editing/IME, cache/offline/reconnect and durable state. |
| `beacon` | Feed/network store, split/list navigation, isolated or retained document content for article/preview WebView use, links, search, offline and malformed-content cases. |
| `amp` | Native audio graph, MIDI/FluidSynth/backends, worklet/DSP replacement, analyser and sequencer Canvas, file open/save, multiwindow cluster, tray/background ownership and underrun recovery. |
| `cam` | Real camera permission/device lifecycle through the host camera service, frame sampling/filters/snapshot, VFS export, denial/revocation/disconnect and restart. |
| `groove` | Native audio/MIDI sequencing, editing, playback clock, persistence/file operations, simultaneous audio and device/interruption handling. |
| `viewer` | Coupled PDF pages/thumbnails, lazy render/search/zoom/scroll, links, print/export if exposed, malformed/encrypted/large PDF, stale render and disposal. |
| `calc` | Accepted retained baseline plus live native window, keyboard/focus, all 19 controls, five scenarios/28 PNGs, lifecycle and accessibility. |
| `installer` | Existing package policy, online/offline catalog/package resolution, progress/cancel, integrity/license/error, VFS install state, restart and Add/Remove interoperability. |
| `help` | Retained `HtmlDocument`/markdown content, navigation/search/deep links, code/preformatted text, images/resources, accessibility and missing document. |
| `tips` | Tip navigation, startup/welcome policy, persistence, links, disable/re-enable and login/session behavior. |
| `atlas` | Canvas map rendering/input/zoom/pan, packaged datasets and remote tiled source where configured, cache/offline, selection and accessibility alternative. |
| `omnia` | Reader `HtmlDocument` content, library/network retrieval, navigation/search/selection/links, offline/cache, malformed/untrusted content and accessibility. |
| `stickies` | Multiple persistent editable windows, IME/selection/undo, colors/geometry, VFS identity, close/quit semantics, crash/restart retention. |
| `text` | CodeEditor plain/language editing, WebView-derived preview replaced by selected content architecture, VFS drafts/versions, IME/undo/search/share/speech and reopen. |
| `scribe` | CodeEditor document editing, syntax/language behavior, VFS drafts/versions, IME/undo/search, dirty-close/restart and accessibility. |
| `page` | Full RichTextEditor operations, selection/format/link/embed, editing/IME/undo, VFS/versioning, collaboration, print/PDF export and stale embed lifecycle. |
| `sheet` | Native Sheet grid, cell/formula editing/IME/selection/fill/resize/images/history, clipboard, collaboration, VFS/versioning, export and large-grid performance. |
| `slide` | Native Slide editing/presentation, objects/backgrounds/images/scripts, IME/selection/undo, collaboration, links/files, PDF export and full-screen presentation lifecycle. |
| `mail` | Mail storage/transport, folders/table/preview including demanded whitespace, compose editing/IME/attachments, HTML/document policy, invites, offline/retry and restart retention. |
| `solitaire` | Complete CardTable layout/input, deal/drag/rules/win flow, sounds, settings/statistics persistence, keyboard/VoiceOver alternative and restart. |
| `hearts` | CardTable, game/rules/scoring, peer/multiplayer behavior where configured, sounds, persistence, disconnect/reconnect and accessible play. |
| `brush` | All Canvas pixel operations, tools/cursors/resize/overlay, pointer capture, file import/export, collaboration cursors, history, drag/drop and large-image limits. |
| `burst` | VectorCanvas render/edit/text/measure, selection/tools/history, SVG/PNG import/export, collaboration, IME for text and complex-document performance. |
| `clock` | Clock Canvas, timers/alarms/calendar interactions, wall-clock/timezone/sleep-wake correctness, audio, persistence and background/tray lifecycle. |
| `calendar` | Calendar views, multiple editor windows, recurrence/categories, editing/IME, mail invites, tray/background reminders, persistence, timezone/DST and restart. |
| `tasks` | Task editing/reordering/completion, IME, dates/state persistence, file/share integration where present, drag, restart and accessibility. |
| `usage` | VFS scan, table/tree and Canvas sunburst, cancellation/live changes, permissions/errors, huge-store performance and accessible data alternative. |
| `cards` | Card collection/table UI, peer/roster integration, multiple windows, persisted store, invites/reconnect and accessible interactions. |
| `internals` | Process/registry/VFS/network/bus/performance diagnostics, Canvas charts, safe typed inspection/edit operations, redaction, unavailable services and restart. |
| `terminal` | TerminalSurface replacing xterm-only realization, PTY/WASI/shell and remote sessions, SAB/futex, resize/marks/scroll, IME/clipboard, SSH/Telnet/network, exit/restart. |
| `linux` | Linux worker/WASM boot, SAB/WASI/9P VFS, display/terminal/input, network/audio, packages/disks/journals, shutdown/restart, failure diagnostics and offline provisioned boot. |
| `glyphs` | Font/glyph enumeration, search, selection, OS clipboard portable/raw behavior, missing glyph/fallback, keyboard and VoiceOver. |
| `settings-screensaver` | Saver selection/configuration/preview, persisted idle policy, real activation/dismissal and unavailable saver content. |
| `settings-packages` | Installed/optional package inventory, install/remove/progress/cancel, owners/running-app coordination, integrity, offline and restart. |
| `settings-security` | Security/reach/permission state, credential/redaction policy, confirmation, persistence, denied/unavailable services and restart. |
| `settings-network` | Native network/vnet/peer configuration and status, table persistence, validation, apply/rollback, offline/reconnect and diagnostics. |
| `settings-speech` | Native speech/voice selection and preview plus Canvas/media use found in source, persistence, unavailable voices, interruption and accessibility. |
| `settings-display` | Theme/accent/scale/effects/wallpaper/display choices, multi-scale viewport reaction, persistence/rollback and reduced motion. |
| `settings-yorenet` | Identity/sharing/peer state, consent/reach policy, online/offline, invite/connect/disconnect, persistence and secret redaction. |
| `settings-sync` | Folder/account sync configuration, conflict/progress/cancel/offline/reconnect, durable credentials/state and restart recovery. |
| `filer` | Multiwindow VFS browsing, tree/table/icon views, open/create/rename/title-edit, selection, internal/external drag/drop, trash/restore, clipboard, dialogs, versions and huge folders. |
| `archiver` | Worker compression/extraction, formats and classic Mac forks, VFS streaming/progress/cancel, retained/isolated text/document preview replacing WebView dependence, unsafe-path rejection and corrupt archives. |
| `reversi` | Board render/input/rules/AI or peer path present in source, persistence, sounds if used, restart and keyboard/VoiceOver play. |
| `retro` | Replace current WebView/EmulatorJS route with a packaged worker/engine or explicitly approved isolated engine peer; ROM policy, Canvas/input/audio, save state, restart, missing content and offline provisioned run. |

#### Full-screen and windowed games, engine applications, wallpapers, and savers

| Registry id | Minimum required native capabilities and app-specific journey |
|---|---|
| `snake` | Full-screen retained game, keyboard/pointer, timing, restart/quit, wallpaper takeover/restore, persistence and audio if present. |
| `arkanoid` | Full-screen game Canvas/input/timing/restart/quit, takeover/restore, collision/game-complete path and audio if present. |
| `chomp` | Full-screen retained game input/timing/restart/quit, takeover/restore and complete play flow. |
| `invaders` | Full-screen Canvas/game input/timing/restart/quit, takeover/restore, sprites/audio and complete play flow. |
| `mines` | Full-screen game pointer/keyboard/timer/restart/quit, takeover/restore, win/loss and persistence. |
| `walls` | Full-screen retained game input/timing/direction/restart/quit, takeover/restore and complete play flow. |
| `snake-app` | Windowed twin through normal multi-root window policy; complete game, pause/restart, input focus, close/reopen and state separation from full-screen twin. |
| `arkanoid-app` | Windowed twin; Canvas/game input, pause/restart, focus/capture, close/reopen and full-screen twin isolation. |
| `chomp-app` | Windowed twin; complete input/restart/close/reopen and twin state isolation. |
| `invaders-app` | Windowed twin; Canvas/game/audio, input/restart/close/reopen and twin state isolation. |
| `mines-app` | Windowed twin; pointer/keyboard/timer, win/loss/restart/close/reopen and twin state isolation. |
| `walls-app` | Windowed twin; input/direction/restart/close/reopen and twin state isolation. |
| `tetris-app` | Windowed game Canvas/input/timing, MIDI/native audio loop, pause/restart/close, sleep/wake and persistence. |
| `asteroids-app` | Windowed Canvas game/input/timing/audio, pause/restart/close, capture/focus and complete play flow. |
| `teapot` | Worker-owned Canvas/display pacing, semantic suspension, resize/scale, input if present, worker failure/restart and teardown. |
| `pinball` | Canvas game, pointer/keyboard including global key-up semantics, physics/timing/audio, pause/restart/close and focus loss. |
| `classicube` | EngineSurface, packaged/provisioned engine assets, worker/WASM, Canvas/input/pointer lock/audio/network, failure/restart and offline provisioned boot. |
| `doom` | EngineSurface, worker/WASM, Canvas/input/pointer lock/audio and multiplayer/network path, package policy, restart and teardown. |
| `wine` | Wine/BoxedWine engines, workers/SAB/futex, rootless multiwindow Canvas, guest chrome/menu/input/IME/clipboard, audio/network/VFS overlays, packages, freeze diagnostics, save/restart and crash recovery. |
| `executor` | Executor worker and framed/rootless Canvas windows, classic Mac input/menus/clipboard, audio/MacTCP, VFS files/type/creator/resource forks, IDBFS migration, restart/switch mode and cleanup. |
| `dosbox` | Worker/WASM and transferred Canvas, sync VFS/SAB, keyboard/pointer/audio, DOS package/file policy, reboot/quit, disk persistence and offline provisioned run. |
| `flash` | FlashConsole/Ruffle-equivalent isolated engine, catalog/package policy, playback controls/audio/input, network policy, failure/restart and content compatibility. |
| `scummvm` | Worker/WASM transferred Canvas, VFS/package game content, input/audio, boot/reboot/quit, persistence and offline provisioned run. |
| `tic80` | Worker/WASM transferred Canvas, cart open/error, input/audio, reboot/quit, VFS cart policy and offline provisioned run. |
| `tuxracer` | EngineSurface, worker/WASM/native engine realization, input/pointer/audio, package policy, restart and offline provisioned run. |
| `wasm4` | Wasm4Console, cart open/error, input/audio, VFS/file policy, restart and offline provisioned run. |
| `machines` | Gallery/settings plus every shipped backend (mock, Mini vMac, BasiliskII, v86, QEMU, TinyEMU): Canvas/Terminal, workers/SAB, input/pointer lock/clipboard, audio/network/9P, package media, snapshots/CBHD overlays/journals, power/restart and crash recovery. |
| `matrix` | Wallpaper Canvas/animation, scale/resize, takeover/restore, suspension/frame pacing and cleanup. |
| `conway` | Wallpaper Canvas/simulation, input where present, scale/resize, suspension/takeover and cleanup. |
| `snow` | Wallpaper animation, scale/resize, frame pacing, takeover/restore and cleanup. |
| `sonar` | Wallpaper animation and any audio/analyser integration, scale/resize, takeover/restore and cleanup. |
| `mandelbrot` | Canvas pixel rendering, zoom/input, scale/resize, compute scheduling/cancellation, takeover/restore and cleanup. |
| `turing` | Wallpaper simulation/rendering, scale/resize, suspension/takeover and cleanup. |
| `crosshair` | Wallpaper pointer tracking/rendering, scale/resize, takeover/restore and cleanup. |
| `bouncing-logo` | Screensaver animation, idle activation, input dismissal, scale/resize, lock interaction and cleanup. |
| `starfield` | Screensaver animation, idle activation/input dismissal, scale/resize, lock interaction and cleanup. |
| `pipes` | Screensaver animation, resize-triggered safe restart, idle activation/input dismissal, lock interaction and cleanup. |
| `flying-toasters` | Screensaver animation/assets, idle activation/input dismissal, scale/resize, lock interaction and cleanup. |

Implementation order within this milestone is dependency-driven, not permission
to finish partially:

1. ordinary retained productivity/system apps with no special surface;
2. plain editing and Canvas apps;
3. code/rich/sheet/slide/vector/PDF/terminal document surfaces;
4. network/peer/audio/media/camera apps;
5. worker/SAB/WASM and engine apps;
6. web/document content apps after the explicit content-peer decision;
7. wallpapers, savers, twin modes, background/tray/service interactions;
8. a final all-roster sweep in clean, upgraded, offline/provisioned, online,
   restart, and browser-reference configurations.

Milestone exit gate: all 92 rows have an owned, reviewed capability record and
passing required journeys. No registry filtering, hidden Start item, disabled
manifest, placeholder surface, unconditional external handoff, or late generic
unsupported path is allowed. Missing optional user content must show the
existing install/provision workflow and still allow the app shell to launch.

### Milestone 12 — Self-contained release, upgrades, diagnostics, performance, and security

#### Reproducible packaging

1. Produce a signed macOS `.app` with the native launcher, pinned Bun runtime,
   Bun FFI/Skia library, SDL3, application/worker sources or an explicitly chosen
   release artifact graph, diagnostics metadata, Yoga artifacts, required
   fonts/assets/engine runtimes, and the
   versioned asset/package manifest. Optional disc/ROM/media remains governed
   by the existing install/user-content policy.
2. Pin every native/compiler/package input with license, source revision,
   artifact hash, build command, minimum deployment target, and architecture.
   Build the first required Apple Silicon artifact from a clean checkout. Add
   Intel/universal output only after declaring it supported and running the
   same native gates; do not make host architecture leak into semantic code.
3. Codesign the launcher, Bun runtime, FFI library, frameworks/helpers/content peers,
   and nested executables consistently; enable hardened runtime and notarize.
   Verify Gatekeeper launch from a downloaded/quarantined artifact.
4. Keep application code/resources immutable and user data in the versioned
   application-support root. Updater staging, rollback, and app replacement
   never delete user data. Uninstall and factory reset are distinct actions.
5. Run a clean-machine install with no Homebrew, Xcode, repository, developer
   environment, or network. Core/bundled features must start offline; optional
   content previously provisioned must run offline; network apps require their
   separate real-online journeys.
6. Build release artifacts twice in clean environments and compare the
   deterministic portions byte-for-byte; document unavoidable signing/timestamp
   variance separately.

##### Implemented M12 release signing, notarization, and provenance tooling

`bun run native:package` (`scripts/native/package-compiled-desktop.mjs`, backed by
`scripts/native/release-signing.mjs` and
`scripts/native/native-desktop-package-record.mjs`) keeps local ad-hoc signing
(`--sign -`) as the default with zero breaking changes, and adds full Developer ID
Hardened Runtime release signing, Apple notarization, stapling, distributable
archiving, and Gatekeeper verification:

- **Inside-out signing order:** `release-signing.mjs` discovers every nested
  Mach-O binary under `Contents/` deepest-first (excluding the primary
  `CFBundleExecutable` binary and ignoring non-Mach-O files and Java `.class`
  headers), signs nested libraries (`MH_DYLIB`/`MH_BUNDLE`) with
  `--force --timestamp --options runtime` (no entitlements), signs nested helper
  executables (`MH_EXECUTE`) with `--force --timestamp --options runtime --entitlements`,
  signs the outer `.app` bundle last with entitlements, and verifies with
  `codesign --verify --deep --strict --verbose=2`.
- **Hardened Runtime entitlements (`scripts/native/entitlements/yore-desktop.plist`):**
  applied by default for Developer ID builds (override via `--entitlements`):
  - `com.apple.security.cs.allow-jit`: required for Bun JavaScriptCore JIT and
    Wasmtime/WebAssembly JIT pages under Hardened Runtime.
  - `com.apple.security.cs.allow-unsigned-executable-memory`: required for Bun
    compiled runtime and embedded JIT/WASM executable memory mappings.
  - `com.apple.security.cs.disable-library-validation`: required for `bun:ffi`
    `dlopen` of bundled native dylibs (`libyore-skia.dylib`, `libSDL3.dylib`,
    `libyore-rtc.dylib`, ANGLE) and system/third-party media plugins; teams with
    strictly team-signed-only dylib graphs may supply a tighter plist via
    `--entitlements`.
  - `com.apple.security.device.camera` and `com.apple.security.device.audio-input`:
    required under Hardened Runtime alongside `Info.plist`
    `NSCameraUsageDescription` and `NSMicrophoneUsageDescription`.
  - Non-sandboxed Developer ID apps permit outbound/inbound networking under
    Hardened Runtime without App Sandbox `com.apple.security.network.*` keys.
- **CLI flags and environment variables:**
  - Signing: `--sign <identity>` (`YORE_CODESIGN_IDENTITY`, default `"-"`),
    `--entitlements <path>` (`YORE_CODESIGN_ENTITLEMENTS`). Ad-hoc signing rejects
    `--notarize`, `--staple`, and `--verify-gatekeeper`.
  - Archiving: `--archive <zip|dmg>` (`YORE_RELEASE_ARCHIVE`; defaults to `zip`
    with `--notarize`), `--archive-output <path>`, `--notarize-dmg` (shorthand
    for `--notarize --archive dmg`, signs and staples both `.app` and `.dmg`).
    For `.zip` notarization with stapling, the `.app` is stapled and validated and
    the distributable `.zip` is then rebuilt via `ditto -c -k --keepParent` so the
    archive contains the stapled bundle.
  - Notarization auth (configure exactly one; secrets are never logged or written
    to manifests):
    - Keychain profile: `--keychain-profile <name>` (`YORE_NOTARY_KEYCHAIN_PROFILE`),
      optional `--keychain <path>` (`YORE_NOTARY_KEYCHAIN`).
    - App Store Connect API key: `--key <path>` (`YORE_NOTARY_KEY_PATH`),
      `--key-id <id>` (`YORE_NOTARY_KEY_ID`), `--issuer <uuid>`
      (`YORE_NOTARY_ISSUER`).
    - Apple ID: `--apple-id <email>` (`YORE_NOTARY_APPLE_ID`),
      `--team-id <id>` (`YORE_NOTARY_TEAM_ID`), `--password <app-specific>`
      (`YORE_NOTARY_PASSWORD`).
  - Verification & inspection: `--staple` / `--no-staple` (default `true` with
    `--notarize`), `--verify-gatekeeper` / `--skip-gatekeeper` (`spctl --assess --type execute --verbose=4`,
    mandatory with `--notarize`), `--record <path>`, and `--dry-run` (prints the
    redacted execution plan JSON without requiring Apple credentials or a built
    FFI library). Non-Accepted `notarytool` submissions automatically fetch
    `xcrun notarytool log <id>` with secrets redacted.
- **Provenance record (`native-desktop-package-record.mjs`):**
  `Contents/Resources/package.json` is written prior to signing (so the bundle
  seal is never invalidated) with schema-validated, deterministically serialized
  metadata including `signing`. Post-notarization facts (`submissionId`, `stapled`,
  `gatekeeperAssessed`, `archive: { format, path, sha256 }`) are emitted to the
  external provenance record (`--record <path>` or `<output-stem>.package-record.json`
  when notarizing/archiving) without storing credentials.
- **Remaining live release sign-off (tracked on #2706):**
  - Execute a live Developer ID signed + notarized + stapled build with Apple
    credentials and archive the resulting `*.package-record.json`.
  - Verify Finder launch of the quarantined `.dmg`/`.zip` release on a clean
    supported macOS machine without Homebrew, Xcode, or repository checkout.
  - Complete physical-hardware HID, IME, and VoiceOver release acceptance.

#### Diagnostics and recovery

1. Emit structured, bounded, redacted logs for bootstrap/session state, renderer
   frames/failures, native callbacks, storage transactions/migrations, workers,
   network, audio/media, content peers, and application ownership. Correlation
   IDs are lifetime-bound and never resolve native objects.
2. Provide a user-visible diagnostic bundle containing version/build manifest,
   platform facts, capability status (`pass`/`unavailable`/`failed`), crash and
   recovery records, storage integrity summary, and recent redacted logs. Never
   include file contents, credentials, peer private keys, clipboard data, or
   arbitrary URLs by default.
3. Preserve the repository's targeted debug switches in an injected settings
   service. Native diagnostics cannot rely on `localStorage` globals.
4. Detect startup crash loops and offer safe diagnostics/recovery without
   deleting data or silently disabling roster apps.

#### Performance

1. Before optimization, record approved budgets and browser/native baselines for
   cold/warm launch, login-to-desktop, first app launch, resize/scale, input-to-
   paint latency, sustained/idle frame cadence, idle CPU, memory, pixel upload,
   text/layout, accessibility-tree update, worker throughput, audio underrun,
   VFS small/large operations, migration, and representative engines.
2. Instrument the whole handoff chain before adding workarounds. Measure event
   queues, invalidation/coalescing, draw/layout/text time, upload time, dropped
   frames, worker backpressure, audio fill, network buffers, and storage waits.
3. Optimize only within ownership boundaries: dirty-root/layout/paint regions,
   buffer reuse, Metal upload after correctness, glyph/image caches with
   lifetime limits, worker scheduling, streaming I/O, and offscreen/suspended
   root pacing. Never special-case an app or reduce feature fidelity to hit a
   benchmark silently.
4. Stress multiwindow, large VFS, rich documents, video/audio, peer transfers,
   and the heaviest provisioned engines concurrently. Verify bounded memory and
   responsive shell/IME/VoiceOver.

#### Security and host-file boundaries

1. Validate every native C ABI argument and length; use generation/lifetime
   checks; make disposal idempotent; fuzz malformed event/pixel/editing/a11y
   records; reject integer overflow and stale buffers.
2. Root-confine packaged assets and application data. Resolve symlinks and
   traversal before access. External drops, user-selected files/directories,
   and security-scoped URLs receive explicit, minimal, revocable leases. Apps
   get VFS values/streams, not ambient host filesystem access.
3. Enforce network scheme/domain/redirect/size/credential policies. TLS errors
   fail closed. Content peers are sandboxed, site/process isolated as selected,
   resource-limited, and unable to load shell code or call native C ABI APIs.
4. Give workers/engines the minimum filesystem/network/audio privileges their
   protocol requires. Validate guest paths, archive extraction, downloads,
   forks, shared-memory bounds, and IPC messages.
5. Threat-model update/package manifests, migration imports, VFS bundles,
   plugins/droplets/scripts, web content, peer data, emulators, and diagnostic
   export. Add malicious fixtures and keep secrets out of logs/crash reports.

Exit gates:

- clean unsigned-development and signed/notarized release builds are
  reproducible from documented pinned inputs;
- a quarantined release installs and launches from Finder on a clean supported
  macOS machine, offline for core/provisioned content and online for network
  journeys, without Homebrew/Xcode/repository state;
- upgrade from the prior release and schema fixtures retains all data; rollback
  refuses incompatible stores safely or restores the staged backup;
- performance budgets pass under the approved hardware/configurations, with
  traces attached; unavailable hardware is recorded and blocks the applicable
  release claim;
- security review and malicious-input tests pass, and host-file/content-peer
  boundaries have no generic escape hatch.

### Milestone 13 — Final verification, drift reconciliation, and PR

1. Rebase or merge the latest target branch. Diff `sdk/system/apps.ts`, every
   manifest, widget/command/frame contracts, storage owners, worker entries,
   vendor pins, and browser bootstrap against `6fe6311af`. Add and test drift,
   or obtain the user's explicit scope decision; do not move the baseline
   continuously during implementation.
2. Regenerate the capability and app ownership artifacts. Zero required rows
   may be `unavailable`, hidden, placeholder, late-unsupported, unowned, or
   browser-shell-hosted. Optional external content may be missing only through
   its declared provision workflow.
3. Run from fresh processes and fresh data, migrated browser data, upgraded
   native data, corrupt/crash fixtures, offline core, provisioned offline
   engines, and real online peers. Repeat logout/restart and clean shutdown.
4. Run native-real checks: Finder launch, window resize/scale, all input,
   actual IMEs, clipboard, Finder drag/drop, VoiceOver, audio/media/camera,
   sleep/wake, network reconnect, content-peer isolation/crash, multiwindow
   shell/transitions, all 92 app journeys, crash recovery, diagnostics, and
   package upgrade. Marking a required check unavailable blocks completion.
5. Run browser regressions with the repository-pinned agent-browser only:
   login/logout/boot, shell and reference visual comparisons, every changed
   app journey, engines on the real preview where relays are required, service
   worker/TypeScript/isolation boot, and screenshots inspected against the full
   expected contents.
6. Run the unfiltered native graph compile, no-DOM boundary gates, exact vendor
   rebuild/provenance checks, focused native/renderer/storage/protocol tests,
   all five Calculator CPU scenarios/28 PNGs, and all four repository CI gates:
   `bun run lint`, `bun run format:check`, `bun run typecheck`, `bun test`.
7. Write the required session blog post, build release/verification evidence,
   commit only owned paths explicitly, push, and open the PR with scope,
   architecture decision records, migration/upgrade notes, app/capability
   matrices, test results, native and browser screenshots/recordings, known
   limitations that are genuinely outside the agreed scope, and rollback plan.

Final exit gate: the PR is open and all preceding gates pass. Completing this
planning document, the Calculator milestone, the host feasibility spike, the
core desktop, or a subset of apps does not complete the active objective.

## Dependency graph and gate interpretation

The intended critical path is:

```text
M0 evidence freeze
  -> M1 native host feasibility
  -> M2 native runtime/artifact scaffold
  -> M3 session lifecycle + M4 durable storage
  -> M5 complete semantic shell/renderer integration
  -> M6 OS input/IME/a11y + M7 workers/SAB
  -> M8 network + M9 audio/media/docs/web
  -> M10 core native release
  -> M11 all 92 applications
  -> M12 release hardening
  -> M13 drift reconciliation, full verification, PR
```

M3 and M4 may be developed in parallel after M2, as may M6/M7 and M8/M9 after
their prerequisites, but their integration gates remain ordered. Milestone 2's
fresh-process check is deliberately a recording/CPU scaffold; the first normal
registry launch through the real desktop is a Milestone 5 gate. This avoids
claiming later shell/storage/session integration from an early module-loader
probe.

“Unavailable” is evidence, not a pass. It is appropriate during development
and in reports when a real service or test environment is absent. A required
native-real, VoiceOver-real, clean-machine, provisioned-content, or online-peer
gate must later run and pass before the relevant milestone and final objective
can complete.

## Durable verification resources

- [Renderer reorientation](./renderer-reorientation-20260919.md)
- [Platform-layering rule](../.claude/rules/platform-layering.md)
- [`shell/main.ts`](../js/main.ts), [`shell/boot-session.ts`](../js/boot-session.ts),
  [`boot.js`](../boot.js), and [`sw.js`](../sw.js)
- [`sdk/platform/ui-environment.ts`](../sdk/platform/ui-environment.ts),
  [`sdk/platform/runtime.ts`](../sdk/platform/runtime.ts), and
  [`sdk/platform/storage.ts`](../sdk/platform/storage.ts)
- [`sdk/platform/renderer/skia-renderer.ts`](../sdk/platform/renderer/skia-renderer.ts),
  [`sdk/platform/renderer/canvas-ui-environment.ts`](../sdk/platform/renderer/canvas-ui-environment.ts),
  and [`sdk/system/windows/mount.ts`](../js/app-mount.ts)
- [`sdk/gui/internal/editing-session-contract.ts`](../sdk/gui/editing-session-contract.ts)
  and [`sdk/platform/renderer/types.ts`](../sdk/platform/renderer/types.ts)
- [`sdk/system/files/internal/user-fs.ts`](../js/vfs/user-fs.ts),
  [`sdk/system/files.ts`](../js/vfs/index.ts), and
  [`sdk/system/files/internal/versions-policy.ts`](../js/vfs/versions-policy.ts)
- [`sdk/platform/clipboard.ts`](../sdk/platform/clipboard.ts),
  [`sdk/platform/audio.ts`](../sdk/platform/audio.ts),
  [`sdk/platform/make-worker.ts`](../js/make-worker.ts), and
  [`sdk/lib/emulator.ts`](../js/wasm-worker/worker-host.ts)
- [`scripts/check-app-nodom.mjs`](../scripts/check-app-nodom.mjs),
  [`scripts/check-programs-nodom.mjs`](../scripts/check-programs-nodom.mjs), and
  [`tsconfig.calc.nodom.json`](../tsconfig.calc.nodom.json)
- [`vendor/canvaskit/manifest.json`](../vendor/canvaskit/manifest.json),
  [`vendor/canvaskit/SOURCE.md`](../vendor/canvaskit/SOURCE.md),
  [`vendor/yoga/manifest.json`](../vendor/yoga/manifest.json), and
  [`vendor/yoga/SOURCE.md`](../vendor/yoga/SOURCE.md)

The temporary text probe and native feasibility notes informed this plan, but
the durable source manifests, capability matrix, architecture decisions, tests,
and release evidence must live in the repository/PR before implementation is
complete.
