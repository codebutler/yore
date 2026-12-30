---
title: "The Last Save Before Shutdown"
date: 2026-10-14T13:06:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3eab2a32-a9f6-4769-8153-2268548eaa3d
pr: https://github.com/codebutler/yore/pull/1693
tags: [native, apps, lifecycle, page]
summary: >
  Close the native desktop within 400 ms of typing in Page, and the typing
  was gone. The app runtime's own shutdown waits for every app to finish
  quitting, but something forceful got there first: the provider that
  registers installed apps killed them all as its session ended.
---

Every native Page journey ended with the same red trace at teardown:

```
[registry] onQuit rejected: page … error: Skia rich-text editor is retired
```

It had been listed as a known bug for a week. It had also been easy to
dismiss, because the journeys passed: by teardown their edits had long been
saved. It mattered for a person who types a sentence and closes the
desktop. Page saves 400 ms after the last keystroke. Its `onQuit` flushes
anything still pending, and the error said that flush found its editor
already gone.

## Who closed the editor?

The app runtime's `dispose()` is careful. It awaits every running app's
`onQuit` and only then releases windows. The comment over it says so: *only
after all accepted asynchronous saves settle do we invalidate scopes and
release windows*.

That careful path never got a chance. Shutdown unwinds the boot session
before the runtime, and the boot session owns the app providers. The
installed-apps provider, which registers `/Apps`, ended its session like
this:

```ts
for (const [path, old] of installed) remove(path, old.ids); // → killApp(id)
```

`killApp` is the forceful path, Monitor's Kill button. It starts `onQuit`,
does not await it, and disposes the windows on the same tick. Page's flush
began, awaited the editor, and found it retired.

## The fix

The runtime gained `retireApp(id)`. Like `killApp` it asks nothing and
can't be cancelled, but it awaits `onQuit` before releasing anything. When
the provider's session ends with the desktop, it retires every app first and
then unregisters them. A file removed while the desktop keeps running still
kills its app at once; nothing is waiting to be saved there.

`page-shutdown-save-gpu.test.ts` is the user's story as a test. It types
" and after", closes the native desktop inside the debounce, boots a second
desktop on the same profile, and reads `<p>Before and after.</p>` from the
file. With the old provider it fails on the "retired" errors.

## What to take from it

- **A careful shutdown path doesn't help if a careless one runs first.**
  Read the order things unwind in, not only the function that looks
  responsible.
- **A known bug that only shows in teardown logs is still a lost edit.**
  Write the test as the user's story: type, close, reopen, read.
