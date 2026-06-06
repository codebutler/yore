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
| P3 | **Geometry-IN** (restore a saved position at mount). `Window` `x?`/`y?` props (px) honored ahead of center/cascade. The reactive `<For>` (P4) renders each note's Window AFTER the async record load, so the loaded x/y/w/h flow in as props — geometry round-trips (restore via x/y/width/height, save via onGeometryChange). | **DONE** — multiwin-e2e asserts two windows restored to their own x/y. |
| P4 | **Multi-window-per-app** — one App() returning a For/array of Windows registers them ALL (the AppRoot doc's intended pattern, now proven). Stickies = `<For each={notes()}>{n => <Window instanceKey={n.id} x={n.x} y={n.y} …>}</For>` from one mount. | **DONE** — multiwin-e2e: one App() mount → two registered windows (keys mw-1/mw-2), no errors. |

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

## Build status

**Core slice SHIPPED** (js/apps/stickies/, registered) — live-verified 11/11
(scripts/visual/verify-stickies.mjs): multi-note `For`-of-Windows from one mount,
auto-create-on-empty, body + geometry persistence (save→record + restore-on-
reload), unloved silent delete, confirm-dialog → Trash delete, dir-watch
reconcile, tray icon with the New-sticky click. Architecture = reactive keyed list
over the dir listing (the dir-watch is the single source of truth).

**DEFERRED to a per-note reactive-store follow-up** (a keyed list over a snapshot
array can't push live per-note property changes into an already-rendered window —
they need per-note signals/stores the window child reads): live **colour** change,
**pin-to-desktop** toggle (dynamic sticky/noTaskButton re-band), inline **rename**
(reactive label). Plus the standing chrome/migration deferrals below. The tray
New/Quit MENU (v1 opened a menu; the slice's tray click just makes a new sticky).

## KNOWN BUG (found 2026-06-06, in the shipped core 1d5f5be7) — fix before "done"

1. **Stickies' window body renders TWICE.** One sticky → ONE WM frame but TWO
   `[data-sticky]` body Boxes inside it (measured: frames:1→bodies:2,
   frames:2→bodies:4, stable; the dup stacks underneath so functionally invisible).
   **Bisected (2026-06-06) — earlier "reactive-list-of-Windows" diagnosis was WRONG:**
   a `reactive-window-probe` (a `{() => items().map(id => <Window>)}` keyed list)
   stayed CLEAN (1 body each) across EVERY dimension matched to stickies — the full
   prop set (sticky/noTaskButton/x/y/onBeforeClose/onGeometryChange/min*), a
   TextArea body, key===instanceKey, an async set (setItems after awaits), a
   double-set with identical keys, AND stickies' EXACT window+body spec (BODY/AREA
   styles, data-* attr). And window-realizer instrumentation shows stickies builds
   the window ONCE (1 Window() SPEC + 1 wireWindow) — so it's NOT double-realized
   and NOT a reactive-list/reconcile bug. The dup is the single window's BODY
   content inserted twice, caused by something in stickies' **App()-body
   machinery** the probe lacks (addTrayIcon / vfs.subscribe dir-watch / the async
   reload / ensureDir+createNote). NEXT: bisect those App() side-effects (remove
   subscribe / tray / the createNote→watch path one at a time until bodies drops to
   1), or instrument the body-Box realize. Then re-verify + re-add colour.

   **Bisect progress (2026-06-06) — RULED OUT (each still bodies:2, frames:1):**
   the dir-watch `subscribe` (disabled + single explicit reload → still 2) and
   `addTrayIcon` (disabled → still 2). Combined with the probe results above
   (reactive-list, full window+body spec, props, TextArea, key===instanceKey,
   async/double set ALL clean) and the realizer instrumentation (ONE Window() SPEC
   + ONE wireWindow per sticky), the double body-insert is NOT app-structural and
   NOT reload-count. REMAINING suspect: the VFS init path (`reload`'s
   `await listFiles()` + per-note `await readById` loop, `createNote`/`placement`).
   NEXT IS WHITE-BOX: instrument the renderer's reactive-child insert + the Window
   body-children realize to see why ONE window spec emits TWO body Boxes when
   setNotes comes from that async-VFS reload (a plain-array set is clean).

2. **No v1 pixel-diff was run** (Eric, 2026-06-06). The stickies/egg/calendar ports
   were FUNCTIONALLY live-verified but NOT checked with the PORT-COMPLETENESS GATE's
   three mechanical visual checks — computed pixel-overlay vs v1 at matched dims +
   element-rect measurement + spurious-artifact scan (scripts/visual/ref-v1.sh +
   png-diff.mjs + /parity/). Bug #1 is exactly what an artifact scan catches. Wire
   each app port through the v1 pixel-diff before calling it done.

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
