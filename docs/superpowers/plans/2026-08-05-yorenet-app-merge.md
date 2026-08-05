# Plan: merge Sharing + Server into the YoreNet app

Fold `settings-sharing` (Sharing) and `server` (Server) into
`settings-yorenet` (Settings → YoreNet), producing ONE control panel for
everything YoreNet-facing: fabric status + identity, how this computer
presents itself to peers (name + services), and the live web server's
inspection views.

## Why

The three apps are one story told in three windows, with real overlap:

- **settings-yorenet** (371 lines) — fabric status hero (LED,
  peers/rooms/traffic, Connect/Disconnect) + the system identity (npub).
- **settings-sharing** (585 lines) — computer name, and three service
  toggles: File Sharing (+ shared-folder list), **Web Site**, Remote Shell.
- **server** (748 lines) — net-web's control panel: Status (with **the same
  serving on/off switch** Sharing toggles — both call
  `setServingEnabled`), Live KV, Files tree, Request Log.

The Web Site toggle literally exists in two apps today. And the user-facing
copy already frames all of it as YoreNet ("Visible on YoreNet as …", "hosts
your published site to other people on YoreNet"). One app removes the
duplicate switch, the "which panel was that in?" hunt, and two registry
rows.

## Target shape

Keep the app id **`settings-yorenet`**, label **"YoreNet"**,
`category: "setting"` (it stays at `/System/Settings/YoreNet` — the naming
rule says "settings live in Settings → YoreNet"). The other two ids are
deleted.

The window changes from a fixed 520×420 utility panel to a **tab layout —
one tab per service** (Eric's call, mockup approved shape:
`TabbedPane` across the top), roughly 720×560, singleton, resizable.

Tabs (each service tab carries a small LED in its tab label so on/off
state reads from any tab):

| Tab | Content | Source |
|---|---|---|
| **Status** | Fabric hero (LED, state line, Connect/Disconnect — **NO stat tiles**; the live peers/rooms/tx/rx figures live ONLY in the StatusBar, per Eric 2026-08-05) · **Computer Name card** (input + shuffle + save — hoisted here since the name fronts every service) · "This desktop's identity" panel (npub + copy, Chirp pointer) | settings-yorenet + sharing's name card |
| **File Sharing** | Enable checkbox in a service-header band (icon tile, description, LED, checkbox) · Shared Folders panel (list + Add Folder) | settings-sharing |
| **Web Site** | Enable ("Serving") checkbox in the service-header band — the ONE switch, collapsing Sharing's toggle and Server's Turn on/off · inner `Segmented` sub-views: **Overview** (hostname/docroot/pubkey, request stats, Visit live site) / **Live KV** / **Files** / **Request Log** | server + sharing's Web Site row |
| **Remote Shell** | Enable checkbox in the service-header band · access description (ports, consent) | settings-sharing |

Key moves vs. the three originals:

- **The enable checkbox for each service lives at the top of its own tab**
  (the service-header band from Sharing's serviceRow recipe, widened),
  not in a shared services list.
- A disabled service's tab content below the header **dims**
  (opacity/pointer-events, Sharing's existing foldersBlock pattern).
- Sharing's "Sharing" header band + any-on LED are dropped — the per-tab
  LEDs carry that state; the StatusBar keeps the fabric summary line.
- Server's `Sidebar`/`SplitView` goes away; its four views become the
  Web Site tab's `Segmented` sub-views (the per-view subscribe/refresh
  wiring keys off the same view signal, unchanged).

## File plan

```
js/apps/settings-yorenet/
  manifest.ts       — merged label/keywords/help + Server's `proxy:` block
  index.ts          — toolkitApp: singleton, resizable, ~720×560
  view.ts           — Window frame: TabbedPane (4 tabs) + StatusBar
  status-view.ts    — fabric hero + computer name + identity
  sharing-view.ts   — File Sharing + Remote Shell tabs (service header recipe)
  server-view.ts    — Web Site tab: header + Segmented Overview/KV/Files/Log
  store.ts          — identity model ops (existing)
  sharing-store.ts  — reserved-path policy + folder mutations (moved verbatim)
  server-store.ts   — buildFileNodes + loadKvRows (moved verbatim)
  help.md           — merged doc
js/apps/settings-sharing/   — deleted (git rm)
js/apps/server/             — deleted (git rm)
```

Splitting view.ts per section keeps each file near its current size and
makes the move mostly mechanical (each mover keeps its imports; only the
`Window`/mount plumbing is rewritten). All stores stay headless-clean —
they already are.

## Mechanics checklist

1. **Registry** (`js/app-registry.ts`): delete the `server` and
   `settings-sharing` imports + rows. The merged `settings-yorenet`
   manifest takes over Server's fields:
   - **`proxy:` block moves verbatim** (`identity: "net-fs"`, port 80 http,
     `dns: { zone: "yore.internal" }`, `module: () => import("../../net-web/proxy.ts")`).
     The proxy registry rebuilds its port table from the APPS scan keyed by
     appId, nothing persists the old `"server"` id, and
     `js/vnet/proxy/registry.test.ts` uses injected fake ids only — no test
     churn. Verify the guest `http://…yore.internal` path still resolves
     after the move (e2e `guest-tcp6` fixture uses its own role strings,
     not the app id).
   - Merge `keywords` from all three manifests (sharing, telnet, ssh,
     server, web, kv, log, …) so Run-dialog/search still finds everything.
2. **Manifest schemes**: every app id implicitly claims a scheme, so
   `server:` and `settings-sharing:` stop resolving. No `openUrl` handlers
   or in-repo links use them (grepped) — nothing to migrate.
3. **tsconfig.nodom.json**: remove the six deleted entries, add the new
   view/store files. No DOM driver needed — none of the three has one.
4. **Help**: merge the three `help.md`s into one (Status / Sharing /
   Web Site sections), delete the other two, run
   `bun run check:help-index` (CI gate).
5. **Persisted state**: Server's `SplitView` persistKey
   (`"server.sidebar.w"`) dies with the sidebar — nothing to migrate. No
   other localStorage/IDB is keyed by app id (sharing/serving flags live
   in `net-fs/identity` + `net-web/config` + `shell-server/config`,
   untouched).
6. **VFS placement**: Server today sits at `/Apps/System/Server`
   (`category: "system"`); that entry disappears. The merged app lists
   only at `/System/Settings/YoreNet`. Acceptable — Filer/Start menu
   iterate the registry, nothing hard-codes the old path. (If Eric wants a
   launcher under /Apps/System too, that's a follow-up alias, not part of
   this merge.)
7. **Cross-references**: `js/nostr/audit.ts` and `ensure.ts` only *mention*
   `settings-yorenet` in comments/docstrings — fine. `audit.test.ts` uses
   the id as an arbitrary string — fine. `settings-security` comments
   reference sharing's history — comments only. No `openApp("server")` /
   `openApp("settings-sharing")` call sites exist.
8. **Lifecycle wiring** in the merged index.ts:
   - `onShow` → refresh the active section (fabric/identity refresh +
     sharing refresh; Server's per-view effect already refreshes on
     section switch).
   - Sharing's focus-name-on-open behavior only makes sense when the
     Sharing section is showing; drop the auto-focus (or focus when the
     user switches to Sharing). Its Escape-to-hide hook moves onto the
     window keymap.
   - `onQuit` → dispose (Server's cleanup — the `agoTimer`, serving/KV/log
     unsubs — folds into the view's dispose as today).

## Verification

- **Baseline first**: `scripts/visual/shoot-windows.mjs --only server`
  / `--only settings-sharing` / `--only settings-yorenet` against the
  pre-merge rev (worktree + second dev-server port). This is a merge, not
  a pixel-parity port — the layout intentionally changes — but each
  *panel's* content should read the same; before/after screenshots go in
  the PR (R2 links) and via SendUserFile.
- Drive headless (`?user=X&saver=0&mocknet=1`): mocknet lets the fabric
  hero reach `online`; toggle each service and confirm the underlying
  flags flip (`getServingEnabledSync` etc.); add/remove a shared folder;
  edit a KV key; check the log renders.
- All four CI gates (`lint`, `format:check`, `typecheck` incl. no-DOM +
  purity gates, `bun test`).
- Blog post in the same PR per `.claude/rules/blog-posts.md`.

## Open questions for Eric

1. ~~Sidebar vs. tabs~~ — RESOLVED: tab layout, one tab per service, the
   enable checkbox at the top of each service's own tab (mockup approved
   2026-08-05).
2. **Computer Name placement** — mockup puts it on the Status tab (it
   fronts every service, not just file sharing); confirm.
3. **Server's /Apps/System presence** — okay to lose it, or want an alias?
4. **Window opts** — resizable ~720×560 as the base; confirm dropping the
   utility/noResize posture the two settings panels had.

## Sequencing (one PR, three commits)

1. `refactor(yorenet): reshape settings-yorenet into a SplitView sidebar app`
   — move today's content into `status-view.ts` behind the Status section.
2. `feat(yorenet): fold Sharing into Settings → YoreNet` — move
   sharing-view/store, delete `js/apps/settings-sharing/`, registry +
   nodom + help updates.
3. `feat(yorenet): fold Server into Settings → YoreNet` — move
   server panels/store + the manifest `proxy:` block, delete
   `js/apps/server/`, collapse the duplicate Web Site toggle, registry +
   nodom + help updates.

Each commit leaves the tree green (gates pass), so bisects stay clean.
