#!/bin/bash
# Wrap an iOS executable (a Bun --aot build) in a signed .app bundle.
#
# usage: make-ios-app.sh <executable> <bundle id> <out.app> <simulator|device> [signing identity] [profile]
#   simulator: ad-hoc signature.
#   device:    the identity ("Apple Development: …") and its provisioning profile are required.
set -euo pipefail
exe="$1" id="$2" app="$3" kind="$4" identity="${5:-}" profile="${6:-}"
name="$(basename "${app%.app}")"
case "$kind" in
  simulator) platform=iPhoneSimulator ;;
  device) platform=iPhoneOS ;;
  *) echo "kind is simulator or device" >&2; exit 1 ;;
esac
rm -rf "$app"
mkdir -p "$app"
cp "$exe" "$app/$name"
minos="$(otool -l "$exe" | awk '/LC_BUILD_VERSION/{f=1} f&&/minos/{print $2; exit}')"
cat >"$app/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>$name</string>
  <key>CFBundleIdentifier</key><string>$id</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleSupportedPlatforms</key><array><string>$platform</string></array>
  <key>LSRequiresIPhoneOS</key><true/>
  <key>MinimumOSVersion</key><string>$minos</string>
  <key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
  <key>UILaunchScreen</key><dict/>
</dict>
</plist>
PLIST
plutil -lint "$app/Info.plist" >/dev/null
if [[ "$kind" == simulator ]]; then
  codesign --force --sign - --timestamp=none "$app"
else
  [[ -n "$identity" && -n "$profile" ]] || { echo "device signing needs an identity and a provisioning profile" >&2; exit 1; }
  cp "$profile" "$app/embedded.mobileprovision"
  ents="$(mktemp -t bi-ents).plist"
  security cms -D -i "$profile" | plutil -extract Entitlements xml1 -o "$ents" -
  codesign --force --sign "$identity" --entitlements "$ents" --timestamp=none "$app"
fi
codesign --verify --strict "$app"
echo "$app"
