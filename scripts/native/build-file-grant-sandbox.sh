#!/usr/bin/env bash
# Build a signed, sandboxed AppKit receiver around Yore's production drop code.
# Usage: YORE_FILE_GRANT_SIGNING_IDENTITY='Apple Development: ...' bash scripts/native/build-file-grant-sandbox.sh
set -euo pipefail

if [[ -z "${YORE_FILE_GRANT_SIGNING_IDENTITY:-}" ]]; then
  echo 'Set YORE_FILE_GRANT_SIGNING_IDENTITY to a local code-signing identity.' >&2
  exit 2
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
case "$repo_root" in
  *$'\n'*) echo 'Repository path must not contain a newline.' >&2; exit 2 ;;
esac
scratch_root="${TMPDIR:-/private/tmp}"
output_root="$(mktemp -d "${scratch_root%/}/yore-file-grant.XXXXXX")"
bundle="$output_root/YoreSandboxGrantProbe.app"
mkdir -p "$bundle/Contents/MacOS"

cat > "$bundle/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>org.yore.sandbox-grant-probe</string>
  <key>CFBundleName</key><string>Yore Sandbox Grant Probe</string>
  <key>CFBundleExecutable</key><string>YoreSandboxGrantProbe</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
PLIST

rust_target="$output_root/yore-native-target"
CARGO_TARGET_DIR="$rust_target" MACOSX_DEPLOYMENT_TARGET=14.0 \
  cargo build --release --locked \
  --manifest-path "$repo_root/sdk/platform/native/yore-native/Cargo.toml" \
  --no-default-features --features macos

clang++ -std=c++17 -fobjc-arc -fblocks \
  -framework AppKit -framework PDFKit -framework UniformTypeIdentifiers \
  -I "$repo_root/sdk/platform/native/skia" \
  "$repo_root/scripts/native/file-grant-sandbox.mm" \
  "$rust_target/release/libyore_native.a" \
  -o "$bundle/Contents/MacOS/YoreSandboxGrantProbe"

codesign --force --options runtime \
  --entitlements "$repo_root/scripts/native/file-grant-sandbox.entitlements.plist" \
  --sign "$YORE_FILE_GRANT_SIGNING_IDENTITY" "$bundle"
codesign --verify --deep --strict "$bundle"

# Distinctive bytes make a truncated, transformed or empty copy obvious.
source_file="$output_root/grant-é.bin"
printf '\000\001\377\200\000' > "$source_file"

printf 'BUNDLE=%s\nSOURCE=%s\n' "$bundle" "$source_file"
printf 'RUN_COMMAND='
printf '%q ' "$bundle/Contents/MacOS/YoreSandboxGrantProbe" "$source_file"
printf '\nDrag SOURCE from Finder into the visible probe window.\n'
printf 'Expected log: SOURCE_READABLE_BEFORE 0, EVENT kind=27, COPIED name=grant-é.bin size=5 exact=1.\n'
