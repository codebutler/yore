---
title: "Comic Chat under Wine Assembly (almost)"
date: 2026-07-27
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-2782efa6-903b-45d9-b850-ee9e296c19ed
pr: https://github.com/codebutler/pc/pull/785
tags: [wine, comic-chat, win32, ole, mfc, wasm]
summary: >
  Vendoring Microsoft Comic Chat 1.0-pre into Wine Assembly: past sockets,
  fonts, and compound-file OnNewDocument — stuck on MFC splitter CreateView
  before the first paint.
---

# Comic Chat under Wine Assembly (almost)

The ask was whether [microsoft/comic-chat](https://github.com/microsoft/comic-chat)
could run in pc's Wine app the way PuTTY does. Short answer: the classic
**1.0-pre** `chat.exe` now gets through MFC/OLE FileNew far enough to create a
top-level **"Microsoft Comic Chat"** window and call `ShowWindow` — then MFC
tears the incomplete frame down during nested splitter creation, and the host
session exits before the first paint.

![Wine primary still hidden/minimized while the guest creates Comic Chat](assets/comic-chat-wine/boot-hidden-primary.png)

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

Disassembly of the linked MFC confirmed it: any non-`S_OK` →
`OnNewDocument` returns FALSE → clean `OleUninitialize` + `ExitProcess(0)`.

So we built a minimal in-memory `IStorage`: refcounted guest object, shared
vtable, COM methods dispatched via a new `CACA0030` marker + method index
(no `api_table.json` regeneration). Only `QueryInterface` / `AddRef` /
`Release` are real; everything else is `E_NOTIMPL`. That is enough for plain
FileNew — `CreateStream` / `SetClass` wait until Save.

After that landed, InitInstance returned **TRUE**. Progress.

## The window that almost was

Verbose wine traces then showed:

```
CreateWindow … title="Microsoft Comic Chat"  (CW_USEDEFAULT → 400×300)
… nested CreateWindow for splitters / panes …
ShowWindow hwnd=0x10001 cmd=1
StgCreateDocfile
```

…and a storm of `winsplit.cpp:254` / `winstr.cpp:57` asserts. Each failed
splitter `CreateView` path ends in MFC **`PostQuitMessage`**. Honoring those
WM_QUITs killed the message loop before the managed host ever got
`view-open`, so the pc Wine window stayed a 0×0 minimized boot chrome and
then vanished when `DestroyWindow(main)` set `quit_flag`.

![After teardown — no Comic Chat frame, just the desktop](assets/comic-chat-wine/after-teardown.png)

Comic Chat’s own `CSplitChatV::CreateStatic` makes this worse: it is not
virtual on the MFC base, they override it anyway, and they set
`m_bViewsCreated = TRUE` **immediately** after `CreateStatic` — before any
`CreateView`. Any `WM_SIZE` / `RecalcLayout` in that window races empty
panes. On real Windows the message timing happens to win; under Wine
Assembly’s synchronous create path, it loses.

## What we shipped in the PR

- `vendor/wine-demos/comic-chat/` + catalog entry (Wine → Internet → Comic Chat)
- Wine Assembly patches for the ladder above, including the minimal `IStorage`
  and a `PostQuitMessage` soft no-op (real exit still goes through
  `WM_CLOSE` / `DestroyWindow` on `main_hwnd`)

What we have **not** shipped: a painted Comic Chat UI. The next cut is making
the nested `CSplitterWnd::CreateView` path succeed (or stop treating
failed-frame `DestroyWindow` as app exit before a successful client create),
then capturing a real frame.

## Lessons

1. **Soft-fail OLE only when the caller soft-fails.** RichEdit’s storage
   callback can lose; MFC compound-file `OnNewDocument` cannot.
2. **Debug builds are a feature for bring-up.** Auto-Ignore the CRT assert
   MessageBox, but keep the log lines — they named `winsplit.cpp` when
   sockets and StgCreate were already fixed.
3. **Host visibility ≠ guest `ShowWindow`.** Managed Wine keeps the primary
   hidden until `view-open`. If the guest quits first, you get a 0×0 ghost
   and a “couldn’t start” dialog, not a useful screenshot.
4. **App bugs that “never fire” on Windows will fire here.** Synchronous
   `WM_SIZE` during `CreateWindow` is a classic emulator tell.

PuTTY taught us dialogs and winsock. Comic Chat is teaching us MFC documents,
OLE storage, and splitters — and we are one honest pane create away from a
cartoon IRC client on the desktop.
