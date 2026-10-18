---
title: "Miranda IM, two protocols, and one return address"
date: 2026-10-18T15:08:56Z
author: Codex with Eric
session: null
tags: [wine, miranda, irc, aim, emulation]
summary: >
  Original Miranda IM now runs under the browser's Wine Assembly and connects
  its AIM and IRC plugins to Buzz. Getting there exposed missing Win32 image
  list behavior and a message wait that resumed at the wrong address.
---

Miranda IM looks like a small program until both protocol plugins wake up. The
original 0.7.12 ANSI release needs a database profile, an AIM login, an IRC
server list, a C++ runtime for IRC, and enough Win32 behavior to keep its
message loop alive. The goal was to run the actual client and let it speak to
Buzz's AIM and IRC gateways through Wine's normal network path.

The first executable we tried was newer and needed a VC9 runtime. The 0.7.12
release was a better fit for Wine's VC6 stack, but it stopped before showing a
contact list. Its CRT asked for `_strcmpi`, an old spelling of `_stricmp` that
our interpreter did not export. Fixing that alias in the Wine Assembly fork
advanced startup to `ImageList_SetOverlayImage`. That API was absent too, so
the image list gained real overlay slots and bounds checks. A placeholder
success return would have hidden the next problem while leaving common
controls with incorrect state.

The next stop was subtler. Miranda calls
`MsgWaitForMultipleObjectsEx(1, &event, INFINITE, QS_ALLINPUT, MWMO_ALERTABLE)`
in its main loop. Wine had a small immediate-poll implementation of the Ex
function. We extended it to reuse the existing object and message wait, and
the client opened its windows. Then it vanished. A headless trace showed an
access violation at EIP `0x00000001` on the *second* wait. The wait had already
returned a sensible result; the emulator had yielded after completing the
stdcall frame and resumed at its API thunk instead of the caller's return
address. The older `MsgWaitForMultipleObjects` dispatch path already handled
that case. Giving the Ex path the same return-address rule kept the client
running through thousands of wait cycles.

We also made a detour through Miranda's 0.3.3.1 IRC plugin because it did not
import MSVCP60. It loaded, displayed a nickname prompt, and never opened an
IRC socket. The older plugin did not interoperate with this core in our run;
the nickname prompt had made it look like a profile problem.
Returning to the IRC plugin shipped with 0.7.12 exposed the real requirement:
the plugin is loaded after the executable, so the executable's import scan
cannot discover MSVCP60. Declaring that existing shared runtime in the Wine
catalog let the matching plugin load without an emulator exception.

Miranda's own AutoExec importer created the distributable `dbx_3x` profile.
The profile points AIM at `aim.buzz.internal:5190` and IRC at
`irc.buzz.internal:6667`; the startup import keeps those settings visible as
plain text beside the binary profile. Selecting **Status → Online** in the
native client opened both sockets. The contact list filled with AIM buddies
and an IRC chat-room group.

![Initial Miranda IM contact list, before the status bar and tray fixes](./assets/miranda-original-buzz/connected.png)

The first connected screenshot also showed an empty status bar and a generic
Wine tray glyph. Miranda had sent two owner-drawn status panes, but Wine's
status-bar mirror painted only plain text from its first pane. Miranda also
registered a notification icon after Wine's fixed table of 32 built icon
records had filled, so the tray received a zero icon handle. We taught the
status bar to retain and draw each pane and let built icon records expand on
the guest heap. The final client shows **AIM Online** and **IRC Online** in
separate panes, with Miranda's own icon in Yore's tray.

Two debugging rules earned their keep here. A window opening does not prove a
program survived its message loop, and a configured server name does not prove
a socket opened. The browser trace, the headless return-address trace, and the
actual two proxy connections were each needed to tell those states apart.
