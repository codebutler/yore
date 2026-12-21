# wine-demos

Local Windows programs for the Wine catalog that are not hosted on the
upstream berrry-wine demo site. Each subdirectory is one program;
`apps/berrrywine/catalog-local.ts` points at them via `localBase`.

- `putty/` — PuTTY 0.60 (MIT). Config dialog exercised under berrry-wine.
- `mirc/` — mIRC 6.35 (shareware). IRC client; default server seeds Buzz
  (`irc.buzz.internal:6667`). Last Win9x-capable release.
- `aim/` — AOL Instant Messenger 4.8.2616. OSCAR client for the Buzz proxy
  on port 5190.
- `miranda/` — original Miranda IM 0.7.12 ANSI. AIM and IRC profiles point to
  the Buzz proxies.
- `winhlp32/` — Microsoft WinHelp viewer (`winhlp32.exe`) from Windows 98 SE.
  Used when Filer opens a `.hlp` file under berrry-wine.
- `hover/` — Microsoft Hover! from the Windows 95 CD-ROM (`\FUNSTUFF\HOVER`).
  3D hovercraft capture-the-flag game.
- `3d-maze/` — Microsoft OpenGL 3D Maze Screen Saver (`ssmaze.scr`) from
  Windows 95 OSR2 / Windows 98.
- `winamp/in_midi.dll` — Winamp 2.91's MIDI input plug-in ("Nullsoft MIDI
  player 3.01"), added to the upstream catalog's Winamp install by
  `WINE_LOCAL_EXTRA_FILES` (the asset host ships only `in_mp3.dll`). Extracted
  from Nullsoft's own full installer, archived at
  `https://web.archive.org/web/20030418193152id_/http://download.nullsoft.com:80/winamp/client/winamp291_full.exe`
  (sha256 `c2db592a3d3100b43cf1c3cf75d745cf3f648a82f5f0c8db5ea746f778716471`).
  The DLL's sha256 is
  `f980028918351425dc17ccebc315e0191dab8c6370de7946785ab2580b689bd4`. The
  same installer's `winamp.exe` and `in_mp3.dll` are byte-identical to the
  catalog's, so the plug-in matches the Winamp it runs in.
