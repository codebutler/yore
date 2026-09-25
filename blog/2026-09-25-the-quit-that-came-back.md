---
title: "The quit that came back for the relaunch"
date: 2026-09-25T03:50:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
tags: [registry, lifecycle, race, tray, testing]
summary: >
  Quitting an app and opening it again right away left you with nothing: no
  window, no tray icon. The quit's teardown ran half a second late and found
  the new launch instead of the old one. The fix makes teardown target a
  specific process record, and makes a launch wait for a quit that is still
  running.
---

While fixing #1131 (Tasks' tray icon didn't come back after a quit), a
second bug turned up. The obvious test for #1131 is `await quitApp("tasks")`
followed by `openApp("tasks")`, and that passed. Drop the `await` and the
relaunch is gone: no window and no tray icon, and the registry says Tasks isn't
running.

## Where the half second goes

`quitApp` walks the app's windows through the real close flow (so "Delete
this draft?" prompts can still cancel it). Then it waits for the close
animation before sweeping:

```ts
setTimeout(() => teardownApp(id), SHOW_HIDE_MS);
```

`teardownApp(id)` looks the process record up by **id** when the timer
fires, 500 ms later. That leaves three separate holes:

1. **The dying record is still in the map during the fade.** `openApp` calls
   `loadApp`, which finds the record and returns its instance (the one being
   quit) and calls `show()` on it. Tasks' tray-ensure is a no-op on that
   instance because it already has an icon. When the timer fires, `onQuit`
   and the sweep take the window and the icon with them.
2. **The lookup by id can hit the wrong generation.** If something else ended
   the old record during the fade (`killApp`, or `maybeQuit` for an app with
   no tray), the relaunch creates a new record. The timer then tears down
   *that* one.
3. **A late window-closed signal can do the same.** The bus hook schedules
   `maybeQuit(id)` a tick after a close. If the old generation's window
   reports closed after the new generation's instance exists but before its
   window has mounted, the new record has no window or tray yet. It looks
   dead, so it gets dropped.

All three reproduce headless. `app-registry.ts` imports cleanly under
`bun test`. A fake app with a `create()` factory and a tray registration in
`show()` fails all three tests on the base revision: `created` stays 1, `quits` becomes
`[1, 2]`.

## The fix

Two changes. Neither needs to know anything about Tasks.

- **Tear down a record, not an id.** `teardownRecord(rec)` and
  `maybeQuitRecord(rec)` do nothing unless `rec` is still the current
  record for its app. `quitApp` keeps the record it started with. The
  window-closed hook ignores a window the current record doesn't own. Once
  a generation is gone, nothing that belonged to it can find the next one.
- **A launch waits for a quit in progress.** The record's old `_quitting`
  boolean is now `quitting: Promise<void> | null`. It settles when the quit
  ends: cancelled, or torn down. `loadApp` waits for it. An `openApp` sent
  while a quit's prompt is on screen now waits for the user's answer. Cancel
  shows the app that is still running. Delete gets a fresh instance. As a
  side effect, `await quitApp(id)` now means the app is completely gone.

## A test that passed for the wrong reason

The first version of the test tracked tray ownership with registry tokens,
and it would have passed with a subtle ordering bug. The real tray model
(`js/tray.ts`) is keyed by **tray id**. Tasks' `onQuit` removes the `"tasks"`
icon by name, so if the old instance's `onQuit` ever ran after the new
instance's `show()`, it would delete the new icon while every token-based
check stayed green. The fake now keys its tray by id the same way, and the
test asserts the order of the lifecycle calls:
`create:1, show:1, quit:1, create:2, show:2`.

## Checking it in a browser

In agent-browser, `quitApp('tasks'); openApp('tasks')` with no await gave
`{windows: 0, tray: false}` on the base revision and `{windows: 1, tray:
true}` on the branch. For the prompt path, Text was given a dirty draft and
`openApp('text')` was called while "Delete this draft?" was up. It stayed
pending. Cancel kept the draft and opened Text as usual. Delete finished the
quit and brought up a fresh Text.

## Lessons

- A deferred callback that looks something up by name at fire time will
  find whatever has that name *then*. Capture the object when you schedule
  the callback.
- If a resource is keyed by name, a test that tracks it by token can pass
  while the real bug is still there. Make the fake behave like the real
  resource.
