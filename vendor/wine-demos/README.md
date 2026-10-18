# wine-demos

Local Windows programs for the Wine catalog that are not hosted on the
upstream wine-assembly demo site. Each subdirectory is one program;
`js/apps/wine/catalog-local.ts` points at them via `localBase`.

- `putty/` — PuTTY 0.60 (MIT). Config dialog exercised under Wine Assembly.
- `mirc/` — mIRC 6.35 (shareware). IRC client; default server seeds Buzz
  (`irc.buzz.internal:6667`). Last Win9x-capable release.
- `aim/` — AOL Instant Messenger 4.8.2616. OSCAR client for the Buzz proxy
  on port 5190.
- `miranda/` — original Miranda IM 0.7.12 ANSI. AIM and IRC profiles point to
  the Buzz proxies.
- `winhlp32/` — Microsoft WinHelp viewer (`winhlp32.exe`) from Windows 98 SE.
  Used when Filer opens a `.hlp` file under wine-assembly.
