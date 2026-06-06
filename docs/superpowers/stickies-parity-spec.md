# Stickies — SPEC-FROM-V1 parity contract

Two-column partition from a line-by-line read of `legacy/apps/stickies/index.js`
(966 LOC) + `manifest.js` + `style.css`. Every v1 behavior is either
WILL-IMPLEMENT (required for the v2 port to be called done) or DEFERRED (named
rationale + where it unblocks). The adversarial review grades against this.

Stickies is the first **non-game** port (Eric, 2026-06-06: prioritize non-games).
It is a multi-iteration hand-build (deeply entangled: window lifecycle + VFS sync +
geometry persistence) — NOT a workflow (per workflow-vs-handbuild classification).

## Infra prerequisites (land WITH the app slices that consume them)

| # | Prereq | Status |
| --- | --- | --- |
| P1 | `pc-os/vfs` re-export `readById` + `patchById` (legacy/vfs implements them; surface omitted them) | **DONE** (this commit) — body load + every incremental save (body/color/geom/pinned/lastFocused) goes through patchById. |
| P2 | WM window **geometry-change callback** — v1 used a `MutationObserver` on its own window `style` to catch drag/resize end; impossible in a no-DOM compartment. `Window` `onGeometryChange?: (geo: {x,y,w,h}) => void`: the drag bridge's `onDropped` (pointerup) + the resize-commit route through WM `notifyGeometryChange` (position from style, size from the laid-out rect). | **DONE** — verified by the window-drag-probe + window-e2e (a real drag fires it with the moved {x,y,w,h}); escape-e2e ALL BLOCKED. |
| P3 | **Geometry-IN** (restore a saved position/size at mount) — SURFACED while wiring P2: v2's `App()` is SYNC but the VFS record (with x/y/w/h) is ASYNC, so a `<Window>` can't take its saved geometry at build time. Needs either a launch payload carrying geometry, or an app-facing reactive way to set the window's own geometry post-mount. | **WILL-IMPLEMENT** with the geometry slice (design first). |
| P4 | **Multi-window-per-app** — stickies shows N note windows at once, but one `launchApp` = one `App()` = one mount/owner. The v2 pattern for many windows from one compartment mount (a reactive `<For>` of `<Window>` specs in one host? separate mounts?) is UNRESOLVED and needs investigation + live-verify. | **WILL-IMPLEMENT** — the core stickies architecture decision; investigate before the app build. |

## WILL-IMPLEMENT (v2 port scope)

| v1 behavior | v1 ref | v2 plan |
| --- | --- | --- |
| Multi-instance windows keyed by VFS **inode** (`mountWindow instanceKey: id`) | index.js:398-452 | Window `instanceKey={inode}`; one window per note record. |
| Sticky **z-band + no taskbar button** by default (pinned) | :404-405 | `sticky` + `noTaskButton` WindowChromeProps (CONFIRMED present). |
| Body **textarea**, debounced save (400ms) + blur flush + no-op-if-unchanged skip | :682-683,868-892 | TextInput multiline; signal + `pc-os/time.timeout` debounce → `patchById({body})`; skip when `=== lastSaved`. |
| **Geometry** (x/y/w/h) persisted on drag/resize | :694-698,931-963 | via P2 WM geometry callback → debounced `patchById({x,y,w,h})`. |
| **Color** palette (6: yellow default/pink/green/blue/purple/gray), right-click radio menu | :88-95,747-760,826-848 | `pc-os/menu` radio items → `patchById({color})`; per-paper tokens via emotion `style` on the window (NOT v1's `data-color` + global sheet). |
| **Pin to Desktop** toggle (sticky band ⇄ normal app window + taskbar) | :764-790,838-843 | menu check item → `patchById({pinned})` + re-apply sticky/noTaskButton flags + re-raise. |
| **Rename** (text dialog → `renameById`; followById onPath refreshes title) | :795-824 | `pc-os/dialog` promptDialog → `vfs.renameById`; `followById` onPath updates label. |
| **Delete**: × = confirm "Move to Trash" → `moveToTrash`; **"unloved"** (empty body AND default `Sticky N` name) hard-deletes silently via `remove` | :478-514 | Window onClose → confirmDialog (skip for unloved) → `vfs.moveToTrash`/`remove`. |
| **Directory-watch sync**: `vfsSubscribe(DIR)` (50ms debounce) reconciles open windows vs dir listing — opens new, closes departed | :260-269,590-624 | `pc-os/vfs.subscribe` → debounced reconcile; mount-by-inode cache dedups. |
| Per-sticky **followById** (rename / external body+color+pin edits / onGone) | :723-744 | `pc-os/vfs.followById` (re-exported) onPath/onChange/onGone. |
| **Cascade placement** (no-overlap) + **snap-to-grid** (CELL=10) | :81-83,173-186 | pure placement helper; snap to the 10px desktop cell grid. |
| **Tray** icon with live visible-count label, New Sticky + Quit menu | :271-312 | `pc-os/tray` (per-app, namespaced) — 4th consumer; onClick/contextMenu menu. |
| **lastFocused** persistence → z-order restore on boot (sort ascending) | :612-617,903-912 | `patchById({lastFocused})` on activate (debounced); mount in lastFocused order. |
| **createSticky** (fresh name `Sticky N`, gap-reclaim; write record then open) | :157-169,203-229 | `nextStickyName` + `vfs.write` note record → open via launch. |
| `show()` auto-creates a blank sticky only when the dir is **empty** | :323-350 | same: list dir; create-one-if-none; else open existing. |
| Self-**quit** on `stickies:startup` URL with no stickies | :358-368 | `pc-os/lifecycle.quit()` when startup + empty. |

## DEFERRED (named rationale + unblock)

| v1 behavior | Why deferred | Unblock |
| --- | --- | --- |
| **Active-state titlebar offset** — the 14px chrome strip shows only while active; window grows upward on activate, bottom edge pinned (`applyActiveOffset`, TITLEBAR_H) | A bespoke v1 chrome animation (× + drag region appear only on focus). v2 Window draws its own chrome per flags; "titlebar-only-when-active" is not a v2 chrome mode. Needs a deliberate chrome-design decision, not a silent reimpl. | Backlog: a `Window` `chrome: "hover"`/active-only variant. Until then the sticky shows its normal compact chrome always (parity gap, logged). |
| **Migration** from `/Home/Documents/Notes` → `/Home/Library/Stickies` (+ creator rewrite) | v2 is a fresh project with no legacy `/Notes` records to migrate (the old Notes app never shipped in v2). Dead-on-arrival code. | N/A — no v1 data exists in v2. Re-add only if a v2 Notes app ever predates Stickies. |
| Read-only banner for **non-writable** paths (`.sticky-banner`, network shares) | Stickies live under `/Home/Library` (always writable); the banner only appears for stickies opened from a read-only mount (Network share), an edge not reachable until network FS lands. | With `pc-os/network` / shared-folder mounts (#33 net). |
| `busEmit(TOPIC_WINDOWS_CHANGED)` on pin-toggle to nudge the taskbar | v2 taskbar re-derives reactively from the WM registry (no manual bus nudge). | N/A — v2 reactivity replaces it. |

## Notes for the build

- **Geometry persistence is the crux** (P2). v1's MutationObserver-on-style is a
  host-DOM hack; v2 must surface drag/resize commits through a clean WM/Window
  seam. Build P2 + the geometry-save slice together, live-verify a drag persists
  across reload.
- Per-paper colors: v1 used `data-color` + a globally-adopted sheet with
  `--sticky-paper`/`--sticky-ink` custom props on the host. v2 is emotion-only —
  apply the paper/ink as `style` on the window body keyed off the color signal
  (no global sheet, no `data-color` attribute as a style hook).
- Done = the VERIFY phase's three mechanical checks + a Port-Parity Audit with
  `divergent + missing + faked = 0` (the two DEFERRED chrome/migration rows are
  the only allowed gaps, both logged above).
