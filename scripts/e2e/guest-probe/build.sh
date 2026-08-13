#!/usr/bin/env bash
# Build wineprobe.exe (32-bit Win32) for the BoxedWine guest.
#
# Needs: apt-get install gcc-mingw-w64-i686
# Output: scripts/e2e/guest-probe/dist/wineprobe.exe
#
# 32-bit because BoxedWine runs 32-bit Wine. Static libgcc so the guest doesn't
# need mingw runtime DLLs on its PATH.
set -euo pipefail
cd "$(dirname "$0")"

CC=${CC:-i686-w64-mingw32-gcc}
mkdir -p dist

"$CC" -O1 -mconsole \
  -o dist/wineprobe.exe wineprobe.c \
  -static-libgcc \
  -loleacc -lole32 -loleaut32 -luuid -luser32 -lgdi32

ls -l dist/wineprobe.exe
