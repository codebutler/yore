#!/usr/bin/env bash
# Runs a compiler with every machine path mapped to a neutral name, so that
# __FILE__ and debug info don't say where a vendored engine was built:
#
#   export EM_COMPILER_WRAPPER=<this script>
#   export PREFIX_MAPS="<dir>=<name> <dir>=<name> …"   (no spaces in a path)
#
# Emscripten puts EM_COMPILER_WRAPPER in front of every clang it runs, its own
# system libraries and ports included, which EMCC_CFLAGS does not reach. When
# two directories nest, name the outer one first: the last match wins.
set -euo pipefail
# Whatever no map names is at least not under a home folder.
flags=("-ffile-prefix-map=$HOME=~")
for map in ${PREFIX_MAPS:?}; do flags+=("-ffile-prefix-map=$map"); done
exec "$@" "${flags[@]}" -Wno-unused-command-line-argument
