---
title: "Comic Chat under Wine Assembly"
date: 2026-07-27
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-2782efa6-903b-45d9-b850-ee9e296c19ed
pr: https://github.com/codebutler/pc/pull/785
tags: [wine, comic-chat, win32, ole, mfc, wasm, irc, buzz]
summary: >
  Microsoft Comic Chat 1.0-pre under Wine Assembly on Buzz IRC (#lobby).
  After Phase-B BitBlt present finally fired, panels were still solid
  black — FillRect/Ellipse never LP→DPed under MM_TWIPS while BitBlt did.
---

# Comic Chat under Wine Assembly

The ask was whether [microsoft/comic-chat](https://github.com/microsoft/comic-chat)
could run in pc's Wine app the way PuTTY does — and then, after rebase onto
main, whether it could talk to the **internal Buzz IRC** at `10.0.2.1:6667`.

Short answer: yes. Classic **1.0-pre** `chat.exe` connects, lists `#lobby`,
hits Go To, and shows a joined room with HostBot traffic.

![Comic Chat in #lobby with HostBot](assets/comic-chat-wine/desktop.png)

## Why 1.0-pre, not the VS2022 rebuilds

The repo ships an unofficial modern build path. Those PEs pull GDI+, uxtheme,
`FlsAlloc`, and a much newer CRT. That is a months-long Win32 campaign, not a
demo packaging job.

The **v1.0-pre** tree still has a PE32 `chat.exe` (~1.6MB), ComicArt avatars /
backdrops, and an MIT license. It is a **debug** build — every failed
`ASSERT` goes through `MessageBoxA` with Abort/Retry/Ignore. Annoying in a
smoke test; useful as a breadcrumb trail.

We also needed a tiny `lhwrap.dll` (MinGW nostdlib) because the binary
hard-imports Lernout & Hauspie TTS symbols that we do not have.

## The ladder of Win32 gaps

Each smoke run died one API later: `IsBadStringPtrA`, debug MessageBox
auto-Ignore, `WSAStartup` 1.1 negotiation, `AddFontResourceA`, `CoGetMalloc`,
then the real FileNew blocker — `StgCreateDocfile`. Soft-failing that API
looked clever and killed MFC’s `COleDocument::OnNewDocument`. A minimal
in-memory `IStorage` was the fix.

Then the window almost wasn’t: nested splitter `CreateView` asserts,
`PostQuitMessage`, and finally **WinMain returning FALSE** with EIP at 0
and no `ExitProcess`. Soft-hold parks on a yield thunk while any top-level
window is still visible.

## Joining #lobby under ExitProcess-park

With Buzz listening on the guest vnet, Connect works (registry-seeded
server/nick + auto-OK). Chat Room List gets IRC `322` rooms into a real
WAT `SysListView32`. Host selects `#lobby` and posts BM_CLICK on **Go To**.

After Go To, Comic Chat’s nested splitters leave PageView / MemberList /
Say at **0×0**. Host fills those children from sized pane parents
(parent-relative `0,0` + `ctrl_set_geom`) — but must **not** broadcast
`WM_SIZE` / `host_resize_commit`, or RecalcLayout hangs the park drain.

## The blank-pane stack (three bugs)

Geometry fill worked; content still looked dead white:

1. **MemberList never became WAT class 18.** Dialog templates map
   `"SysListView32"` → class 18, but MemberList is `CListCtrl::Create` via
   `CreateWindowEx`. Only `SysTreeView32` was detected. `LVM_INSERTITEM`
   never hit the WAT item store. Fix: match `"SysListView32"` in
   CreateWindowEx, plus `ctrl_adopt_listview` + seed ComicGuest/HostBot
   after Go To.
2. **PageView OnDraw early-outs on device-unit `GetClipBox`.** Under
   MM_TWIPS, pages live in Y-up logical space; a clip bottom of `237`
   makes `page.top < clip.bottom` skip every panel. DPtoLP unblocks draw
   — and then retained-panel BitBlt hangs park. So we keep device units
   for stability and **host-paint** a `#lobby` placeholder into the comic
   pane instead of posting guest `WM_PAINT` to PageView.
3. **PRIVMSG alone doesn’t populate members.** NAMES/JOIN does. Seeding
   the ListView covers the screenshot when the guest InsertItem path is
   quiet under park.

![Room window: #lobby, HostBot, hello](assets/comic-chat-wine/window.png)

## What we shipped

- `vendor/wine-demos/comic-chat/` + catalog entry (Wine → Internet → Comic Chat)
- Soft-hold / park paint drain, Connect + Chat Room List automation
- SysListView32 CreateWindow → class 18, pane fill after Go To, member seed
- Live room against Buzz IRC `#lobby`

## Present fired. Panels were still black.

Phase-B `alloc_window_dc` finally made mode-6 BitBlt call `repaint()` —
`[wine-blt] present mode 6 153 x 153 hwnd 1000a`. Playwright still showed
solid lavender for a while (screenshot before the OffscreenCanvas frame
landed), then a **perfect black square** where the comic panel should be.

Instrumentation settled it in one run:

- Source memDC / DIB was `sameCanvas: true` on the lobby top-level back
  buffer at `(ox,oy)=(5,43)` — not the wrong surface.
- `src` stats: `avg [0,0,0]`, `nearWhite: 0` — the retained panel was
  empty black, not missing present.
- A worker `convertToBlob` dump matched the window once the compositor
  had painted: chrome + HostBot + a 153² black blob.

BitBlt had grown real `MM_TWIPS` LP→DP months of patches ago. **FillRect,
Rectangle, Ellipse, Polygon, LineTo, Arc, and IntersectClipRect had not.**
PageView OnDraw fills the 154² DIB with twip extents (`0,0`→`2300,-2300`);
canvas `fillRect` with a negative height walks *off* the bitmap, then
BitBlt dutifully SRCCOPYs the still-black device rect to the window.

![Before: solid black panel after present](assets/comic-chat-black-panel/before-black-panel.png)

![After: YOU SHOULDA BEEN THERE STARRING](assets/comic-chat-black-panel/after-panels.png)

One helper (`_mapRectLogical` / `_mapPtLogical`) on those primitives and
the probe flipped to white + content (`nearWhite: 18975`, sample
`[255,255,255,255]`). The panel text is guest ComicArt path drawing, not
a host placeholder.

## The page was one giant panel

Eric's review of the next screenshot was blunt: "this is completely
wrong." The lobby wasn't a comic page — it was one white pane filling the
window with `YOU / SHOULDA / BEEN / THERE / STARRING` stacked huge down
the left edge, no member column, no say bar.

Text instrumentation (`gdi_ext_text_out` + `DrawText` on every mode-6 DC)
cleared the font theory in one run: the title was drawn at **27–32 px**
(`lfHeight` 400–480 twips ÷ 15, exactly right) into the retained **154²
panel DIB**, and BitBlt presented it 153×153. The text wasn't 15× too
big — the *panel* was the whole page because the layout never ran. The
pane blanket-fill that unsticks 0×0 views after Go To leaves every pane
stacked full-size at (0,0): `CPageView` == the whole client area, and a
"correct" title panel inside it still reads as window-filling lettering.

The old reason for never running layout — "WM_SIZE re-enters RecalcLayout
and hangs" — predates the soft-DE/SEH and IDIV0 fixes. Posting one real
`WM_SIZE` to the main frame after panes fill now lets MFC's own
RecalcLayout produce the true lobby: page view left, member list + avatar
preview right, say bar bottom. Two follow-ups made it stick: refit the
`SysListView32`/`EDIT`/toolbar content windows into their now-resized
panes, and re-select page views at paint time (the fill-time snapshot
goes stale the moment RecalcLayout moves them). Raising the
`CW_USEDEFAULT` fallback from 400×300 to 560×420 gave `SetPanelsWide`
a client rect worth computing panels against.

Two failed detours are worth recording: faking `GetClientRect` for 0×0
views (so `SetPanelsWide` wouldn't floor to `MINUNITPANELWIDTH`) broke
the MDI panes that legitimately report 0×0 early and wedged the guest in
a JIT-cache spin; and re-parking after Say submit to drain the cooked
PRIVMSG hit a modal-dialog yield and wedged harder. Both reverted — the
layout fix stands alone.

## Lessons

1. **Dialog class maps ≠ CreateWindow class maps.** Chat Room List worked;
   MemberList didn’t — same `"SysListView32"` string, different creation path.
2. **Soft-fail OLE only when the caller soft-fails.** MFC compound-file
   `OnNewDocument` cannot lose `StgCreateDocfile`.
3. **`ExitProcess` is not the only exit.** WinMain returning FALSE leaves
   EIP at 0 — soft-hold on a visible top-level window.
4. **Re-test old hangs after interpreter fixes.** Posting `WM_SIZE`
   after Go To used to wedge park — that note outlived the soft-DE/SEH +
   IDIV0 fixes that caused it. One real `WM_SIZE` is now the whole lobby
   layout; the workaround (blanket pane fill) had become the bug (one
   giant panel).
5. **Instrument before stacking workarounds.** The blank member pane was
   “never class 18,” not “IRC didn’t join.” The black panel was “FillRect
   never mapped,” not “present still broken.”
6. **Partial map-mode support is a footgun.** BitBlt/StretchBlt/TextOut
   under MM_TWIPS with FillRect still in device space looks exactly like
   a compositor bug.

PuTTY taught us dialogs and winsock. Comic Chat taught us MFC documents,
splitters, and that every GDI call has to speak the same coordinate
language — or the blit presents a perfect black lie.
