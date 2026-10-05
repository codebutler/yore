# Native session lifetimes

Follow-up [#1392](https://github.com/codebutler/pc/issues/1392) to
[the native desktop epic](https://github.com/codebutler/pc/issues/1264).
The development launcher now supervises fresh desktop processes. Every child
uses the same runtime, login panel, shutdown dialog and desktop boot as the
browser. Native teardown still awaits application/service cleanup and retires
its exact storage, input and GPU owners before natural process exit.

## Try it

From a checkout with the dependencies in [the native manual](native-desktop-manual.md):

```sh
bun install --frozen-lockfile
bun run native:desktop --profile "$HOME/Library/Application Support/Yore Native Test/session-trial"
```

First boot shows **Log On to Yore** before desktop services start. Accept the
suggested name, type a replacement, or choose another using the shuffle button.
Native and browser hosts advertise ordinary text editing and select the suggested
name. Hosts without text-input support display the saved/generated name with
Shuffle. Native routed-input tests verify replacement and persistence through
restart; physical keyboard and OS IME acceptance remain separate verification.

Start → **Log Off…** provides:

- **Log off:** await shutdown, then open a fresh process at Log On. Identity,
  files and preferences survive; running applications do not survive as live
  objects. Normal startup policy runs after login.
- **Restart:** await shutdown, then boot a fresh desktop using the saved identity.
- **Factory reset…:** require the existing **Erase Everything** confirmation,
  await shutdown and natural exit, erase this profile's known SQLite databases,
  then return to first-run login. Cancel leaves the session running.

Closing the outer macOS window ends the supervisor without restarting. SIGINT
and SIGTERM are forwarded to the current child for its owned cleanup. A failed
startup, flush, shutdown or reset stops the sequence and reports an error.
There is no forced exit, timer sweeping or relaunch after a failed child.

Reset covers `yore-preferences.sqlite3`, `yore-identity.sqlite3` and
`yore-user-fs.sqlite3`, including SQLite WAL/SHM/journal sidecars. It never
recurses through the profile or removes unknown files, other profiles, host
imports or dependency caches. Preflight rejects non-file database entries and
symlinks. Deletion failures are reported; reset is not an atomic rollback
transaction across three databases.

The launcher owns `.desktop-session-lock` while supervising a profile. A second
launcher refuses that profile. After a crash, confirm no desktop still uses the
profile before manually removing its empty stale lock directory. This bounded
exclusion is not a general multi-process SQLite locking protocol: direct
low-level host fixtures must use their own isolated profiles.

## Ownership and failure behavior

`sdk/platform/session.ts` defines the shared terminal actions and their exact
binding. Browser shutdown awaits the desktop owner, closes identity/user-file
storage and only then reloads. Session-owned caches in Buzz, Wire, Beacon,
Chirp, Web and the Nostr audit store, plus disk-journal connections, await pending
opens and close before database deletion. Late opens after retirement reject. Browser reset rejects failed or blocked IndexedDB
deletions instead of clearing preferences and announcing success. Other open
Yore tabs can block deletion; close them before retrying. A failed reset can have
already removed some databases, and does not proceed to automatic reload.

The native launcher verifies/builds dependencies once, then owns one child at a
time through `session-supervisor.ts`. `desktop-session.ts` sends a completion
receipt only after awaited cleanup; the supervisor also waits for exit status
zero. A receipt alone cannot hide a leaked timer. The IPC channel itself is
explicitly disconnected by its owner.

`startNativeDesktop()` returns the acquired host plus `ready`, `closed`,
`dispose()` and `active`. Input pumping starts before login; `ready` settles after
the shared login and desktop boot. Diagnostic callers must await `ready` before
opening apps. A closed login window allows shutdown without starting services.
An explicit `bootUser` is the native fixture equivalent of browser `?user=`;
it only seeds an absent screen name and never bypasses a forced logout login.
Production launchers do not supply it.

Modal retirement now ends focus admission before disposing the frame's content.
Previously closing a lone modal could try to focus that same window after its
body had detached, causing a frame-projection error during teardown. Registration
ownership remains current until exact teardown finishes. Dialog answers also
await a pending mount before closing its presentation, including an early click
while the retained window is already visible.

## Verification

```sh
bun run lint
bun run format:check
bun run typecheck
bun run test

YORE_SKIA_FFI_LIBRARY="/absolute/path/to/libyore-skia.dylib" \
YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/session-lifecycle.test.ts \
    scripts/native/desktop-window-presentation.test.ts scripts/native/desktop.test.ts
```

The standard test command includes headless native storage/supervision and
lifetime failure tests. Metal tests explicitly skip without their real host.
The session GPU test runs four fresh processes: logout, login/restart, reset,
and normal close. It verifies unchanged inode/body/identity before reset, a new
identity and absent document afterward, a login gate with no running apps, and
zero tracked native resources. A separate real-GPU test exercises the production
launcher child, IPC receipt, SIGTERM forwarding and natural exit. Closing during
first-run acquisition is also covered: cancellation stops pending login admission
before the old application bindings are retired. It drives the retained login through the shared
pointer router; that is not physical HID evidence.

Manual macOS verification additionally exercised Log On, Log Off, Restart and
Erase Everything via OS-queued mouse input delivered to SDL. The document body
survived fresh processes; each probe exited naturally with zero native resources.
Native audio remains unavailable; existing best-effort chimes report that limit.
Editing, IME, accessibility, lock/saver parity and whole-catalog app acceptance
are separate milestones.

Browser agent-browser verification covered logout → login, restart, reset
cancellation, confirmed reset and absence of the seeded document afterward.
The existing Log Off dialog was compared with merged window-effects revision
`a2186905f60de6ff753ca25bbe22f941549a84a6`: its 352×203 dialog crop had zero
changed pixels; the full 1280×577 screenshot differed by 38 live-clock pixels.
Screenshots are attached to the follow-up PR. Native confirmations were inspected
after their opening effects settled, rather than treating a partially painted
window as acceptance.

PR review regression: opened all six cached app/service stores and a real disk
journal in the browser, then confirmed Factory reset through the shared dialog.
The desktop reloaded successfully; all seven databases were absent afterward
(only the four normal bootstrap databases were recreated).
