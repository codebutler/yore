mIRC 6.35 (shareware) for the Wine demos catalog.

Source: OldVersion.com `mirc635.exe` (NSIS; nested payload extracted offline
with 7-Zip). Last version that still supports Windows 95/98/ME/NT 4.0.

Binary: `mirc.exe` (PE32 Win32). Companion INIs seed
`irc.buzz.internal:6667` (Buzz IRC proxy) as the default host and first
servers.ini entry. Runs portable (`portable=yes` in mirc.ini).

The seeded `[options] n2` row disables mIRC's separate Connect dialog on
startup. mIRC otherwise constructs that hidden dialog immediately after the
registration notice closes, blocking its UI thread for roughly 20 seconds in
the emulator even though the dialog is never shown.

Rebuild the browser package with:

```sh
bash vendor/wine-demos/mirc/build-package.sh
```

The package intentionally stores `mirc.exe` without compression. BoxedWine's
PE loader seeks through the executable, and stored ZIP entries use its direct
read path instead of repeatedly reinflating the file through minizip.
