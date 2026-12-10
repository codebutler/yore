#!/usr/bin/env bash
# Rebuild the browser runtime. See README.md for host prerequisites.
set -euo pipefail
dest=$(cd "$(dirname "$0")" && pwd -P)
UNKERNEL_REF=f16000f0e259ff31a7f08c4126c7c2b042dbfbbb
WLAND_REF=002383796c74597894915157484431dd4afdf1f0
work=${BUILD_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/unkernel.XXXXXX")}
mkdir -p "$work"
cd -P "$work"
work=$PWD
echo "Build directory: $work"

checkout() {
  local repo=$1 ref=$2
  if [[ -e "$repo" ]]; then
    echo "Checkout already exists: $work/$repo" >&2
    return 1
  fi
  git init -q "$repo"
  git -C "$repo" fetch --depth 1 "https://github.com/codebutler/$repo.git" "$ref"
  git -C "$repo" checkout -q --detach FETCH_HEAD
}

fetch() {
  checkout unkernel "${UNKERNEL_REF}"
  checkout wland "${WLAND_REF}"
}

verify_checkout() {
  test "$(git -C "$1" rev-parse HEAD)" = "$2"
  git -C "$1" diff --quiet HEAD --
}

native() (
  cd unkernel
  kernel/build.sh toolchain
  kernel/build.sh binaryen
  zig build -Dkwemu-jit=true
  KW_SMP=0 kernel/build.sh kernel
  kernel/build.sh datadisk
  KW_SMP=0 KW_RELEASE=1 kernel/build.sh base
  gl/wasm/build.sh all
  vk/naga/build.sh
)

package() {
  (
    cd unkernel
    test -s vendor/build/vk/kwvk-naga.wasm
    pnpm install --frozen-lockfile
    pnpm run build
  )
  (
    cd wland
    zig build -Dtarget=aarch64-linux-musl
    bun build lib/engine.ts lib/link-stream.ts --outdir=dist --target=browser '--entry-naming=[name].mjs'
    cp lib/wland.wasm dist/
  )
  local stage abi sdk_version wland_version
  stage=$(mktemp -d "$work/package.XXXXXX")
  mkdir -p "$stage/dist/_chunks" "$stage/wland"
  cp unkernel/dist/{web.mjs,web.d.mts,unkernel.wasm,virgl.mjs,virgl.wasm,kwvk-naga.wasm} "$stage/dist/"
  # Collect the browser entry's static and dynamic imports and its type graph.
  python3 - "$stage/dist" <<'PY'
from pathlib import Path
import re, shutil, sys
src, dest = Path('unkernel/dist'), Path(sys.argv[1])
pending = [Path('web.mjs'), Path('web.d.mts')]
seen = set()
while pending:
    name = pending.pop()
    if name in seen:
        continue
    seen.add(name)
    code = (src / name).read_text()
    for spec in re.findall(r"""(?:from\s*|import\s*\(?\s*)["'](\.[./][^"'\\]+)["']""", code):
        child = ((src / name.parent / spec).resolve()).relative_to(src.resolve())
        if name.name.endswith('.d.mts') and child.name.endswith('.mjs'):
            child = child.with_suffix('.d.mts')
        (dest / child.parent).mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src / child, dest / child)
        pending.append(child)
PY
  cp wland/dist/{engine.mjs,link-stream.mjs,wland.wasm} "$stage/wland/"
  cp unkernel/{LICENSE,LICENSE-MIT,THIRD-PARTY.md} "$stage/"
  cp wland/LICENSE "$stage/wland/"
  cp unkernel/vendor/src/virglrenderer-wasm/COPYING "$stage/LICENSE-virglrenderer"
  abi=$(cd unkernel && node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import { kernelInfo } from './kernel/tools/bundle.mjs';
const bytes = readFileSync('dist/unkernel.wasm');
const { abi } = kernelInfo(bytes);
const expected = readFileSync('include/kw_emu.h', 'utf8').match(/^#define KW_ABI_VERSION (\d+)$/m)[1];
if (abi !== Number(expected)) throw Error('Kernel ABI disagrees with kw_emu.h');
const mod = new WebAssembly.Module(bytes);
for (const name of ['unkernel.initrd', 'unkernel.datadisk']) {
  if (!WebAssembly.Module.customSections(mod, name)[0]?.byteLength) throw Error('Missing ' + name);
}
console.log(abi);
JS
)
  sdk_version=$(node -p "require('./unkernel/package.json').version")
  wland_version=$(node -p "require('./wland/package.json').version")
  (
    cd "$stage"
    chmod 644 dist/*.wasm wland/*.wasm
    cat >abi.ts <<TEXT
// Single runtime source of truth for the vendored unkernel kernel ABI.
// Written by vendor/unkernel/build.sh and pinned against vendor/unkernel/SOURCE.md by pin.test.ts.
export const KERNEL_ABI = $abi;
TEXT
    cat >SOURCE.md <<TEXT
# Vendored browser runtime

Built from https://github.com/codebutler/unkernel (SDK $sdk_version) and https://github.com/codebutler/wland ($wland_version) with the commits below. See README.md for rebuild instructions.

\`\`\`text
UNKERNEL_REF=$UNKERNEL_REF
WLAND_REF=$WLAND_REF
KERNEL_ABI=$abi
\`\`\`

Linux is GPL-2.0-only. The unkernel drivers, emulator, base layer and renderer glue are GPL-2.0-or-later. The SDK and virglrenderer are MIT. The wland compositor is MPL-2.0 and its JavaScript library is MIT. See LICENSE, LICENSE-MIT, LICENSE-virglrenderer, wland/LICENSE and THIRD-PARTY.md for the component notices, including the guest Vulkan translator and BusyBox.

## Runtime and declaration files (SHA-256)

\`\`\`text
TEXT
    find dist wland -type f ! -name LICENSE | LC_ALL=C sort | xargs shasum -a 256 >>SOURCE.md
    echo '```' >>SOURCE.md
  )
  # Publish only after both builds and all input checks succeed.
  for dir in dist wland; do
    rm -rf "$dest/$dir"
    mv "$stage/$dir" "$dest/$dir"
  done
  cp "$stage"/{abi.ts,SOURCE.md,LICENSE,LICENSE-MIT,LICENSE-virglrenderer,THIRD-PARTY.md} "$dest/"
}

case "${1:-all}" in
  fetch) fetch ;;
  package) verify_checkout unkernel "$UNKERNEL_REF"; verify_checkout wland "$WLAND_REF"; package ;;
  all) fetch; native; package ;;
  *) echo "usage: $0 [all|fetch|package]" >&2; exit 2 ;;
esac
