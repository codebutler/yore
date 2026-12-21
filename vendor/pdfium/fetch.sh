#!/usr/bin/env bash
# Fetches the pinned PDFium WebAssembly build (bblanchon/pdfium-binaries'
# `pdfium-wasm.tgz`), verifies its sha256, and copies the module and its
# licenses here. See SOURCE.md. No PDFium is built from source.
#
# usage: vendor/pdfium/fetch.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

# The release: bump all three together, then re-run and update SOURCE.md.
release="chromium/8218"
url="https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F8218/pdfium-wasm.tgz"
sha256="9e28d3110d90ff6b44a9f81e0c38ee12a5eebc8bc86254653ed07ba49a1397d7"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
echo "fetching PDFium $release"
curl -fsSL "$url" -o "$work/pdfium-wasm.tgz"
got="$(shasum -a 256 "$work/pdfium-wasm.tgz" | cut -d' ' -f1)"
if [[ "$got" != "$sha256" ]]; then
  echo "sha256 mismatch: expected $sha256, got $got" >&2
  exit 1
fi
mkdir "$work/x"
tar -xzf "$work/pdfium-wasm.tgz" -C "$work/x"

# Only the module: sdk/platform/pdfium/wasm.ts is its loader, so the
# emscripten glue (lib/pdfium.js) is not vendored.
cp "$work/x/lib/pdfium.wasm" "$here/pdfium.wasm"
cp "$work/x/LICENSE" "$here/LICENSE"
cp "$work/x/VERSION" "$work/x/args.gn" "$here/"
rm -rf "$here/licenses"
cp -R "$work/x/licenses" "$here/licenses"
echo "PDFium $release: $(wc -c <"$here/pdfium.wasm" | tr -d ' ') bytes of wasm"
