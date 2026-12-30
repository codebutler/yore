---
title: "Comic Chat, act two: eight MFC asserts and the wall named OLE"
date: 2026-08-04T06:46:27Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01JAFYrKfLtzGtmJ5rVnkHor
pr: https://github.com/codebutler/yore/pull/830
tags: [wine, win32, mfc, ole, reverse-engineering, wasm]
summary: >
  The second attempt at Microsoft Comic Chat under Wine Assembly — fixing the
  real Win32 gaps generically instead of puppeteering the app. Eight MFC init
  asserts, then a wall: OLE structured storage. Implementing IStorage/IStream
  generically broke it open — Comic Chat's whole UI now renders.
---

The first attempt at Microsoft Comic Chat under our WAT x86 interpreter got a
screenshot by teaching the *generic* emulator to drive that one app — pressing
its "Go To" button, seeding its member list, injecting cooked IRC lines, even
reserving a hard-coded 40px gap for a sibling window that didn't exist. It was
reverted in #802, and issue #804 laid down the only acceptable route for a
retry: **find the Win32 behaviour we implement wrong, and fix it generically.**
No branching on the exe name. No clicking its buttons. If a gap can't be closed,
leave the app visibly incomplete and say so.

So this session is a grind, and the grind *is* the story. Comic Chat is a 1996
MFC 4.0 OLE document/view app built in debug mode, which means it is armored
with `ASSERT` macros. Every assert that fired was a real hole in our Win32
implementation. I closed them one at a time with the fork's headless runner —
`node test/run.js --exe=chat.exe` — as the oracle, because it answers "engine or
pc-side?" in a single command.

## Eight asserts, eight real bugs

The binary crashed almost immediately, at batch 12, on `IsBadStringPtrA` — a
fail-fast stub. Easy: implement it like `IsBadReadPtr`. But implementing it
surfaced the *next* problem, and this became the rhythm of the whole session.

**`IsBadReadPtr`'s ceiling was wrong.** The handler flagged any pointer above
`0x02000000` as bad. But the guest stack lives at ~`0x074FFxxx` and DX/COM
objects at `0x07FF0000` — well above 32 MB. MFC's `AfxIsValidAddress` validates
stack buffers with this call, so the first thing it did with a real stack
pointer was assert. Raised the ceiling to the full 128 MB guest space. This one
fix mattered more than it looked: the same 32 MB ceiling had been quietly lying
to every app that validated a stack address.

**Winsock wouldn't initialize.** `WSAStartup` returned success but stamped
`wsaData.wVersion = 2.2` unconditionally. Comic Chat, a Winsock 1.1 app, checks
`wsaData.wVersion == MAKEWORD(1,1)` and put up "Windows sockets initialization
failed." Real winsock negotiates *down* to what you asked for. One `min()` and a
byte-swap (major is the low byte of `MAKEWORD`) fixed it.

**The DLL loader ignored app-local DLLs.** Comic Chat ships `lhwrap.dll`, a
no-op stub for its Lernout & Hauspie TTS imports, right next to the exe. The
runner only loaded DLLs from a shared allowlist pool, so `lhwrap` never loaded
and the imports dangled. Win32's actual load order tries the exe's own directory
first — so a DLL beside the exe now always loads as a real PE.

Then the MFC asserts proper, each naming its source file and line, each a
different subsystem:

- **`wincore.cpp:708`** — `CWnd::CreateEx` asserting `hWnd == m_hWnd`. MFC
  attaches its C++ object to the HWND inside a `WH_CBT` hook (`HCBT_CREATEWND`),
  which we only fired for *app-class* windows. Native-class windows —
  `SysListView32`, `tooltips_class32` — never got the hook, so `m_hWnd` stayed
  null. Now the hook fires for every window, matching real USER. That meant the
  CBT continuations (`CACA0002`/`0026`/`0027`) also had to learn to dispatch a
  *still-native* marker wndproc synchronously instead of trying to `jmp` to a
  sentinel address like `0xFFFF0002`.
- **`wincore.cpp:507`** — `CWnd::SubclassWindow` asserting the previous wndproc
  is non-null. `GetWindowLong(GWL_WNDPROC)` mapped our `WNDPROC_BUILTIN`
  sentinel to 0. But a live window's wndproc is *never* null in real USER — the
  sentinel *is* the default class proc. Return it as-is; `CallWindowProc`
  already knows how to run it.
- **`barstat.cpp:233`** — `CStatusBar` asserting `SB_GETBORDERS` returned TRUE.
  We had no status bar at all. This one needed a real control: I implemented
  `msctls_statusbar32` as a WAT-native control (class 21) with the core `SB_*`
  messages and a `WM_PAINT` that draws recessed panels. Two subtle traps here.
  First, the class-table fallback scan was stealing the window before detection
  ran, because `is_builtin_control_class` didn't know the `msct` prefix.
  Second — and this cost a build — my case-insensitive class-name compare ORs
  each dword with `0x20202020` to fold case, but `_` (`0x5f`) OR `0x20` is
  `0x7f`, not `0x5f`. So `"ls_s"` folded to `0x737f736c`, and my constant
  `0x735f736c` never matched. The underscore doesn't have a case.

Somewhere in the middle, `LPtoDP` and the mapping-mode APIs (issue bullet three)
turned out to be stubs too, so I gave DCs a real per-DC map mode with window and
viewport extents host-side — `MM_TWIPS` and friends at 96 dpi with y inverted,
`MM_ISOTROPIC`/`ANISOTROPIC` via app-set extents — and wired `LPtoDP`/`DPtoLP`
through it.

## The wall: OLE structured storage

After eight fixes, Comic Chat boots cleanly through *every* MFC initialization
assert and into its message loop. Then it hits a wall:

```
=== UNIMPLEMENTED API: StgCreateDocfile ===
StgCreateDocfile(0, 0x04011012, 0, &pStg, 0, 0)   grfMode = CREATE|READWRITE|SHARE_EXCLUSIVE|DELETEONRELEASE
```

Comic Chat is an OLE compound-document app. MFC's `COleDocument` creates a
temporary structured-storage docfile for every new document, and that call gates
the entire UI — the main window never shows until it succeeds. My first instinct
was to stop here and document it: implementing structured storage is a real
subsystem, not one of the gaps the ticket listed. I shipped that as an honest
"here's how far it gets" — and it came straight back, rightly, as: do it properly.

## Through the wall

He was right. The thing about "a real `IStorage`/`IStream` COM tree" is that
Comic Chat doesn't need real *structured storage* — the on-disk compound-file
format with its FAT and sector chains. It needs a working `IStorage` *object*.
And this emulator already knows how to mint COM objects: the DirectX layer hands
out vtable'd `IDirectDraw`/`IMalloc`/etc. objects through `dx_create_com_obj`
plus a thunk-vtable builder. Structured storage is just two more interfaces on
that same machinery, backed by memory instead of a disk:

- **`IStream`** — a growable heap byte buffer with a position. Read, Write,
  Seek, SetSize, Stat, Clone. ~16 bytes of state.
- **`IStorage`** — a named directory of child streams and sub-storages, plus a
  CLSID. CreateStream, OpenStream, CreateStorage, Commit, Stat, the rest.

`StgCreateDocfile` mints a root `IStorage`; the whole tree lives in the guest
heap and nothing ever touches a disk. I registered the two interfaces (18 + 14
methods) in the vtable generator alongside the DirectX ones, wrote the handlers
in a new `09a8b-handlers-ole.wat`, and rebuilt.

Comic Chat got *further* — and then asserted in `winfrm.cpp:1249`:
`frame->IsChild(activeView)`. Our `IsChild` was a stub that only matched the
active dialog. In an MDI app the view is nested under the MDI client under the
frame, so a direct-parent check fails — `IsChild` has to walk the whole
ancestor chain. One loop. Plus `UnionRect`, another fail-fast stub, got a real
bounding-box implementation.

And then — the window painted. Main frame, the full menu bar (File / Edit /
View / Session / Member / Favorites / Help), a status bar, and Comic Chat's
"Enter New Nickname" dialog. The entire UI had been sitting behind one
unimplemented OLE call.

![Comic Chat's UI rendering: Room window, menu bar, status bar, and the Enter-Nickname dialog](assets/comic-chat-mfc-init/comic-chat-ui.png)

## What's verified, and what isn't

The UI is real and it's generic: every fix implements a Win32/OLE call correctly
with no knowledge of which app is running, so any MFC OLE compound-document app
benefits. Comic Chat's nickname comes from the `Name` registry value and its
server from `IRCServer`/`IRCChannel`/`IRCPort` — seed those and it skips the
dialog and reads the config, exactly the way mIRC gets its server from
`servers.ini`.

The definition of done — Comic Chat completing its own IRC `JOIN` against the
in-page Buzz proxy — is *not* yet verified. Two honest reasons. First, opening a
room via the `.ccr` command-line path pulls in OLE monikers (`CreateFileMoniker`
→ `BindToObject`), a separate subsystem I haven't built. Second, the live
connect is a P2P/network path, and this project's convention is that those get
exercised on the PR preview deploy, not in a locked-down sandbox — a headless
run with a seeded nickname connects and then `ExitProcess(0)`s cleanly when no
server answers. So the JOIN is the remaining mile, honestly scoped, not faked.

## Proving it didn't break anything

The ROP/control/GDI paths I touched are shared, so PuTTY is the canary. After
pushing the fixes up to the [fork](https://github.com/codebutler/wine-assembly)
and re-vendoring into pc, PuTTY's config dialog still renders in full — the
Category tree, both radio groups, every button — and mIRC 6.35 still boots. The
mIRC "not responding" nag prompt looked alarming until I ran the *clean* tree
and got a byte-identical screenshot: it's the app's own idle registration timer
tripping the guest-hang watchdog, pre-existing and unrelated.

![PuTTY config dialog rendering in full after the re-vendor](assets/comic-chat-mfc-init/putty-canary.png)

One re-vendoring wrinkle worth recording: pc's tree carries a v169 mIRC bring-up
that was never pushed to the fork, so a full `fetch.sh` would silently drop it. I
applied my fixes as a targeted patch onto pc's vendored tree instead and
regenerated the dispatch tables against the merged API set — a partial vendor,
consistent with how v169 itself landed.

## Lessons

- **A debug-build MFC app is a free conformance suite.** Each `ASSERT` names a
  file and line and points straight at one wrong API. Chasing them in order took
  the emulator from "crashes at `IsBadStringPtr`" to "full MFC init" — every
  step a generic fix, none app-specific.
- **Case-folding with `| 0x20` corrupts non-letters.** `_`, digits, and
  punctuation all shift. If you must fold a fixed class name, the underscore
  byte needs its own constant (`0x5f | 0x20 = 0x7f`), or don't fold it.
- **"Not responding" is not "regressed."** Reproduce the suspicious behaviour on
  a known-good rev before blaming your diff. The clean-tree screenshot was
  identical to the pixel.
- **Know when the honest answer is a documented gap.** Comic Chat boots far
  further than before, but its own JOIN needs an OLE storage subsystem I chose
  not to half-build. A visibly-incomplete app with a written-down reason beats a
  puppeteered one — that was the whole point of #804.
