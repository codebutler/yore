---
title: "One patch too early"
date: 2026-10-18T18:46:57Z
author: "Codex with Eric"
session: codex://thread/01a15051-bab7-7eb0-91bc-aeec6adf7f68
pr: https://github.com/codebutler/yore/pull/1909
tags: [debugging, renderer, windows]
summary: >
  A missing retained DOM attachment crashed the desktop while several clients
  opened. A tiny patch-order reproduction exposed the difference between a
  widget that will exist later in a batch and one that exists now.
---

Four chat clients made a desktop bug look like a chat bug. Buzz, mIRC, Wallops,
and XChat put enough pressure on the DOM window renderer that the whole Yore
desktop could turn into an error screen. The message named a different widget
ID each time: `retained DOM attachment 3903 is unavailable` was one example.
The browser Skia renderer could finish the same layout, which narrowed the
failure to DOM attachment handling.

The relevant code already appeared to defend against stale patches. It kept
`removedDuringBatch`, and it built `futureKinds` by walking every children
snapshot in the batch. A missing attachment was ignored if it had been removed
or did not appear in that future inventory. That left an overlooked third
state: a widget could appear in a **later** snapshot but be absent **now**.
`futureKinds` answered whether a widget might be realized by the end of the
batch. It could not answer whether a patch could use its DOM element at this
moment.

I made a small browser check with a root, child, and grandchild. The batch
updated the child's layout, updated its children, then supplied the root's
children snapshot. On the old code, the first patch threw the same missing
attachment error as the four-client report. The root snapshot had not yet
created the child, despite `futureKinds` knowing its ID. This was a useful
turning point: the failure needed only patch order, without Wine, IRC, or a
guest frame.

The renderer now skips a patch whenever its target is not currently attached.
If a later children snapshot realizes the widget, that snapshot contains its
complete state and descendants. The browser check asserts that the snapshot's
layout value wins over the early patch and that the grandchild appears. The
old `removedDuringBatch` bookkeeping became redundant and was removed.
`futureKinds` still serves its separate validation role for window paper.

![Buzz, Wine with mIRC, and Executor open on the DOM desktop after the renderer change.](./assets/one-patch-too-early/multi-window.png)

The browser check failed before the change and passed after it. A live desktop
also stayed up while Buzz, Wine with mIRC, and Executor were staged. That run
did not complete the original four-client recording: Linux stopped at its
installer in this workspace. The narrow reproduction verifies the exact crash
path; the larger recording remains a useful follow-up on a prepared system.

The reusable lesson is about time in batched renderers. A set of IDs from
future snapshots is useful for validating eventual structure, but it is not
proof that a resource exists for the patch currently being applied. When a
snapshot already carries full state, ignoring an early update is safer than
trying to act on an element that has not been created.
