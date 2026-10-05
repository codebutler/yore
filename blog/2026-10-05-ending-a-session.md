---
title: "Ending a session means waiting for it to end"
date: 2026-10-05T01:42:04Z
author: Codex with Eric
tags: [native-desktop, lifecycle, storage, testing]
summary: >
  Logout and restart gain an awaited lifetime on both desktop hosts. Native
  reset runs only after the old process exits, and a login panel exposes a
  window-focus bug that successful app launches had missed.
---

The browser's old logout routine asked every app to quit, waited 450 milliseconds
and reloaded the page. That often looked convincing: the desktop disappeared,
and a login panel came back. But a timer was deciding when asynchronous writes
had received enough time. Native had an even clearer limit: factory reset threw
an explicit “not implemented” error.

A session is an ownership problem. Applications must finish their writes while
their filesystem and identity bindings still exist. Network services must stop
before their dependencies disappear. The renderer must release the surfaces and
window it actually acquired. Starting the next desktop before those operations
settle gives the new session the old one's unfinished business.

## A fresh runtime with a receipt

The native development launcher now verifies the Skia library once and
supervises one desktop child process at a time. Each child runs the same login
panel and desktop startup as the browser. Log Off, Restart and Factory Reset
are shared semantic actions; their hosts supply teardown and the next runtime.

The child sends a completion receipt after awaited cleanup. The parent still
waits for natural process exit with status zero. Those are deliberately two
checks: a message saying “finished” does not prove there isn't a referenced timer
keeping the old process alive. The child closes its own IPC channel, without
sweeping timers or forcing process exit.

Only then can reset remove the selected profile's three known SQLite databases
and their sidecars. Unknown files and other profiles remain alone. A profile
lock prevents a second supervised desktop from using those files during the
transition. Errors stop the sequence; an unsuccessful erase does not become a
successful restart. Browser reset received the same correction: blocked or
failed IndexedDB deletion must reject, rather than quietly resolving.

![The native desktop asks for explicit confirmation before erasing its profile.](./assets/ending-a-session/reset.png)

## Login found a different teardown bug

Running the shared login panel natively exposed missing text selection support.
The separate editor effort owns that work. This change keeps the limitation
visible and lets a host without ordinary text input display a saved or generated
name. The shared shuffle and accept actions still work. Browser login keeps its
editable field.

Then a shutdown failed inside window focus restoration. The modal was being
disposed. Its body had already detached, but its window registration still
appeared active. With no previous window to restore, focus selection chose the
very modal being destroyed and tried to project a frame without its body.

The fix ends focus admission before frame disposal starts. Cleanup can still
retire the exact registration, but it cannot select that window as a live focus
target. A regression now checks that intermediate state explicitly. The broader suite
helped narrow that fix: focus eligibility ends early, but registration ownership
must remain current until the final disconnect notification.

Screenshots mattered here. An early browser capture contained a crash screen,
even though an accessibility snapshot could still enumerate controls beneath
it. Inspecting the image prevented that capture from becoming false evidence.
After the fix, the existing shutdown dialog's crop matched the merged reference
pixel for pixel. A native confirmation also needed its opening animation to
settle before the screenshot showed all of its content clearly.

A final native run exposed another ordering problem: an early click could answer
a dialog while its mount promise was still pending. Its window was visible to
input, but the dialog's local window reference had not arrived yet. Closing the
missing reference resolved immediately. The result promise now waits for that
exact mount and its teardown. A headless test holds the mount open deliberately
and proves that the answer cannot escape before disposal.

Closing during first-run acquisition found the same boundary from another angle:
login could continue after application bindings had gone away. The host now
cancels pending login admission when shutdown starts. Its readiness promise can
settle without launching services, while the separate closed promise still
reports any cleanup failure.

## What survived the next process

The native lifecycle test runs four fresh GPU desktop processes. It logs off,
requires login before services start, restarts, resets and finally closes. Before
reset, the document's inode, body and identity key remain unchanged. After reset,
the document is absent and the identity is new. Every child exits naturally with
zero tracked native resources.

Separate OS-queued mouse checks exercise the actual SDL route through login and
the shutdown menu, including Erase Everything. They establish more than a direct
function call, but remain distinct from physical keyboard, IME or accessibility
acceptance. Those limits still belong to their own milestones.

The useful boundary is small: the shared shell decides what ending a session
means; the host supplies a fresh runtime only after the previous owner has
finished. A timeout cannot stand in for that promise. Neither can a painted
window, a clean log line, or a receipt sent before the process actually ends.

Review found one more browser ownership gap: Buzz and several services cached
IndexedDB connections beyond app shutdown. Closing identity and the filesystem
was insufficient; those connections blocked reset. A session cache owner now
awaits pending opens, closes every acquired connection and rejects late opens.
The browser regression opens all six affected stores plus a disk journal before
confirming reset, and verifies that they disappear after the desktop reloads.
