#!/usr/bin/env bash
# Source-only WASI CLI build. See README.md; never fetch an npm/prebuilt binary.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VIU_REF="fede0cd794346676ae748322c6f36a907b1497a3"
VIUER_REF="b25fd0a7529b5a8be8dce09713d14c50a2d5f4c9"
RUST_VERSION="1.98.0"
export PATH="$HOME/.cargo/bin:$PATH"
command -v rustup >/dev/null || { echo "Install rustup first" >&2; exit 1; }
command -v python3 >/dev/null
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
rustup toolchain install "$RUST_VERSION" --profile minimal --target wasm32-wasip1
# Fetch only the maintained downstream; original upstream is provenance.
git clone --quiet https://github.com/codebutler/viu.git "$WORK/viu"
git -C "$WORK/viu" checkout --quiet "$VIU_REF"
# Cargo.lock and the manifest must agree with the reviewed renderer pin.
python3 - "$WORK/viu" "$VIUER_REF" <<'PY'
import pathlib, sys, tomllib
root, ref = pathlib.Path(sys.argv[1]), sys.argv[2]
manifest = tomllib.loads((root / 'Cargo.toml').read_text())
assert manifest['patch']['crates-io']['viuer']['rev'] == ref
lock = tomllib.loads((root / 'Cargo.lock').read_text())
assert next(p for p in lock['package'] if p['name'] == 'viuer')['source'].endswith('#' + ref)
PY
export CARGO_TARGET_DIR="$WORK/target"
export RUSTFLAGS="--remap-path-prefix=$WORK=/build --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
cargo +"$RUST_VERSION" build --manifest-path "$WORK/viu/Cargo.toml" --locked --release --target wasm32-wasip1
cp "$WORK/target/wasm32-wasip1/release/viu.wasm" "$HERE/viu.wasm"
printf '["viu"]\n' > "$HERE/applets.json"
cp "$WORK/viu/LICENSE-MIT" "$HERE/LICENSE"
# Include notices for the target dependency graph, including compiled decoders.
cargo +"$RUST_VERSION" metadata --manifest-path "$WORK/viu/Cargo.toml" --locked --format-version 1 --filter-platform wasm32-wasip1 > "$WORK/metadata.json"
cargo +"$RUST_VERSION" tree --manifest-path "$WORK/viu/Cargo.toml" --locked --target wasm32-wasip1 -e normal,build --prefix none --format '{p}' > "$WORK/dependencies.txt"
python3 "$HERE/notices.py" "$WORK/metadata.json" "$WORK/dependencies.txt" "$HERE/THIRD-PARTY-LICENSES.txt"
node - "$HERE/viu.wasm" <<'JS'
const fs = require('node:fs');
const module_ = new WebAssembly.Module(fs.readFileSync(process.argv[2]));
const bad = WebAssembly.Module.imports(module_).filter(i => i.module !== 'wasi_snapshot_preview1');
if (bad.length) throw new Error(`Unexpected imports: ${JSON.stringify(bad)}`);
JS
SHA="$(shasum -a 256 "$HERE/viu.wasm" | cut -d ' ' -f1)"
cat > "$HERE/SOURCE.md" <<META
# viu — generated source provenance

Rebuild with \`bash vendor/viu/build.sh\`; do not edit this generated file.

- CLI: [codebutler/viu](https://github.com/codebutler/viu/tree/$VIU_REF), exact commit \`$VIU_REF\`.
- Original CLI: [atanunq/viu](https://github.com/atanunq/viu), version 1.6.1, base \`5733be5f8b18c54495123725e7f13cc5ec23ee68\`.
- Renderer: [codebutler/viuer](https://github.com/codebutler/viuer/tree/$VIUER_REF), exact commit \`$VIUER_REF\`.
- Original renderer: [atanunq/viuer](https://github.com/atanunq/viuer), version 0.11.0, base \`ed329e5c01d0aa0f65eae25fdb34e8cb87e5eac5\`.
- Toolchain: Rust \`$RUST_VERSION\`, \`wasm32-wasip1\`, release profile, committed Cargo.lock.
- Artifact SHA-256: \`$SHA\`.
- License: viu/viuer MIT; dependency notices in \`THIRD-PARTY-LICENSES.txt\`.

The generic WASI source port uses environment-based terminal capabilities,
standard ANSI cursor commands, direct Kitty transfers, and PWD initialization.
Native builds retain their original terminal and signal handling. No GLib,
ImageMagick, npm package, or application-specific WASM imports are required.

See [README.md](README.md) for usage, limits, and the fork-first update procedure.
META
printf 'Built viu.wasm: %s bytes\n' "$(wc -c < "$HERE/viu.wasm")"
