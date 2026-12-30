---
title: "Two Ways to Open a Dialog"
date: 2026-10-13T14:45:23Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_531f50fc-331e-4920-8587-0d71ba146895
pr: https://github.com/codebutler/yore/pull/1654
tags: [renderer-boundary, windows, dialogs, skia, refactor]
summary: >
  Modals and sheets had two presentation paths: a shared one the Skia renderer
  used and a DOM one that quietly did more. Collapsing them into one policy
  gave Skia Escape and focus restore, and gave the browser focus restore it
  never really had.
---

Press Escape on a modal window in Yore's browser desktop and it goes away.
Before this change, doing the same with `?renderer=skia` did nothing. Both
renderers open the same window from the same code, so how can one answer the
key and not the other?

The renderer boundary audit (finding B3) had the answer. There were two
presentation paths for modals and sheets:

- **The shared one**, `retainedPresentation` in
  `transient-window-presentation.ts`. It placed sheets, moved the parent out
  of the way, picked z values and dimmed. It had no Escape.
- **The DOM one**, `hostModal` and `attachSheet` in the DOM renderer's
  `dialog-host.ts`. It redid the placement, the parent move and the dim z.
  Then it added Escape-to-dismiss, `inert` modality and focus restore.

Skia and the native desktop got the first path, the browser got the second.
Every behavior the DOM path added on top was a behavior the other renderers
lacked. It wasn't a case of one renderer having a bug. The policy had been
written twice and one copy had more features.

## Finding the actual policy

The task as filed was "make the retained path the only policy". Reading both
paths side by side showed that the retained path wasn't the better copy. It
was the thinner one. `attachSheet` carried three rules the retained loop
lacked, each one learned the hard way:

1. Never move a maximized parent.
2. Once the user drags the parent, stop moving it, and don't snap it back
   when the sheet closes.
3. Work out where the parent goes from where it was *before* the sheet
   opened, not from where it is now.

The retained path snapped the parent back on every close, user drag or not.
Lifting it as-is would have turned DOM behavior that was right into behavior
that was wrong. So the shared policy got the DOM's rules, and the DOM file
lost them.

The z values held one more piece of duplication. Both paths wrote a z-index
onto the sheet, but `DesktopWindowSystem.#nextZ` already places a sheet two
slots above its parent and a modal in the dialog band. The presentation
layers were re-asserting a decision the window system had already made. Now
they don't. The only z the presentation computes is the backdrop's: the slot
between a parent and its sheet, or just below a modal.

## The seam

The new contract (`transient-presentation-contract.ts`) is small and closed.
A host's peer is told where the backdrop goes, and it animates:

```ts
interface WindowPresentationPeer {
  backdrop(rect: TransientBackdropRect): void;
  appear(motion: SheetMotion | null): void | Promise<void>;
  dismiss(hide, motion: SheetMotion | null): boolean | Promise<boolean>;
  dispose(): void;
}
```

`SheetMotion` is the interesting part. The DOM's sheet genie used to move the
parent itself, frame by frame, from inside the warp's `onFrame`. That is
geometry policy living inside an animation. Now the shared code owns the
motion. `step(progress)` puts the parent, the sheet and the backdrop where
the policy says they belong at that point, and `slide()` plays the plain
180 ms version. The genie only decides *when*: it calls `motion.step(raw)`
from the mesh clock. The retained peer calls the same `step` from
`windowEffects().sheet`. When neither plays a genie, both fall back to the
same `slide()`. Skia sheets used to snap. Now they slide too.

Escape went into the shared code as one `keyboard.push("modal-host", …)`,
pushed while the modal is still mounting. That timing matters: the dialog
service pushes its own Enter/Escape handler once the mount resolves, so the
shared fallback sits *under* it on the broker stack and the dialog stays the
first responder.

Focus restore turned out to be already written. The screensaver had
`captureFocus`/`restoreFocus` in `sdk/gui/internal/focus-restore.ts`: a token
naming the semantic focus owner, restored by asking that root's renderer to
focus it again. The transient captures one first, before admission moves the
input lead and before the DOM's `inert` can blur the owner. It restores after
the block is released.

![A Save As sheet hanging from a Text window's titlebar, with the parent
moved up 100px so the pair fits above the taskbar](assets/one-modal-path/save-sheet.png)

## What the comparison showed

Every check ran against a reference render of `origin/main` on a second dev
server, with the same steps on both revisions:

- a confirm sheet on Calculator,
- the file picker as a Save sheet on Text,
- screen alerts,
- a custom modal under an alert,
- the genie with html-in-canvas hosts on,
- the Skia renderer.

Geometry matched to the pixel: the same parent move (560 → 467), the same
sheet rect, the same dim rect and z. The screenshots differed in 0 pixels
once the taskbar clock was excluded. The genie's sampled parent trajectory
matched frame for frame, opening and closing.

Behavior differed where the change was meant to:

- **Skia, custom screen modal + Escape:** main left it mounted; the branch
  dismisses it.
- **Skia, alert closed:** main left the field unfocused; the branch focuses
  it again.
- **Browser, focus on Calculator's 7 key, alert, Enter:** main ends with
  focus on `BODY`; the branch puts it back on the 7.

The last one was a surprise. The DOM path *had* focus restore. It saved
`document.activeElement` and called `.focus()` on it. But inside a window's
shadow root, `document.activeElement` is the shadow **host**, not the button.
Focusing the host doesn't reach the button inside it. The DOM had been
"restoring focus" to a container for as long as windows lived in shadow
roots, and the audit's own description of the DOM path took its word for it.
Shadow retargeting strikes again (CLAUDE.md calls it "platform code's most
common bug" for exactly this reason).

![The Skia renderer showing a sheet on a window and a custom screen modal
above it, dim and all](assets/one-modal-path/skia-sheet-and-modal.png)

## The test that hung

The first run of the existing shared tests timed out in a test that had
nothing to do with motion. The recording test environment's viewport is 0×0.
`sheetLayout` clamped the parent into that empty working area and decided it
had to move. The dismiss path then awaited a slide whose frames the manual
scheduler never runs. The fix belongs in the policy, not the test: a working
area with no size says nothing about whether the pair fits, so the parent
doesn't move. The new tests install a real viewport when they want the
move.

## What's left

- The DOM sheet genie and the DOM `windowEffects().sheet` are still two
  pieces of code. The latter is effectively a no-op, because it never takes a
  snapshot. They should become one; that is its own change.
- On the DOM, a sheet now follows its parent through the shared per-frame
  check rather than its own rAF loop. A group carried by another member's drag
  is followed the same way, but I didn't watch it at speed.
- The native window-presentation test passes every modal and sheet assertion.
  It then fails on an older assertion (that Skia refuses the Sheet spreadsheet
  app), which fails identically on `main`.

## Lessons

- **When two copies of a policy disagree, the richer one is usually the
  spec.** The task as filed would have kept the thin copy and deleted the
  rules that were right.
- **Check what a layer re-decides.** The sheet z-index was written by the
  window system, then by the retained path, then by the DOM. Two of the three
  were noise.
- **Animation is "when", not "where".** Once the genie only reported progress
  and the policy turned progress into positions, the same motion worked on
  every renderer.
- **"It restores focus" needs a test.** The DOM path read as though it did.
  One probe, focus a button, open an alert, press Enter, see where focus
  lands, showed that it didn't.
