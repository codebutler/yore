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
| **No-jump active offset** — on activate, v1 grows the window UP 14px (bottom edge pinned) so the body doesn't shift when the 14px titlebar appears (`applyActiveOffset`, TITLEBAR_H) | The titlebar show/hide itself is DONE (see RESOLVED below); only the geometry compensation that keeps the body screen-fixed during the focus transition remains. Both REST states (active + inactive) are pixel-correct without it — this is a transition-only nicety, and the no-jump version needs the WM geometry-save normalization (persist the resting pose, not the grown pose). | Backlog: sticky active-offset in the Window realizer's `setActive` + geometry-save normalization. Until then a 14px body shift occurs at the focus transition (rest states unaffected). |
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

Live **colour** SHIPPED via a stable per-note signal (see RESOLVED below).
**DEFERRED** (need dynamic window flags/label the keyed-snapshot list can't push):
**pin-to-desktop** toggle (dynamic sticky/noTaskButton re-band), inline **rename**
(reactive label), the tray New/Quit MENU (the slice's tray click just makes a new
sticky), plus the standing chrome/migration deferrals below.

## RESOLVED — the "double-render" was a FALSE ALARM (selector collision)

The reported "two body Boxes per sticky" was a **measurement artifact, not a
bug**. The `Window` `sticky` prop stamps `data-sticky=""` on the FRAME
(`window-chrome.tsx:261`), and the app's body Box used `data-sticky={note.id}` —
so `querySelectorAll("[data-sticky]")` matched **frame + body = 2**. The app
always rendered exactly ONE body per window. Proof: an A/B with byte-identical
code under two app ids, queried via a non-colliding marker, gave 1 body each; the
exhaustive bisection above (reactive-list / props / TextArea / key / set-timing /
subscribe / tray / reload-count, all "still 2") was chasing the collision, not a
render bug. **Lesson:** never reuse a reserved chrome `data-*` attribute
(`data-sticky`, `data-wm-*`, `data-chrome`, `data-titlebar`) as an app's own
selector hook. FIX (this commit): the body marker is now **`data-note-body`**.

Stickies is now verified **18/18** (scripts/visual/verify-stickies.mjs) including
"exactly one body Box per window" + the live **colour** feature (right-click
palette → per-note stable signal drives the reactive paper-bg + `patchById`;
persists + restores on reload). Colour is no longer deferred. STILL deferred:
pin-to-desktop toggle + inline rename (dynamic window flags/label) + the
chrome/migration deferrals + the tray New/Quit menu.

## v1 visual-ref check — DONE for stickies (Eric, 2026-06-06)

Captured the v1 stickies render (`scripts/visual/ref-v1.sh origin/main stickies`)
and compared. The v1 visual ref immediately surfaced two real parity gaps the
functional verify was blind to: (1) v1 stickies has **ruled "notebook paper"** (a
per-line repeating-linear-gradient) — v2 had a flat fill; (2) v1 uses a
**handwriting font** (Comic Neue) — v2 had VT323. FIXED in v2 (the AREA style):
ruled lines via `repeating-linear-gradient` tinted with the inherited `--c-fg`
token (so it flips with the theme like v1's `--sticky-line-color`), line-height
1.5em + padding 8px 12px, font `'Comic Neue', cursive` (system-cursive fallback;
Comic Neue isn't vendored in v2 — exact-font is a minor deferral). stickies +
calendar added to `parity.mjs`'s app set for the deployed `/parity` overlay.
REMAINING v1 gap (deferred chrome): the borderless **active-only titlebar** (v1
shows just the paper until the note is active; v2 shows the compact chrome always)
— the active-offset titlebar deferral above.

Still owed: the same v1 visual-ref pass for **egg** and **calendar**.

## RESOLVED — active-only paper-toned chrome (Eric flagged the PR-preview still showing standard chrome)

The shipped core still mounted the STANDARD 20px titlebar (min/max/collapse) with
a theme-accent frame, so on the PR preview a sticky read as an ordinary window.
FIXED — `sticky` is now a full Window chrome variant matching v1:
- **Compact 14px close-only titlebar** (no minimize/maximize/collapse) — `resolveWindowChrome`
  treats sticky like the utility window for height + button sizing and drops the
  three extra controls (`js/ui/widgets/window-chrome.tsx`).
- **Titlebar shown ONLY while focused** — `&[data-sticky]:not([data-active]) [data-titlebar] { display:none }`;
  an inactive note is pure paper (v1 `:not(.active) cb-titlebar { display:none }`). This
  works because the WM's `activate()` DOES stamp `data-active` on a clicked sticky
  via `setActiveAttr` (the "stickies are never the active window" rule only filters
  `activeWindow()`/focus-return, not the visual attr).
- **Resize grip hidden + full opacity when inactive** (skips the generic 0.92 dim) — v1 parity.
- **Per-paper accent frame** — new `Window` `accent?: string | (() => string)` prop sets
  `--c-accent` on the frame (reactive, mirrors the `dirty` effect), so the border,
  shadow, and active pinstripe (punched to 0.5 like v1) tint into the note's colour
  family and **retint live on a colour change**. Stickies feeds it from the note's
  colour signal via `accentFor()` (v1 style.css per-colour triplets, light + dark).

Verified `scripts/visual/verify-sticky-chrome.mjs` 10/10 (titlebar h=14, close-only,
border rgb 200 168 0 yellow → 215 96 144 pink on recolour, hidden+opacity-1 inactive)
+ the full functional suite 18/18 + escape-e2e ALL BLOCKED. Only the no-jump geometry
offset remains (DEFERRED above — transition-only; both rest states are pixel-correct).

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
