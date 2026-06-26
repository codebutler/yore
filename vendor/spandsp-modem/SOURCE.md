# vendor/spandsp-modem

A real V.34 software modem (the **spandsp** DSP stack — the modem/fax library
used by Asterisk and FreeSWITCH) compiled to WebAssembly, used to synthesize
the dial-up connection sounds in `js/network/sounds.js` (issue #104).

This is **not** a recording and **not** a hand-tuned approximation. It runs the
actual ITU-T V.8 + V.34 transmit/receive code: ANSam answer tone, the real V.8
CM/JM capability negotiation over a V.21 FSK channel, the V.34 line-probe
signal, equalizer training, and a scrambled QAM data carrier — generated
dynamically in the browser. The waveform is bit-for-bit the same modulation a
real 33.6k modem emits; only the negotiated data is synthetic.

## Provenance

- **Upstream:** spandsp 3.0.0 — https://github.com/freeswitch/spandsp
  (`AC_INIT([spandsp],[3.0.0])`; built from the `master` line, 2026-06-26).
- **License:** GNU Lesser General Public License v2.1 (`COPYING` in upstream).
  We link a curated subset of its objects and ship the resulting `.wasm`; the
  upstream source is fetched by `build.sh` and is publicly available.
- **Toolchain:** emscripten (emcc 6.0.x), `wasm32`.

## What's here

- `spandsp-modem.mjs` / `spandsp-modem.wasm` — the built ES module + wasm
  (MODULARIZE, `EXPORT_NAME=createModemModule`, `ENVIRONMENT=web,worker`).
- `src/wasm_modem.c` — our thin entry wrapper. Two exports:
  - `render_dial(out_len*) → float*` — DTMF touch-tones of 867-5309.
  - `render_handshake(seed, rounds, seg_ms, out_len*) → float*` — ANSam → V.8
    → V.34 (probe + training + carrier). `rounds > 1` triggers real
    `v34_restart` renegotiations (each = another probe ladder + carrier — the
    audible "back-and-forth"). `seg_ms` is the carrier length per round.
    `seed` varies the scrambled carrier per connect.
  - Both return mono float32 @ 8 kHz (telephone bandwidth). Free with
    `free_buf(ptr)`.
- `build.sh` — reproducible rebuild. **Rebuild, never hand-edit, the artifacts.**

## Rebuilding

```sh
source /path/to/emsdk/emsdk_env.sh        # emscripten on PATH
sudo apt-get install -y libtiff-dev        # spandsp ./configure gate only
./build.sh                                 # writes spandsp-modem.{mjs,wasm}
```

## Why the non-obvious build steps (see build.sh)

- **`--enable-v34`** — V.34 is an experimental, off-by-default spandsp feature.
  Enabling it both compiles `v34tx.c`/`v34rx.c` and runs the `make_v34_*`
  generators that emit the real V.34 tables (RRC filters, probe signals,
  convolutional coders, constellation maps).
- **SIMD disabled in `config.h`** — spandsp's autoconf enables x86 SSE/MMX
  intrinsics, which don't exist on `wasm32`; we `#undef` them so the scalar
  paths compile.
- **Fax-free umbrella (`spandsp_modem.h`)** — `spandsp.h` includes `<tiffio.h>`
  for its fax code, which we neither need nor can satisfy under wasm. We strip
  that one include and compile only the modem object set.
- **`-Wno-incompatible-pointer-types`** — spandsp's V.34 has a couple of loose
  table-pointer casts that gcc warns on and clang errors on; the layouts match
  in memory (gcc builds + runs it fine).
- A one-line `git apply` is *not* used — every change is a mechanical `sed`/flag
  in `build.sh`, so a fresh spandsp checkout rebuilds cleanly.

## Driving it (host side)

`js/network/modem-worker.js` loads this module in a Web Worker (so the ~0.9 s
render never janks the main thread), renders the dial + handshake buffers, and
posts the `Float32Array`s back; `js/network/sounds.js` plays them through the
desktop master gain. The worker sets emscripten's `print`/`printErr` to no-ops
to swallow spandsp's stray V.34 debug logging.
