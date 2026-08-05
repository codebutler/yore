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

The window changes from a fixed 520×420 utility panel to a **resizable
`SplitView` + `Sidebar` app** (Server's current shape — per the standing
"apps with a sidebar must be resizable SplitView" rule), roughly 760×520,
singleton, min ~520×360.

Sidebar sections:

| Section | Content | Source |
|---|---|---|
| **Status** | Fabric hero (LED, state, Connect/Disconnect, peers/rooms/tx/rx tiles) + "This desktop's identity" panel (npub + copy, Chirp pointer) | settings-yorenet verbatim |
| **Sharing** | Computer name card (input + shuffle + save) · File Sharing service row + nested shared-folders list · Remote Shell service row | settings-sharing minus the Web Site row |
| **Web Site** | Server's Status panel (serving LED + toggle, hostname/pubkey/docroot, request stats, "Visit live site") | server + Sharing's Web Site toggle collapse into one switch |
| **Live KV** | kv table (edit/delete/history/clear) | server |
| **Files** | read-only Tree of `/Home/Library/Web/Public` | server |
| **Request Log** | live webReq table | server |

(Alternative considered: nest KV/Files/Log as a `TabbedPane` inside one
"Web Site" section, keeping the sidebar to four rows. Either is fine;
flat sidebar is less code churn since Server's per-view
subscribe/refresh wiring maps 1:1 onto the sidebar signal it already
uses. Decide at build time by eyeballing both.)

The Sharing header band ("Sharing" title + any-service LED) becomes the
section content's own header or is dropped — the window title already says
YoreNet, and the per-service LEDs carry the state.

## File plan

```
js/apps/settings-yorenet/
  manifest.ts       — merged label/keywords/help + Server's `proxy:` block
  index.ts          — toolkitApp: singleton, resizable, ~760×520
  view.ts           — Window frame: SplitView(sidebar, bindWidget(views)) + StatusBar
  status-view.ts    — fabric hero + identity (today's view.ts content)
  sharing-view.ts   — name card + File Sharing/Remote Shell rows + folders
  server-view.ts    — Web Site status / KV / Files / Log panels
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
5. **Persisted state**:
   - `SplitView` persistKey: keep `"server.sidebar.w"` or rename to
     `"yorenet.sidebar.w"` — renaming just resets a divider width once;
     do rename for the `yore.*` naming rule.
   - No other localStorage/IDB is keyed by app id (sharing/serving flags
     live in `net-fs/identity` + `net-web/config` + `shell-server/config`,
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

1. **Sidebar granularity** — flat six-row sidebar vs. four rows with
   KV/Files/Log as tabs inside "Web Site"? (Plan default: flat, least
   churn.)
2. **Server's /Apps/System presence** — okay to lose it, or want an alias?
3. **Window opts** — Server's resizable 720×480 as the base feels right;
   confirm dropping the utility/noResize posture the two settings panels
   had.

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
