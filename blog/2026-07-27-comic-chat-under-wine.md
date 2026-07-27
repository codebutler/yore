---
title: "Comic Chat under Wine Assembly"
date: 2026-07-27
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-2782efa6-903b-45d9-b850-ee9e296c19ed
pr: https://github.com/codebutler/pc/pull/785
tags: [wine, comic-chat, win32, ole, mfc, wasm]
summary: >
  Vendoring Microsoft Comic Chat 1.0-pre into Wine Assembly: past sockets,
  fonts, compound-file OnNewDocument, and a WinMain-return that looked like
  a clean exit — far enough for a painted frame with menus.
---

# Comic Chat under Wine Assembly

The ask was whether [microsoft/comic-chat](https://github.com/microsoft/comic-chat)
could run in pc's Wine app the way PuTTY does. Short answer: the classic
**1.0-pre** `chat.exe` now opens a managed **"Microsoft Comic Chat"** window
with a real menu bar. The comic panes are still empty (MFC splitter
`CreateView` still fails), but the session no longer dies a beat after
`ShowWindow`.

![Comic Chat frame with menus under Wine Assembly](assets/comic-chat-wine/window.png)

## Why 1.0-pre, not the VS2022 rebuilds

The repo ships an unofficial modern build path. Those PEs pull GDI+, uxtheme,
`FlsAlloc`, and a much newer CRT. That is a months-long Win32 campaign, not a
demo packaging job.

The **v1.0-pre** tree still has a PE32 `chat.exe` (~1.6MB), ComicArt avatars /
backdrops, and an MIT license. It is a **debug** build — every failed
`ASSERT` goes through `MessageBoxA` with Abort/Retry/Ignore. Annoying in a
smoke test; useful as a breadcrumb trail.

We also needed a tiny `lhwrap.dll` (MinGW nostdlib) because the binary
hard-imports Lernout & Hauspie TTS symbols (`?initproc@@YAXXZ`,
`?ttsproc@@YAXPAD@Z`) that we do not have.

## The ladder of Win32 gaps

Each smoke run died one API later:

1. **`IsBadStringPtrA`** — was `crash_unimplemented`. Classic MFC probes
   string args during OLE init. NULL → bad; otherwise walk until NUL against
   the same 32 MiB guest ceiling as `IsBadReadPtr`.
2. **Debug MessageBoxes** — auto-return `IDIGNORE` for
   `MB_ABORTRETRYIGNORE` + “Debug Assertion Failed!” so the debug CRT can
   keep going (Release would no-op those ASSERTs).
3. **`WSAStartup`** — we always wrote version 2.2. MFC `AfxSocketInit` asks
   for `MAKEWORD(1,1)` and rejects anything else → “Windows sockets
   initialization failed.” Negotiate the requested version; fill
   `iMaxSockets` / `iMaxUdpDg`.
4. **`AddFontResourceA`** — InitInstance loads `COMIC.TTF` (not vendored).
   Soft-success; `CreateFont("Comic Sans MS")` falls back.
5. **`CoGetMalloc`** — soft `E_NOTIMPL` + NULL. AfxOleInit only needs
   `OleInitialize` for this path.
6. **`StgCreateDocfile`** — the real blocker for FileNew.

## Soft-failing StgCreateDocfile was a trap

First instinct: return `STG_E_UNIMPLEMENTEDFUNCTION` and hope RichEdit
tolerates it. That is fine for Comic Chat’s own `HrStorageGet` (Assert +
return). It is **fatal** for MFC:

```
EnableCompoundFile(TRUE);   // Binder-compatible docs
// COleDocument::OnNewDocument:
StgCreateDocfile(NULL, STGM_DELETEONRELEASE|…, 0, &lpStg);
if (FAILED) return FALSE;   // → ProcessShellCommand aborts
```

So we built a minimal in-memory `IStorage`: refcounted guest object, shared
vtable, COM methods dispatched via a new `CACA0030` marker + method index.
Only `QueryInterface` / `AddRef` / `Release` are real; everything else is
`E_NOTIMPL`. That is enough for plain FileNew.

After that landed, InitInstance got past compound-file create. Progress.

## The window that almost wasn't

Verbose wine traces then showed:

```
CreateWindow … title="Microsoft Comic Chat"  (CW_USEDEFAULT → 400×300)
… nested CreateWindow for splitters / panes …
ShowWindow hwnd=0x10001 cmd=1
StgCreateDocfile
```

…and a storm of `winsplit.cpp:254` / `winstr.cpp:57` asserts. Each failed
splitter `CreateView` path ends in MFC **`PostQuitMessage`**. Honoring those
WM_QUITs killed the message loop; even after making `PostQuitMessage` a
soft no-op, **`DestroyWindow(main)`** and then **WinMain returning FALSE**
still tore the session down.

Comic Chat’s own `CSplitChatV::CreateStatic` makes the splitter race worse:
it is not virtual on the MFC base, they override it anyway, and they set
`m_bViewsCreated = TRUE` **immediately** after `CreateStatic` — before any
`CreateView`. Any `WM_SIZE` / `RecalcLayout` in that window races empty
panes. On real Windows the message timing happens to win; under Wine
Assembly’s synchronous create path, it loses — and `InitInstance` returns
FALSE.

The last tell: EIP hit 0 **without** `ExitProcess`. Debug CRT returned from
`WinMain` and the PE entry stub fell off. The host run loop treated that as
a clean exit and closed the just-adopted pc window. Soft-hold: if any
top-level guest window is still visible when EIP hits 0, park on a
`CACA0029` yield thunk instead of tearing down. Titlebar × still posts
`WM_CLOSE`, which the park loop honors.

![Desktop with Comic Chat still open](assets/comic-chat-wine/desktop.png)

## What we shipped

- `vendor/wine-demos/comic-chat/` + catalog entry (Wine → Internet → Comic Chat)
- Wine Assembly patches: `IsBadStringPtr`, assert auto-Ignore, WSA 1.1,
  font/OLE soft stubs, minimal `IStorage`, `PostQuitMessage` no-op,
  post-show `DestroyWindow(main)` ignore, and EIP=0 soft-hold / exit park

What we have **not** shipped: working comic panes / IRC. The next cut is
making nested `CSplitterWnd::CreateView` succeed so `CPageView` /
`CMemberList` / `CSayWnd` actually mount.

## Lessons

1. **Soft-fail OLE only when the caller soft-fails.** RichEdit’s storage
   callback can lose; MFC compound-file `OnNewDocument` cannot.
2. **Debug builds are a feature for bring-up.** Auto-Ignore the CRT assert
   MessageBox, but keep the log lines — they named `winsplit.cpp` when
   sockets and StgCreate were already fixed.
3. **Host visibility ≠ guest `ShowWindow`.** Managed Wine keeps the primary
   hidden until `view-open`. If the guest quits first, you get a 0×0 ghost
   and a “couldn’t start” dialog, not a useful screenshot.
4. **`ExitProcess` is not the only exit.** WinMain returning FALSE leaves
   EIP at 0 with no API call — soft-hold on a visible top-level window, or
   you will keep “fixing” the wrong seam.
5. **App bugs that “never fire” on Windows will fire here.** Synchronous
   `WM_SIZE` during `CreateWindow` is a classic emulator tell.

PuTTY taught us dialogs and winsock. Comic Chat is teaching us MFC documents,
OLE storage, and splitters — and we finally have a frame to paint into.
