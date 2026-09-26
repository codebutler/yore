#!/usr/bin/env bash
# Rebuild hlpview.exe (i686 PE). Requires gcc-mingw-w64-i686.
set -euo pipefail
cd "$(dirname "$0")"
i686-w64-mingw32-gcc -Os -s -mwindows -o hlpview.exe hlpview.c -luser32
ls -la hlpview.exe
