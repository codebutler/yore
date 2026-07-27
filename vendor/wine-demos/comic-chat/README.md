# Comic Chat 1.0-pre (MIT) for the Wine demos catalog

Microsoft Comic Chat — the 1996 IRC client that renders conversations as
comic strips. Source: https://github.com/microsoft/comic-chat

## What's here

| File | Notes |
|------|-------|
| `chat.exe` | Classic PE32 Win32 build from `v1.0-pre/client/` (rup 206 "Beta 2"). Prefer this over the unofficial VS2022 modern builds — those pull FlsAlloc / GDI+ / uxtheme that Wine Assembly doesn't implement. |
| `ComicArt/` | Avatars (`.avb`) + backdrops shipped beside the exe (`ComicArt\Avatars`, `ComicArt\Backdrop`). |
| `lhwrap.dll` | Tiny no-op stub for the Lernout & Hauspie TTS hard-imports (`?initproc@@YAXXZ` / `?ttsproc@@YAXPAD@Z`). Source under `src/`. |
| `profile.txt`, `titles.txt` | Original companion text files from the client folder. |
| `LICENSE.txt` | MIT (from the comic-chat repo). |

## Rebuild the TTS stub

```bash
i686-w64-mingw32-gcc -shared -o lhwrap.dll src/lhwrap.c src/lhwrap.def \
  -nostdlib -lkernel32 -e _DllMain@12 -s -Wl,--kill-at
```

## Local PE patches (Wine soft-hold)

`chat.exe` (debug 1.0-pre) `CBWoodringNormal::SplitHeight` / `CLabel::SplitHeight`
can compute a negative `nToCopy = end - m_str` when balloon height/font twips
disagree under Wine Assembly. That underflows into CRT `strncpy` and hangs the
sync FD_READ path. Both sites jump to a small cave that returns NULL when
`nToCopy` is negative or `> 0x1000` instead of calling `strncpy`.
`maxLines <= 0` is likewise aborted (would index `starts[-1]`).

`AddToMembersList` (`0x421BFE`, file `0x20FFE`) is patched to a single
`ret`. Under soft-hold the members pane's `CImageList` is often unset /
unusable, so JOIN's `AddToImageList` → `CreateDIBitmap` / `CImageList::Add`
path asserts (`afxcmn.inl` / `wingdix` / `array_p`) and corrupts the heap
before any cooked SAY can paint panels. Skipping the member-list UI leaves
`CIUserJoin`'s `puiSelf` / avatar / nick map intact — enough for `ProcessSay`.
