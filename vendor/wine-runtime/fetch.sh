#!/usr/bin/env bash
# Fetch the Visual C++ 6.0 (MFC 4.2) usermode runtime DLLs and vendor them here.
#
# These are the classic Win9x/NT4-era runtime libraries that berrry-wine apps
# (mspaint, wordpad, and other MFC/VB6 programs) import but the interpreter does
# not implement natively — it implements the Win32 *core* (kernel32/user32/…),
# not the shipped C/C++/MFC runtime. See apps/berrrywine/worker/guest-main.ts
# (NEEDS_DLL_FILE + the bundled-runtime fallback).
#
# Source + recipe are winetricks' `vcrun6` verb, verbatim: download Microsoft's
# own redistributable self-extractor (pinned sha256), unwrap the inner
# vcredist.exe, and cabextract the DLLs. No Wine required — cabextract handles
# both layers. Re-run this to regenerate; do NOT hand-edit the .dll artifacts.
#
# Requires: curl, cabextract  (apt-get install cabextract)
set -euo pipefail

cd "$(dirname "$0")"

URL="https://download.microsoft.com/download/vc60pro/Update/2/W9XNT4/EN-US/VC6RedistSetup_deu.exe"
SHA256="c2eb91d9c4448d50e46a32fecbcc3b418706d002beab9b5f4981de552098cee7"

# The vcrun6 usermode set the interpreter can actually load (pure user-mode,
# depending only on the implemented Win32 core / each other). GPU/COM-heavy or
# DirectX DLLs are deliberately excluded — they won't run in the interpreter.
DLLS=(mfc42.dll mfc42u.dll msvcp60.dll msvcrt.dll msvcirt.dll oleaut32.dll olepro32.dll comcat.dll asycfilt.dll)

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "→ downloading VC6 redistributable from Microsoft…"
curl -fsSL "$URL" -o "$tmp/VC6RedistSetup.exe"

echo "→ verifying sha256…"
echo "$SHA256  $tmp/VC6RedistSetup.exe" | sha256sum -c -

echo "→ unwrapping inner vcredist.exe…"
cabextract -q -d "$tmp" -F vcredist.exe "$tmp/VC6RedistSetup.exe"

echo "→ extracting DLLs…"
cabextract -q -d "$tmp" -F 'mfc42*.dll' "$tmp/vcredist.exe"
for d in "${DLLS[@]}"; do
  cabextract -q -d "$tmp" -F "$d" "$tmp/vcredist.exe" || true
done

for d in "${DLLS[@]}"; do
  if [ -f "$tmp/$d" ]; then
    cp "$tmp/$d" "./$d"
    echo "   vendored $d ($(stat -c %s "$tmp/$d") bytes)"
  else
    echo "   WARNING: $d not found in redist" >&2
  fi
done

echo "✓ done — $(ls -1 ./*.dll | wc -l) DLLs vendored in $(pwd)"
