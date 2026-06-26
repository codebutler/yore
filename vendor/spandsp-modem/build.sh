#!/usr/bin/env bash
# Rebuild vendor/spandsp-modem/{spandsp-modem.mjs,spandsp-modem.wasm} from
# the real spandsp modem stack. Run from anywhere; writes artifacts next to
# this script. See SOURCE.md for provenance + why each step exists.
#
# Prerequisites (host tools — NOT vendored):
#   - emscripten SDK, activated:  source /path/to/emsdk/emsdk_env.sh
#   - autoconf, automake, libtool, pkg-config  (to ./configure spandsp)
#   - libtiff-dev  (spandsp's ./configure hard-requires it for its fax code,
#                   which we DON'T compile — it's only a configure gate)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${WORK:-/tmp/spandsp-modem-build}"
SPANDSP_REF="${SPANDSP_REF:-master}"   # spandsp 3.0.0 line; pin a commit for exact repro

command -v emcc >/dev/null || { echo "emcc not found — activate emsdk first"; exit 1; }

mkdir -p "$WORK" && cd "$WORK"
if [ ! -d spandsp ]; then
  curl -sSL "https://codeload.github.com/freeswitch/spandsp/tar.gz/refs/heads/${SPANDSP_REF}" -o spandsp.tgz
  mkdir spandsp && tar xzf spandsp.tgz -C spandsp --strip-components=1
fi
cd spandsp

# 1. Generate config.h + the V.34 tables (RRC filters, probe signals,
#    constellation maps). V.34 is gated behind --enable-v34 (it's an
#    experimental feature, off by default). The native build also compiles
#    the make_v34_* generators that emit the table headers.
if [ ! -f src/config.h ]; then
  ./autogen.sh
  ./configure --disable-shared --enable-static --enable-v34 >/dev/null
fi
make -C src -j"$(nproc)" >/dev/null 2>&1 || true   # builds tables + native objs (we only need the headers)

# 2. config.h enables x86 SSE/MMX intrinsics — fatal for wasm32. Disable them.
sed -i -E 's@^#define SPANDSP_USE_(MMX|SSE|SSE2|SSE3|SSSE3|SSE4_1|SSE4_2|SSE4A|SSE5|AVX|AVX2|FMA|NEON) 1@/* & */@' src/config.h

# 3. spandsp.h pulls <tiffio.h> (fax). Strip just that line — we include this
#    fax-free umbrella so the public modem headers keep their dependency order.
sed '/#include <tiffio.h>/d' src/spandsp.h > src/spandsp_modem.h

SRC="$WORK/spandsp/src"
DEF="-DHAVE_CONFIG_H -DSPANDSP_SUPPORT_V34=1 -Wno-incompatible-pointer-types -Wno-int-conversion"
INC="-I $SRC"
# Curated modem-only object set (no fax/tiff, no x86 SIMD files). This is the
# transitive closure of v8 + v34 + modem_connect_tones + fsk + dtmf.
FILES="v8 v34tx v34rx v34_logging modem_connect_tones fsk dtmf \
dds_float dds_int power_meter async bit_operations logging alloc \
schedule silence_gen super_tone_rx super_tone_tx tone_generate tone_detect \
vector_float vector_int complex_vector_float complex_vector_int \
godard math_fixed awgn noise queue bitstream crc"

cp "$HERE/src/wasm_modem.c" "$SRC/wasm_modem.c"

OBJ=""
for f in $FILES; do
  emcc -O2 $DEF $INC -c "$SRC/$f.c" -o "$WORK/obj_$f.o"
  OBJ="$OBJ $WORK/obj_$f.o"
done

emcc -O2 $DEF $INC "$SRC/wasm_modem.c" $OBJ -lm \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker \
  -sEXPORTED_FUNCTIONS=_render_dial,_render_handshake,_free_buf,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=getValue,HEAPF32 \
  -sALLOW_MEMORY_GROWTH=1 -sEXPORT_NAME=createModemModule \
  -o "$HERE/spandsp-modem.mjs"

echo "Built $HERE/spandsp-modem.{mjs,wasm}"
