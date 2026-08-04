#!/usr/bin/env bash
# Rebuild lhwrap.dll (MSVC-mangled TTS no-op stub) for Comic Chat.
set -euo pipefail
cd "$(dirname "$0")/.."
i686-w64-mingw32-gcc -shared -o lhwrap.dll src/lhwrap.c src/lhwrap.def \
  -nostdlib -lkernel32 -e _DllMain@12 -s -Wl,--kill-at
sha256sum chat.exe lhwrap.dll > SHA256SUMS.txt
