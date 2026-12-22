#!/bin/bash
# The Linux desktop, built, packaged and run with no screen, in a container:
#   check-desktop.sh [<folder for the pictures and logs>]
# scripts/e2e/linux-desktop.ts says what is held.
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
out="$(mkdir -p "${1:-$here/linux-desktop-check}" && cd "${1:-$here/linux-desktop-check}" && pwd)"
chmod 777 "$out"
"$here/scripts/native/linux/build.sh"
# In a container that is thrown away, the tree goes where a package puts it.
docker run --rm -v yore-linux-build:/b:ro -v "$here":/src:ro -v "$out":/out -w /src \
  yore-linux-build:latest bash -euo pipefail -c '
  cp -a /b/stage/. /
  useradd -m yore
  su yore -c "cd /src && /b/bun/bun scripts/e2e/linux-desktop.ts --out /out"'
