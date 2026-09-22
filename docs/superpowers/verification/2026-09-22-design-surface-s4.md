# S4 verification — parity pass and default flip

Reference: `origin/wrench-i14-s1-slide-extract` (`95b7b4c96`) in one worktree
on port 8015; this tree on 8014. Every comparison ran in two agent-browser
sessions whose `innerWidth`/`innerHeight` (and `devicePixelRatio`) were read
and matched before shooting. Chromium 153 headless. Window 720x540 at
(100,60) (top 20 in the 577-tall HiDPI viewport); other windows hidden;
window opacity asserted 1; every PNG read. Real mouse and keys via CDP on the
same agent-browser session (`Input.*`), as in S3b; no Playwright.

Default is now the `DesignSurface` author view. "ON" below means the default;
"opt-out" means `localStorage["yore.slide.designSurface"]="0"`.

## Known differences, ON vs S1 (exit bar: zero unexplained)

| Area | Difference | Class |
| --- | --- | --- |
| Selected state | Eight 8x8 handles instead of one south-east corner handle; composed dashed border is 2 px outside the object instead of a CSS outline at offset 2 | intended (design note §5 matrix) |
| Background layer | Background objects are click-selectable and movable; on S1 the inactive card paint canvas is the target of every click there | intended fix (S3a ruling) |
| Inactive-layer object under the pointer | S3a clicks through a non-selectable object to a selectable one beneath; S1 clears selection | intended (S3a addendum) |
| Double-click | Real double-click enters text edit / opens the Button and Shape dialogs; S1 never receives `dblclick` (pointer-down re-render replaces the node) | intended fix (S3b) |
| Format bar B / I / U | Round-trip into runs after a mouse selection; on S1 they silently do nothing (shadow-root `getSelection()`) | intended fix (S3b, shared code) |
| Arrow keys | Nudge / Shift-resize / Ctrl 1 px; S1 has no arrow handling | intended (S3b) |
| Delete | Removes every selected object (multi-select); S1 removes the single selection | intended (S3b) |
| Click-create text | Click without drag yields the app default size 100x30; S1 yields 10x10 | intended (§4.4) |
| Resize past the card edge | Clamped to the card (`ce` 530..640 -> width 110); S1 lets it run past (width 170, hidden by overflow) | intended (§4.4) |
| Text edit open during a card switch / layer toggle / Play | New path commits the edit synchronously (S4 decision 2); S1's behaviour in this scenario was not measured | intended / not compared |
| Rest render, both layers, dark + light, dpr 1 + 2 | none | 0 px |
| Play from card editing, Play from background editing, Present | none | 0 px |
| Paint, all seven tools, both layers | identical paint data URLs after every tool and identical pixels | 0 |
| PDF export | page rasters byte-identical (pdftoppm, 2 pages); PDF bytes differ only in `/CreationDate` and `/ID` | 0 |
| Model probes: drag-create text/button/shape, move clamp (both corners), min size 10x10, undo granularity | identical numbers | 0 |
| Document lifecycle | dirty on first mutation only (not on select/deselect), undo, Revert to (versions), rename-follow, drafts (create / untouched-close deletes) | identical |
| Collaboration (what is drivable in one page) | host start, invite link, `pushLocal` on edit, undo/Revert disabled while sharing, remote change mid-drag cancels the gesture, peer window mounts from the invite, stop | identical |
| Mobile (`?mobile=1`, 430x900) | rest identical; selected differs only by the handle chrome | intended |
| Compositor (`CanvasDrawElement`) | artboard empty on both paths; selection and drag work on both | no worse than S1 (pre-existing; PR #1025 is a separate draft fix) |

No unexplained row.

## Card switch budget (ruling: <= 8 ms / <= 2 ms)

| Case | 50 objects median / p90 | 3 objects median / p90 |
| --- | ---: | ---: |
| S1 reference | 1.17 / 1.26 ms | 0.65 / 0.75 ms |
| Default (this tree) | **6.07 / 6.77 ms** | **1.58 / 1.93 ms** |

Guard: `design-surface.test.ts` "a 50-item switch is one renderer batch even
with a Slider in the window" - passes here, reports 151 batches with the
pre-#1020 admission logic restored.

## Collaboration - exercised vs not

Exercised (identical on both paths): `startHost` mints a `slide:join?s=...`
link, `isSharing` true, the ShareStatus chip shows; a real drag while sharing
saves and pushes; Ctrl+Z and Revert are disabled while sharing; a remote
removal of the dragged object mid-drag (via `applyCollab`) cancels the gesture
silently and moves nothing else; `dispatchUrl(link)` mounts the transient
peer window ("Connecting...", one empty card, no file); `stopSharing` clears
the host state.

Not exercised: an actual peer receiving the host's moves, resizes and text
edits over the fabric, and host verification. Trystero needs real relays and
`createYoreLink` holds one session per page, so a host and a peer cannot
coexist in one page; this needs two browsers on the PR preview. No read-only
gate exists on either path (design note §1.2 (6)); the peer can switch tools
and create objects on S1 exactly as on the new view. Follow-up issue filed
rather than adding a gate in a parity step.

## HiDPI

`--force-device-scale-factor=2` sessions (`devicePixelRatio` 2, 2560x1154
captures). `agent-browser set viewport` re-emulates the device and resets the
dpr to 1, so both sessions kept the launch viewport (1280x577) instead. Rest,
background and Play: 0 px. Selected: differs only by the handle chrome, crisp
at 2x. South-east handle and move hits give the same model on both.

## Opt-out path

With `"0"` stored the old `Slide` author path renders (no design surface in
the tree) and author, background, Play (both start states), Present and
after-Present are 0 px against S1 in the same theme.

## One unreproduced observation

After the collaboration and perf probes, opening `/Home/S4 parity.slide` on
the opt-out path showed one empty card; the FILE held a 209-byte default
stack (the serializer's empty document), so this was a write, not a render
gap. Replaying the whole probe sequence on both revisions with the file
checked after every script (rest x2, paint, model, lifecycle, PDF, collab,
perf fixture x2), then collab three times back to back, the perf fixture and
a reload with the flag set, never changed the file (2 cards / 2271 bytes
after every step). The session it happened in was later found with its
Chromium renderer pinned at 100% CPU. Status: observed once, not reproduced,
not attributed to either path; recorded here so the next sighting starts
from these ruled-out steps.

## Gates

lint, format:check, typecheck: exit 0. `bun test`: 3,553 pass, 1 fail - the
migration-idempotence timeout (21 s, ruled load-sensitive). Re-run alone at
idle: 49 pass, 0 fail. Browser sessions, both servers and the reference
worktree were removed. No R2 credentials; verification PNGs stayed in
temporary storage and none is committed.
