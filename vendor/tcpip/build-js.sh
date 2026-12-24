#!/usr/bin/env bash
# Build the JS packages from Eric's downstream tcpip.js fork, install their
# dist directories over vendor/node_modules, and bundle vendor/tcpip/tcpip.mjs.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENDOR="$(cd "$HERE/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

TCPIP_REPO="${TCPIP_REPO:-https://github.com/codebutler/tcpip.js.git}"
TCPIP_REF="e5856599e7fcada19df63e1a707ddb6119974062"
PNPM="bunx --bun pnpm@10.33.0"
NO_BUNDLE=0

for arg in "$@"; do
  case "$arg" in
    --no-bundle) NO_BUNDLE=1 ;;
    *) echo "unknown arg: $arg" >&2; exit 2 ;;
  esac
done

echo "[tcpip-js] cloning downstream fork @ $TCPIP_REF"
git clone -q "$TCPIP_REPO" "$WORK/tcpip.js"
git -C "$WORK/tcpip.js" checkout -q "$TCPIP_REF"

if [[ ! -d "$VENDOR/node_modules/tcpip" ]]; then
  echo "[tcpip-js] installing vendor bootstrap dependencies"
  (cd "$VENDOR" && bun install --no-save)
fi

echo "[tcpip-js] installing the pinned fork workspace"
(cd "$WORK/tcpip.js" && $PNPM install --frozen-lockfile)

echo "[tcpip-js] building fork packages"
for package in @tcpip/wire @tcpip/transport @tcpip/dns @tcpip/dhcp; do
  (cd "$WORK/tcpip.js" && $PNPM --filter "$package" build)
done
(cd "$WORK/tcpip.js" && $PNPM --filter tcpip build:js)
(cd "$WORK/tcpip.js" && $PNPM --filter @tcpip/v86 build)

install_dist() {
  local source="$1"
  local destination="$2"
  [[ -d "$destination" ]] || {
    echo "[tcpip-js] missing $destination; run vendor/build.sh so bun installs dependencies" >&2
    exit 1
  }
  rm -rf "$destination/dist"
  mkdir -p "$destination/dist"
  cp -R "$source/dist/." "$destination/dist/"
}

echo "[tcpip-js] installing fork builds into vendor/node_modules"
install_dist "$WORK/tcpip.js/packages/wire" "$VENDOR/node_modules/@tcpip/wire"
install_dist "$WORK/tcpip.js/packages/transport" "$VENDOR/node_modules/@tcpip/transport"
install_dist "$WORK/tcpip.js/packages/dns" "$VENDOR/node_modules/@tcpip/dns"
install_dist "$WORK/tcpip.js/packages/dhcp" "$VENDOR/node_modules/@tcpip/dhcp"
install_dist "$WORK/tcpip.js/packages/tcpip" "$VENDOR/node_modules/tcpip"
install_dist "$WORK/tcpip.js/packages/v86" "$VENDOR/node_modules/@tcpip/v86"

if [[ "$NO_BUNDLE" -eq 0 ]]; then
  echo "[tcpip-js] bundling vendor/tcpip/tcpip.mjs"
  (cd "$VENDOR" && TCPIP_FORK_OVERLAY_READY=1 bash build.sh tcpip)
fi

echo "[tcpip-js] done"
