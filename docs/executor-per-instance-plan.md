# Executor: one engine instance per Mac app — a plan

**Status (2026-07-17):** Phases 1 + 2 shipped (per-instance engines, one taskbar
entry per app via the menubar-strip-as-primary, per-instance System Folders),
plus the front-door work below (the tray icon retired for the **Executor hub**).
Phase 3 (cross-app clipboard) is **engine-gated** — it needs the SDL2 vdriver to
implement `putScrap`/`getScrap` (a C++ change + wasm rebuild), see below. Phase 4
is polish (real app icons — shipped; framed-mode is now a single-instance mode
that shares the hub, not a dead end).

## The front door: retire the tray icon, add an "Executor" hub

The old app-wide tray icon existed to be a handle to the otherwise-windowless
frameless app. Per-instance, every Mac app has its own taskbar entry, so it's
obsolete — **removed**. Its two app-wide actions move into a hub window:

- **Start-menu "Executor" opens the hub** (`hub-view.ts`), modelled on Wine's
  catalog: one window, two tabs. **Installed Apps** lists the launchable Mac
  software (the Browser, plus every APPL in `/Home/Library/Mac`); a row spawns
  that app's own engine instance. **Compatibility Database** embeds the ARDI
  compat view (a placeable Box now, not an auto-appending Window). The
  frameless↔framed **mode toggle** lives in the footer.
- **Both modes share one manager** (`createManager`, replacing the split
  frameless/framed factories) so the hub is the front door for each — frameless
  spawns per-instance rootless engines, framed mounts the single Mac screen.
  This is also what keeps framed mode reachable (the mode toggle + compat DB are
  in the hub, not the dead tray).
- The **Browser instance** is labelled "Browser" (distinct from the hub's
  "Executor" entry); `onInstanceExit` uses `maybeQuit` so an open hub keeps
  Executor alive until nothing — hub included — is left.

Filer double-click still spawns an app directly (bypassing the hub); the hub is
the alternative launcher + the home for system-wide Executor actions.

Goal: change Executor from **one shared Mac** to **one Mac per app**, matching
how pc runs Windows programs under Wine. Double-clicking a classic Mac
application boots its *own* Executor engine running just that app; two apps
means two engines, side by side, each its own pc window(s) and one taskbar
entry. This is the Wine model (`js/apps/wine/`: one isolated interpreter
instance per `.exe`, keyed by inode), brought to Executor.

## Why (and why it isn't what we have)

Executor today is a `singleton` (`js/apps/executor/index.ts`): one engine, one
shared System Folder, one menubar, one Finder/Browser. And upstream Executor is
**single-application-at-a-time** — `NewLaunch` (`src/launch.cpp`) *replaces* the
running app in place (`reinitialize_things()` + `ROMlib_InitZones()` wipes the
prior app's heap, then `launchchain`), and the MultiFinder "launch-and-keep-me-
running" flag (`launchContinue`) is honored at zero sites. So the shared
instance can only ever show **one Mac app at a time**.

Per-instance flips that limitation into a feature and pays off three things at
once:

1. **Real concurrency.** Multiple Mac apps visible at once — which the singleton
   fundamentally cannot do — because each is its own engine.
2. **Issue #638 becomes free, both halves.** The hard "inject a launch into the
   already-running shared Mac" case *dissolves*: there is no shared Mac to inject
   into, so every launch is the cold-boot **startup-app** path already shipped in
   PR #652 (`startupApp()` → Executor's command-line startup application). Launch
   == boot, exactly like Wine.
3. **pc's Filer is the Finder.** The classic-mac VFS plugin already makes Mac
   files first-class in pc's own Filer, so we mostly stop needing Executor's
   Browser as a file manager.

### Accepted costs

- **N full engines.** Each instance is a full wasm engine (~7.5 MB wasm + an
  8-thread pthread pool + memory growth toward 1 GB; `vendor/executor/SOURCE.md`).
  Three or four apps = three or four engines. Instances are *already* isolated —
  the engine is `MODULARIZE`/`EXPORT_ES6` so every boot is a scope-isolated
  factory instance (that's how relaunch works today), so coexistence is within
  the existing design, not new ground. If concurrent memory ever bites, the
  answer is a **concurrency cap / evict backgrounded instances**, not abandoning
  per-instance — 1–2 apps (the common case) is fine regardless. Not a gate; a
  tuning knob measured live during Phase 1.
- **No cross-app Mac clipboard by default.** Separate instances = separate Mac
  Scraps. Bridging is **engine-gated**: the SDL2/emscripten front-end doesn't
  override the vdriver's `putScrap`/`getScrap` (only the base in-memory impl; the
  clipboard code in `sdl2.cpp` is commented out), so a Scrap↔host-clipboard
  bridge means implementing those two hooks in the SDL2 vdriver via
  `SDL_SetClipboardText`/`SDL_GetClipboardText` (SDL2's emscripten port bridges
  those to the browser clipboard) — a C++ change + wasm rebuild, its own PR.
- **Per-instance System Folder.** Each engine wants its own `~/.executor`.
  Mitigation: a shared read-only base + a per-instance overlay (see Shared state).

Costs we *first overstated and then ruled out*: N menubars (focus-gated — only
the frontmost app's menubar ever shows), and N desktops colliding (rootless mode
draws no guest desktop fill; windows are just independent pc windows).

## The core model: instance = app = one taskbar entry

Each running Mac app is one Executor engine instance. In pc terms each instance
owns: its engine + mirror + compositor, its menubar strip, its System Folder
mount, and **exactly one taskbar entry**, regardless of whether it currently has
0, 1, or many document windows.

### The Browser is just another Mac app

Executor's bundled Browser (its Finder replacement) is **not privileged** — it's
simply the app an instance runs when it's booted with no startup app. This
already falls out of the #652 mechanics, no special-casing:

- **Start-menu "Executor"** → boot an instance with no `startupApp` →
  `executor_main` → `ExitToShell` → `launch_browser()`. An instance whose app is
  the Browser. (Exactly today's behavior; label "Executor", Apple/Executor icon.)
- **Filer double-click a Mac app** → boot an instance with that app as
  `startupApp` → `executor_main` launches the APPL directly and **never** calls
  `launch_browser()`. The Browser doesn't run at all.

So every instance runs exactly one Mac app — sometimes that app is the Browser,
sometimes it's a real application — and each gets its own strip-primary window
and taskbar entry uniformly. There is **no always-on Finder**: pc's Filer is the
everyday file manager; the Browser is opt-in via the Start menu.

### The menubar strip is the app's primary / anchor window

The linchpin (Eric's call). In frameless (rootless) mode each instance's menubar
strip becomes that app's **primary window**, doing triple duty:

- **Liveness anchor.** `keepsRunning()` (`js/app-registry.js:428`) keeps an app
  alive while it has a live window. The strip is a live window, so an app with
  every document window closed stays running — *menubar only* — like a real Mac
  app. This is the answer to the zero-window case: no new taskbar primitive, the
  strip is the handle.
- **The single taskbar entry.** Task buttons come from group-leads
  (`js/taskbar/task-buttons.js:69-70`: a window shows a button iff it has no
  `group` or is `group-lead`). Make the strip `group-lead` of
  `group="executor-<instanceId>"` and every content window a *subordinate* member
  of that group → exactly one button per app, content windows folded in. Today
  the strip is `noTaskButton`; we flip that and give content windows the group.
- **The menubar.** Unchanged — it's already the menubar bitmap, focus-gated.

The entry persists through backgrounding: the strip toggles `visibility:hidden`
when unfocused (not `minimized`, not `dataset.closed`), and a hidden-but-live
window still yields a task button. Clicking the entry re-activates the app
(raise the group → strip + frontmost window forward); with zero content windows
it just surfaces the menubar so the user can do File▸New.

Framed mode needs none of this: the whole Mac screen (menubar included) is
already one window per instance = one task button natively.

## Where the pieces live

### The registry: one "executor" app, a manager of N engines

`js/app-registry.js` keys processes by app id (one instance per id), so we do
**not** register N app ids. Instead the single `executor` registry process
becomes a **manager**: `create()` returns an instance that holds a
`Map<instanceId, EngineInstance>` where each `EngineInstance` = `{ driver,
compositor, strip, group }`. `openFile(appEntry)` boots a new engine into the
map; when the last engine quits, `maybeQuit("executor")` drops the record. All
windows still mount `app="executor"` (so `appWindows("executor")` sees them all);
the `group` attribute is what partitions them by instance.

- `js/apps/executor/index.ts` — the manager: instance map, `openFile` →
  spawn-or-focus, tray/menu, lifecycle. Stays DOM-free.
- `js/apps/executor/executor-window.ts` — the driver, now created **once per
  instance** (already parameterized; `startupApp()` from #652 is the launch
  hook). Each instance gets its own mirror + IDBFS mount.
- `js/apps/executor/rootless-window.ts` — the compositor, now **per instance**:
  its strip is the instance's primary window (group-lead, task button, app name +
  icon); content windows join `group="executor-<id>"` as subordinates; the focus
  gate keys on *this instance's* windows, not `app="executor"` generically.

### openFile: spawn or focus

```
openFile(appEntry):
  place the file in /Home/Library/Mac (unchanged, PR #648/#652)
  if it's an APPL:
      if an instance is already running that app  → focus that instance
      else                                        → boot a NEW instance,
                                                     startupApp = this app
  else (document): route to the creating app's instance (future) / Browser
```

Booting a new instance is the PR #652 cold-boot path verbatim — that work is
already done and tested; per-instance just stops making it a singleton.

## Shared state across instances

- **System Folder** (`~/.executor`: System, fonts, prefs, cnid map, embedded
  Browser). Options: (a) a shared read-only base image + a per-instance writable
  overlay (IDBFS namespaced per instance), or (b) a single shared IDBFS with
  care around concurrent writers. Lean (a). Prefs divergence is acceptable early.
- **Scrap / clipboard.** Not shared in v1. Follow-up: bridge each guest Scrap ↔
  the host clipboard so copy/paste works across Mac apps (and with the rest of
  pc).
- **Disks / MacVolumes.** The Disks mount (`/Home/Library/Mac/Disks`) can stay
  shared read-only across instances; each engine scans it at boot as today.
- **AppleEvents between apps** — genuinely gone, but neutral: single-app-at-a-time
  never had co-resident apps to AppleEvent anyway.

## Lifecycle

- **Launch** = boot an engine with the app as its startup app (#652).
- **Quit** (guest ExitToShell → process exit, already wired to `killApp`-style
  teardown) tears down *that instance*: dispose compositor, close its strip +
  windows, flush + terminate its pthreads, drop it from the manager map. The
  taskbar entry disappears with the strip.
- **Manager teardown** when the last instance goes: `maybeQuit("executor")`.
- Closing the app's taskbar entry (context "close") = quit that instance.

## Open questions

1. **Memory ceiling → concurrency cap.** How many concurrent engines is usable
   in a browser tab? Not a gate (isolation is already designed-in via
   `MODULARIZE`); if it bites, cap concurrent instances / evict backgrounded ones.
   Measured live during Phase 1, not up front.
2. ~~A persistent Finder?~~ **Resolved:** no always-on Finder. The Browser is
   just another Mac app — a Start-menu "Executor" launch runs a Browser instance;
   a Filer launch runs that app with no Browser. pc's Filer is the everyday file
   manager.
3. **Framed mode.** Per-instance framed = one Mac-screen window per app. Confirm
   it needs nothing beyond dropping `singleton` (likely true).
4. **System Folder sharing** mechanism (overlay vs. shared) — pick after Phase 0.
5. **Icon/label plumbing.** Feed the Mac app's name + `mac-icons.ts` icon to the
   strip's task button.

## Phasing (each lands green + demoable)

1. ✅ **De-singleton + per-instance strip-as-primary.** Manager map, per-instance
   compositor/strip, `group` partitioning, one task button per app, the
   zero-window menubar-only state. `openFile` spawns/focuses. (Shipped — two Mac
   apps side by side, each its own taskbar entry; #638 running-case free.)
2. ✅ **Per-instance System Folder.** Every `~/.executor` path is namespaced
   under the instance's IDBFS dir via ENV overrides, so concurrent engines never
   share an IndexedDB store. (Shipped alongside Phase 1.) The shared read-only
   base + overlay remains a *storage* optimization (each instance currently
   stores its own System Folder copy) — a follow-up, not correctness.
3. ⛔ **Scrap ↔ host clipboard bridge** (cross-app copy/paste). **Engine-gated** —
   implement `putScrap`/`getScrap` in the SDL2 vdriver (see costs above); its own
   engine-rebuild PR.
4. ✅ **Polish:** real app icons on entries (via `mac-icons.ts`, apple-glyph
   fallback). Framed mode stays single-instance but now shares the hub as its
   front door.
5. ✅ **Front door:** retire the tray icon; the Start-menu "Executor" entry opens
   the hub (Installed Apps + Compatibility Database + mode toggle); unify both
   modes under one `createManager`. (See "The front door" above.)
