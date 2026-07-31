# wine-demos

Local Windows programs for the Wine catalog that are not hosted on the
upstream wine-assembly demo site. Each subdirectory is one program;
`js/apps/wine/catalog-local.ts` points at them via `localBase`.

- `putty/` — PuTTY 0.60 (MIT). Config dialog exercised under Wine Assembly.
- `mirc/` — mIRC 4.1 (shareware). IRC client; default server seeds Buzz
  (`irc.buzz.internal:6667`).
- `winhlp32/` — Microsoft WinHelp viewer (`winhlp32.exe`) from Windows 98 SE.
  Used when Filer opens a `.hlp` file under wine-assembly.
