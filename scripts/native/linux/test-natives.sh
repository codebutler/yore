#!/bin/bash
# The unit tests of yore-native's Rust, in the container that build.sh has built
# in: SDL and the crates are there. What it compiles goes with the container.
# Says how many tests ran, and of one that fails what it says. Not among them:
# those of `rtc` and `webgl`, features this does not build. With "list" it
# names the tests and runs none.
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
# (Skia itself is not linked: a test that draws belongs in a program that has it.
# What is missing is looked up when it is called, or the program would not start.)
docker run --rm -v yore-linux-build:/b -v "$here":/src:ro -w /src/sdk/platform/native/yore-native \
  -e JOBS="${JOBS:-4}" -e MODE="${1:-run}" yore-linux-build:latest bash -euo pipefail -c '
  export CARGO_HOME=/b/cargo CARGO_TARGET_DIR=/tmp/target CARGO_TERM_COLOR=never CARGO_PROFILE_DEV_DEBUG=0
  export LIBGL_ALWAYS_SOFTWARE=1
  export LIBRARY_PATH=/b/native/lib LD_LIBRARY_PATH=/b/native/lib
  export RUSTFLAGS="-L/b/native/lib -C link-arg=-lSDL3 -C link-arg=-Wl,--unresolved-symbols=ignore-all"
  RUSTFLAGS+=" -C relro-level=partial -C link-arg=-Wl,-z,lazy"
  [ "$MODE" = list ] && set -- -- --list || set --
  cargo test --quiet --locked --lib --no-default-features --features input,skia -j "$JOBS" "$@"'
