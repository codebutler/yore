---
title: "Getting PuTTY to open under Wine Assembly"
date: 2026-07-27T00:19:56Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-2bf7f4cc-81e1-4250-b1e2-fc6205e3390e
pr: https://github.com/codebutler/yore/pull/770
tags: [wine, putty, win32, wasm, dialogs, winsock, shell-server]
summary: >
  PuTTY 0.60 under Wine Assembly: config dialog (TreeView, CreateDialog
  auto-show), loopback hostConnect to shell-server, and the WSAAsyncSelect
  dial path that finally opens a live ash session.
---

# Getting PuTTY to open under Wine Assembly

The ask was simple: can we run PuTTY under pc's Wine app? The answer turned into
a tour of every half-implemented Win32 seam that a "simple" dialog box still
hits.

## Why 0.60

Newer PuTTY builds probe `IsProcessorFeaturePresent` on CRT startup and lean on
more of common controls. **0.60** is still a classic PE32, MIT-licensed, and
small enough to vendor (~454KB). Its config UI is the interesting part:
`SaneDialogBox` = `CreateDialog` + a `GetMessage` loop — **no `WS_VISIBLE` on
the template, no `ShowWindow` after init**. Upstream wine-assembly left that
path invisible forever.

## The easy deaths

First crash was honest: `MapDialogRect` was `crash_unimplemented`. PuTTY calls
it from every control layout pass. One formula later (`x*6/4`, `y*13/8`, same
base units as `GetDialogBaseUnits`) and init got further.

Then the dialog existed in the guest but never adopted on the host. Auto-show
after `WM_INITDIALOG` (`CACA0001`) fixed visibility — but only once we also
OR'd `WS_VISIBLE` into `GWL_STYLE`. Without the style bit, children failed
`wnd_is_effectively_visible`, the paint drain **cleared** their dirty flags,
and you got a solid grey client with no buttons.

BUTTON/STATIC labels were empty for a related reason: system-class
`WM_CREATE` arrived with `lParam=0` instead of a real `CREATESTRUCT`, so
`lpszName` never reached the control.

## The TreeView that lived at 0x9000

Category names still didn't paint. The WAT-native `SysTreeView32` stored items
at `TV_TABLE = 0x9000` — smack in the middle of `CONTROL_TABLE`
(`0x8800..0x9800`). Every insert silently corrupted control records. Moving the
table to `0x11400` made "Session", "Terminal", "SSH" show up again.

PuTTY 0.60 doesn't create the Session panel in `WM_INITDIALOG` directly. It
calls `TreeView_SelectItem` and expects **`TVN_SELCHANGED`** to run
`create_controls(hwnd, path)`. A synchronous `SendMessage(WM_NOTIFY)` from
inside init re-entered the dlgproc and wedged the interpreter. Posting the
notify lets CreateDialog finish (and auto-show) before `SaneDialogBox`'s
`GetMessage` delivers it.

## The hang that looked like "not responding"

With notify deferred, Session controls started creating — Host Name, Port,
radios — then froze on the Saved Sessions **listbox**. Verbose tracing pinned
it: last API was `SetWindowPos`. `move_window` returned fine. The death was
afterward, in `defwndproc_do_nccalcsize` → `get_window_rect`.

For `WS_CHILD`, JS `get_window_rect` called WASM `wnd_window_screen_x`, which
for a top-level walks back into `host_get_window_rect`. A child with
`parent=0` (or any re-entrant walk) made that cycle **infinite**. The shell's
4s freeze watchdog popped "putty-0.60.exe is not responding" while the worker
spun in host↔wasm recursion.

The fix is a reentrancy guard (`ctx._inGetWindowRect`): if we're already inside
a walk, fall through to the JS window record instead of calling back into WASM
geometry.

## Catalog

PuTTY isn't on the upstream wine-assembly demo site, so it lives in
`vendor/wine-demos/putty/` with a hand-maintained `catalog-local.ts` entry
(`localBase` → same-origin fetch, no CORP proxy). Wine → **Internet** →
**PuTTY**.

![PuTTY Configuration with Session panel under Wine](./assets/2026-07-26-putty-under-wine/session.png)

![PuTTY telnet to 127.0.0.1 showing BusyBox ash](./assets/2026-07-26-putty-under-wine/session-shell.png)

## Shell-server: the gateway that wouldn't answer itself

After rebase, main had landed Sharing → **Allow remote shell** (`js/shell-server/`:
vnet `:23` telnetd + `:22` sshd). Wine apps are supposed to dial the gateway
the same way ash does — `hostConnect("10.0.2.1", 23)`.

That call hung forever in Chromium. Wine/ash sockets originate **as** the
gateway; lwIP won't complete a TCP handshake to its own address (the same
class of bug as DNS-to-own-IP). Guests with a real DHCP lease reach
`registerService` listeners fine; hostConnect could not.

The fix is a short-circuit in `hostConnect`: when the destination is the
gateway IP, pair two `TransformStream`s and call the service's `onConnection`
directly (`connectLocalService`). No lwIP loopback required. With that,
Sharing → Allow remote shell + Internet uplink on, `hostConnect` gets the
telnet IAC greeting and an ash session shows up in the shell-server table.

Same story for `127.0.0.1` / `localhost` / `::1` — they used to classify as
WAN and then black-hole once wan0 was up (the netif-order quirk that also
froze Flynn under Executor). `classifyDest` now rewrites loopback to the
gateway IP, so `hostConnect("127.0.0.1", 23)` hits the same
`connectLocalService` path. Type `127.0.0.1` in PuTTY the way you would on a
real box; it means "this pc".

## The dial that never dialed

Caret/IMM32 soft-stubs got PuTTY into a terminal window titled "PuTTY". The
session table stayed empty. Verbose tracing showed why: PuTTY **doesn't** link
ws2_32's import table — it `LoadLibrary`/`GetProcAddress`s every socket call.
Missing names (`htonl`, `ntohl`, `ntohs`, `inet_ntoa`, `bind`,
`WSAAsyncSelect`, …) returned NULL, so `try_connect` never reached a real
`socket`/`connect`.

Wine's dispatch table can't easily grow those ordinals here (upstream gen
tools aren't runnable in this tree), so GetProcAddress now allowlists the
gaps and hands back a soft-stub thunk (`api_id=0xFFFF`). `handle_fallback`
implements the byte-swap helpers, a static `inet_ntoa` buffer, no-op `bind`,
and a real `WSAAsyncSelect` via new `host.sock_async_select` /
`host.sock_post_event` imports. On sync connect success we post
`FD_CONNECT` + `FD_WRITE` — PuTTY only marks the session connected from
`WM_NETEVENT`. Main-thread `FD_READ`/`FD_CLOSE` ride `sock-notify` the other
way.

Two more footguns on the same path:

- **`DeleteMenu` always returned TRUE**, so PuTTY's
  `while (DeleteMenu(savedsess_menu, 0, MF_BYPOSITION));` infinite-looped
  before `start_backend`. Return FALSE.
- **`connect` parked the interpreter.** Spawning ash on the shell-server side
  can exceed the shell's 4s freeze watchdog. With `WSAAsyncSelect` registered
  (PuTTY's real path), `connect` now returns `WSAEWOULDBLOCK` immediately and
  main completes via `sock-connect-async` → `FD_CONNECT` — same contract as
  real Winsock, and the run loop keeps breathing. `WSAAsyncSelect` also forces
  non-blocking mode so `FD_READ`/`recv` returns `WSAEWOULDBLOCK` instead of
  parking forever on an empty buffer.

With Sharing → Allow remote shell + Internet uplink on,
`putty.exe -telnet 127.0.0.1` opens a shell-server session and retitles the
window `127.0.0.1 - PuTTY`.

## Lessons

1. **Visibility is a style bit, not just a host flag.** Flipping JS `visible`
   without `WS_VISIBLE` will look "shown" and still refuse to paint children.
2. **Don't `SendMessage` notify during `WM_INITDIALOG`.** Post it; let the
   dialog's own pump run the handler after show.
3. **Host imports that call WASM exports that call the same host import need a
   guard.** Geometry helpers are especially prone — one missing parent pointer
   turns into an infinite recursion that looks like a wedged guest.
4. **Memory maps lie until you check overlaps.** `0x9000` looked free until
   Control Table ate the TreeView.
5. **pc talking to its own gateway services can't go through lwIP.** Short-
   circuit hostConnect; don't ask the stack to dial itself. And treat
   `127.0.0.1` / `localhost` as the gateway — never as WAN, never as the
   browser host's real loopback.
6. **`GetProcAddress` NULL is a silent product bug.** Apps that resolve
   winsock dynamically look "running" until you notice they never dial.
7. **A stub that always returns success can be worse than unimplemented.**
   `DeleteMenu` → TRUE turned a cleanup loop into a hang.

Typing used to crash on unimplemented `SetKeyboardState`, then (once stubbed)
triple every keystroke: PuTTY translates chars itself from `WM_KEYDOWN` via
`ToAsciiEx`, our stub also returned a char on `WM_KEYUP` (`lParam` never set
`KF_UP`), and the shell synthesized an extra `WM_CHAR`. Fix: soft-stub
`SetKeyboardState`, real `TranslateMessage`, key-up-aware `ToAsciiEx`/`lParam`,
and no shell-side `WM_CHAR` for the terminal.

The config dialog had its own sequel. Switching Category tree nodes
`DestroyWindow`s the old panel and `InvalidateRect(NULL, TRUE)`s — but our
erase excluded every visible child rect, and `BS_GROUPBOX` is transparent in
the middle, so Session labels stayed forever under Appearance. Sync erase now
fills the whole client (`brush|0x80000000`), then reseeds child paints. Dialog
edits still need `WM_CHAR` (PuTTY's `IsDialogMessage` stub doesn't
`TranslateMessage`), so the shell posts keypress only into the focused WAT
EDIT — Host Name accepts `10.0.2.1` without tripling the terminal again.

## Open that looked like a no-op

Typing into Host Name worked; clicking **Open** still felt dead. Three
separate bugs stacked:

1. **`SetWindowLong` positive indices aliased `GWL_USERDATA`.** PuTTY's
   `SaneDialogBox` zeroes `BOXFLAGS`/`BOXRESULT` at `DLGWINDOWEXTRA+0/+4`
   right after `CreateDialog`, which wiped our dialog-ready userdata flag
   (`== 1`). `WM_COMMAND` from Open/Cancel was ignored. Real `cbWndExtra`
   storage + a `WM_NULL` when `DF_END` is set wakes the stale `flags` local
   in the GetMessage loop.
2. **EDIT never sent `EN_CHANGE`.** The face painted what you typed, but
   `cfg->host` stayed empty, so Open only beeped (`cfg_launchable`). Notify
   on user edits — not on `WM_SETTEXT` (that reentered `dlg_refresh` and
   blanked the Session panel).
3. **Winsock was WAN-gated.** `netSab` was only created when the Internet
   uplink was on. With Sharing → Allow remote shell alone, `connect` failed
   immediately ("Unknown network error"). Loopback/shell-server only needs
   `hostConnect`; always wire the seam.

Even after Open dialed, the **Configuration window stayed on screen** as a
zombie: it was the primary shell view (first guest window), DestroyWindow
removed it from the renderer, and the compositor kept the boot panel rather
than handing it to the terminal. Rebind the primary onto the successor hwnd
*before* spawning a secondary — and cancel `spawnSecondary`'s async mount by
identity (`views.get(hwnd) !== view`), not `views.has(hwnd)`, or the rebind
onto the same hwnd resurrects an orphan pc window.

TreeView parent labels were a WAT paren bug: nested-if for `TVIF_TEXT` left
the module unbalanced, so insert/gettext helpers never ran. Expand glyphs are
plain `[-]` via `frame_rect` (the old `draw_edge` minus bar looked like
`"F"`).

![PuTTY Configuration with visible Category tree](./assets/2026-07-26-putty-under-wine/config-tree.png)

![Host filled, Telnet selected, ready to Open](./assets/2026-07-26-putty-under-wine/config-filled.png)

![After Open: 127.0.0.1 - PuTTY with BusyBox ash](./assets/2026-07-26-putty-under-wine/shell-after-open.png)

Config UI is usable, Open reaches ash without needing the Internet uplink,
the config frame yields to the terminal, and PuTTY is installable from the
Wine catalog. The freeze watchdog still occasionally pops after dial (click
Wait); that's a separate select/heartbeat seam.
