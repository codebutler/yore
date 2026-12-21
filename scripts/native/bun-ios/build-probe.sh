#!/bin/bash
# Phase 1 of Bun on iOS: build the probe as an --aot executable for the iOS Simulator (or a device),
# wrap it in a signed .app, install it and print its console.
#
# usage: build-probe.sh <simulator|device> <out dir>
# environment:
#   BUN_IOS_SRC      codebutler/bun checkout on bun-ios, built with --profile=ios-simulator (or ios)
#   BUN_IOS_BUILD    its build directory (default: $BUN_IOS_SRC/build/release-ios-simulator, or release-ios)
#   BUN_AOT          a macOS Bun of the same revision (the AoT compiler); for a device, one built from
#                    bun-ios, whose Mach-O writer knows LC_ENCRYPTION_INFO_64
#   SIM_DEVICE       Simulator UDID (simulator only)
#   IOS_IDENTITY / IOS_PROFILE   signing identity and provisioning profile (device only)
set -euo pipefail
kind="$1" out="$2"
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
case "$kind" in
  simulator) sdk=iphonesimulator triple=arm64-apple-ios18.0-simulator profile=ios-simulator ;;
  device) sdk=iphoneos triple=arm64-apple-ios18.0 profile=ios ;;
  *) echo "kind is simulator or device" >&2; exit 1 ;;
esac
build="${BUN_IOS_BUILD:-$BUN_IOS_SRC/build/release-$profile}"
# Xcode 27.3's `xcrun simctl` wrapper can stall in -runFirstLaunch; CoreSimulator's own simctl does not.
simctl=/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/bin/simctl

# 1. The static C library bun:ffi reaches through dlopen(process.execPath).
clang -c -O2 --target="$triple" -isysroot "$(xcrun --sdk "$sdk" --show-sdk-path)" "$here/tiny.c" -o "$out/tiny.o"
rm -f "$out/libbi_tiny.a" && ar rcs "$out/libbi_tiny.a" "$out/tiny.o"

# 2. The template: the iOS Bun relinked with it.
"$here/relink-ios-template.sh" "$BUN_IOS_SRC" "$profile" "$build" "$out/bun-template" "$here/exports.txt" "$out/libbi_tiny.a"

# 3. The program, compiled ahead of time by the macOS Bun into the iOS template.
cp "$here/probe.ts" "$out/probe.ts"
# (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
printf '\x00asm\x01\x00\x00\x00\x01\x07\x01\x60\x02\x7f\x7f\x01\x7f\x03\x02\x01\x00\x07\x07\x01\x03add\x00\x00\x0a\x09\x01\x07\x00\x20\x00\x20\x01\x6a\x0b' >"$out/add.wasm"
"$BUN_AOT" build --compile --aot --compile-executable-path="$out/bun-template" "$out/probe.ts" --outfile "$out/probe"
python3 "$here/check-ios-imports.py" "$out/probe" "$sdk"

# 4. The app.
if [[ "$kind" == simulator ]]; then
  "$here/make-ios-app.sh" "$out/probe" computer.yore.bunprobe "$out/BunProbe.app" simulator
  "$simctl" install "$SIM_DEVICE" "$out/BunProbe.app"
  "$simctl" launch --console --terminate-running-process "$SIM_DEVICE" computer.yore.bunprobe
else
  "$here/make-ios-app.sh" "$out/probe" computer.yore.bunprobe "$out/BunProbe.app" device "${IOS_IDENTITY:-}" "${IOS_PROFILE:-}"
fi
