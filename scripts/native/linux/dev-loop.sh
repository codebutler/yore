#!/bin/bash
# The edit loop against a running guest (run-vm.sh): rebuilds the native
# library when asked, bundles the named apps, and installs them there. A bundle
# is run in place of the app compiled into yore.aot, until build.sh is run.
#   dev-loop.sh [--ffi] [--desktop] [<app> …]
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
ffi=0; [ "${1:-}" = --ffi ] && { ffi=1; shift; }
desktop=0; [ "${1:-}" = --desktop ] && { desktop=1; shift; }
docker run --rm --cpus "${CPUS:-6}" -v yore-linux-build:/b -v "$here":/src:ro -e JOBS=6 yore-linux-build:latest bash -c '
  set -eo pipefail
  if [ "$1" = 1 ]; then
    scripts/native/linux/build-natives.sh ffi 2>&1 | grep -E "^(error|warning: unused)|-->|^\s+\||undefined" || true
    [ "${PIPESTATUS[0]}" = 0 ]
    # What is compiled runs only on the Bun that compiled it.
    [ ! -e /b/stage/usr/lib/yore/yore.aot ] || YORE_LINUX_BUN="$(vendor/bun/build-linux.sh)"
    export YORE_LINUX_BUN
    scripts/native/linux/stage-natives.sh /b/stage > /dev/null
  fi
  [ "$2" = 0 ] || /b/bun/bun scripts/native/linux/build-desktop.ts --out /b/stage
  shift 2
  [ $# = 0 ] || /b/bun/bun scripts/native/linux/build-apps.ts --out /b/stage --library /b/native/lib/libyore-skia.so "$@" 2>&1 | grep -E "^\[linux|rror"
' _ "$ffi" "$desktop" "$@"
"$here/scripts/native/linux/vm-ssh.sh" --sync
