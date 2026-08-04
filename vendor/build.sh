#!/usr/bin/env bash
# Vendor build orchestrator. One `bun install` against the shared
# vendor/package.json, then `bun build` per sub-vendor that ships
# an entry.mjs. Bundled outputs go alongside the entry; SOURCE.md
# is regenerated from the lockfile so the version pin documented in
# the repo always matches what was actually built.
#
# Per-subvendor convention:
#   vendor/<name>/entry.mjs   — checked-in re-export surface
#   vendor/<name>/<name>.mjs  — build output (checked in)
#   vendor/<name>/SOURCE.md   — generated provenance
#   vendor/<name>/LICENSE     — concatenated upstream licenses
#   vendor/<name>/build.json  — { packages: [...], expects: [...],
#                                 tsNoCheck?: bool }
#                               packages drives SOURCE.md; expects is
#                               the post-build export-symbol verifier;
#                               tsNoCheck prepends `// @ts-nocheck`
#                               to the bundled output (opt-in).
#
# Behavioral patches to upstream packages: use `bun patch <pkg>` ONLY when
# the published package ships readable (unminified) source. Edit, then
# `bun patch --commit <pkg>` to write patches/<pkg>+<ver>.patch and add
# `patchedDependencies` to package.json. Patches auto-apply on every
# `bun install` so the next vendor/build.sh run picks them up.
#
# NEVER bun-patch (or hand-edit) a minified dist blob — the diff is
# unreviewable and silently bitrots on the next upstream bump. If the
# package only publishes minified output, clone the tagged upstream
# source, patch the TypeScript/JS source, rebuild, and vendor the
# result (see vendor/tcpip/JS-PATCH.md + build-js.sh for @tcpip/dhcp,
# and vendor/tcpip/WASM-PATCH.md for the wasm analogue). Do NOT
# post-process the bundled .mjs with sed either — that loses on re-vendor.
#
# Doesn't touch sub-vendors that don't ship a build.json — vendor/doom
# (emscripten WASM build) keeps its own build script.

set -euo pipefail
VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

log() { printf '\033[1;36m[vendor]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[vendor]\033[0m %s\n' "$*" >&2; exit 1; }

command -v bun  >/dev/null || die "bun missing (install: https://bun.sh)"
command -v node >/dev/null || die "node missing"

# Optional positional args = subdirs to rebuild (default = all). Lets a
# focused vendor change rebuild only the affected bundles instead of
# re-timestamping every SOURCE.md / re-bundling every other subvendor.
ONLY_SUBDIRS=("$@")

log "installing deps from vendor/package.json"
bun install --no-save

# Each subvendor with a build.json gets bundled. build.json shape:
#   {
#     "packages": ["@mlc-ai/web-llm", "ai", ...],   // for SOURCE.md
#     "expects":  ["streamText", "webLLM", ...]      // exports to verify
#   }
for build_json in */build.json; do
  [[ -f "$build_json" ]] || continue
  subdir="$(dirname "$build_json")"
  name="$subdir"
  if [[ ${#ONLY_SUBDIRS[@]} -gt 0 ]]; then
    skip=1
    for want in "${ONLY_SUBDIRS[@]}"; do [[ "$subdir" == "$want" ]] && skip=0; done
    [[ $skip -eq 1 ]] && continue
  fi
  log "── $name ───────────────────────────────────────"

  [[ -f "$subdir/entry.mjs" ]] || die "$subdir missing entry.mjs"

  out="$subdir/$name.mjs"

  # Source-rebuilt JS overlays (readable upstream .ts patches → rebuilt dist).
  # Mirrors the tcpip.wasm pattern: bun install would otherwise give us the
  # pristine npm package, so copy our overlay over node_modules before bundling.
  # See vendor/tcpip/JS-PATCH.md. Rebuild the overlay with
  # `bash vendor/tcpip/build-js.sh --no-bundle`.
  if [[ "$subdir" == "tcpip" && -d "$subdir/dhcp-overlay" ]]; then
    dest="node_modules/@tcpip/dhcp/dist"
    [[ -d "$dest" ]] || die "tcpip dhcp overlay present but $dest missing — run bun install first"
    log "applying $subdir/dhcp-overlay → $dest (source-patched @tcpip/dhcp)"
    cp "$subdir/dhcp-overlay/"* "$dest/"
  fi

  # A subvendor may ship its own build.mjs (programmatic Bun.build) when the
  # default CLI bundle can't express its needs — e.g. y-codemirror, which keeps
  # yjs + CodeMirror core EXTERNAL (rewritten to the sibling vendor bundles) so
  # the binding shares the ONE copy of each singleton instead of inlining a
  # second. build.mjs writes $out itself and self-checks its remaining (relative)
  # imports, so the bare-specifier grep below — which would false-fail on those
  # legit relative sibling imports — is skipped for it.
  if [[ -f "$subdir/build.mjs" ]]; then
    log "custom build via $subdir/build.mjs → $out"
    ( cd "$subdir" && bun run build.mjs )
  else
    log "bundling $subdir/entry.mjs → $out"
    # --define folds out `process.env.NODE_ENV !== 'production'` dev-mode
    # guards that some packages (tanstack-table, react-style libs) ship.
    # Browser has no `process` global; without this the bundled code
    # would throw ReferenceError at runtime.
    # DEBUG_SAM gates sam-js's reciter/parser console.log tracing. It's
    # never set in the browser, so without folding it out the bundled
    # `process.env.DEBUG_SAM` reference would ReferenceError (no `process`
    # global) and the un-eliminated branch would also spam the console.
    # Harmless no-op define for every other subvendor.
    bun build "$subdir/entry.mjs" \
      --target=browser \
      --format=esm \
      --outfile="$out" \
      --minify-whitespace \
      --define "process.env.NODE_ENV='production'" \
      --define "process.env.DEBUG_SAM='false'"

    if grep -qE '^import\s' "$out"; then
      log "stray bare-specifier imports remain:"
      grep -nE '^import\s' "$out" >&2
      die "$out is not self-contained"
    fi
  fi

  # Per-subvendor opt-in: prepend `// @ts-nocheck` to the bundled output.
  # `vendor/**` is in jsconfig.json's exclude, but tsc still walks files
  # reached via static imports from `js/`. For most bundles inference is
  # fine (web-llm checks clean), but minified output from packages with
  # JSDoc quirks tsc rejects (trystero's @noble/secp256k1, etc.) trips
  # checkJs. Set `"tsNoCheck": true` in build.json to suppress.
  if node -e "process.exit(require('./$build_json').tsNoCheck ? 0 : 1)"; then
    log "prepending // @ts-nocheck (build.json opted in)"
    { printf '// @ts-nocheck\n'; cat "$out"; } > "$out.tmp" && mv "$out.tmp" "$out"
  fi

  # Verify expected exports appear in the bundle. Static grep over the
  # minified output is good enough — dynamic-import-via-Node tries to
  # evaluate Emscripten env-detection branches that assume a browser
  # context and breaks on missing node:url polyfill bits, which never
  # actually run at browser runtime.
  log "verifying exports"
  for sym in $(node -e "console.log(require('./$build_json').expects.join(' '))"); do
    if ! grep -qE "(^|[,{ ])${sym}\\b" "$out"; then
      die "$out missing export: $sym"
    fi
  done

  # tcpip: the dhcp-overlay INFORM handler must survive the bundle. A
  # re-vendor that somehow skipped the overlay would silently regress to
  # throwing on DHCPINFORM (Windows guests).
  #
  # Also bind Stack.disableRouterAdvertisements → wasm `pc_ra_disable`
  # (settings-network RA toggle; see vendor/tcpip/WASM-PATCH.md §0007).
  # Not a behavioral patch of upstream JS — a one-line binding to our wasm
  # export. Re-applied here so a plain `vendor/build.sh tcpip` can't drop it.
  if [[ "$subdir" == "tcpip" ]]; then
    if ! grep -q 'case"INFORM"' "$out"; then
      die "$out missing DHCP INFORM handler — re-run: bash vendor/tcpip/build-js.sh"
    fi
    if ! grep -q 'disableRouterAdvertisements' "$out"; then
      python3 - "$out" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
t = p.read_text()
old = "this.#t=Number(setInterval(()=>{n.exports.process_queued_packets(),n.exports.process_timeouts()},100))"
new = old + ";this.disableRouterAdvertisements=()=>{try{n.exports.pc_ra_disable()}catch{}}"
if old not in t:
    sys.exit("tcpip.mjs: RA-disable anchor not found — Stack.#d shape changed?")
p.write_text(t.replace(old, new, 1))
PY
      log "bound Stack.disableRouterAdvertisements → pc_ra_disable"
    fi
    if ! grep -q 'disableRouterAdvertisements' "$out"; then
      die "$out missing disableRouterAdvertisements — RA toggle binding failed"
    fi
    # Bind Stack.setLan6Prefix → wasm `pc_set_lan6_prefix` (keyed LAN /64,
    # see vendor/tcpip/WASM-PATCH.md §0008). 16 address bytes → four u32
    # ip6_addr words: little-endian reads of the big-endian byte sequence,
    # so the wasm's little-endian store reproduces the bytes verbatim.
    if ! grep -q 'setLan6Prefix' "$out"; then
      python3 - "$out" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
t = p.read_text()
old = "this.disableRouterAdvertisements=()=>{try{n.exports.pc_ra_disable()}catch{}}"
new = old + ';this.setLan6Prefix=(b)=>{if(!(b instanceof Uint8Array)||b.length!==16)throw new Error("setLan6Prefix expects Uint8Array(16)");const d=new DataView(b.buffer,b.byteOffset,16);try{n.exports.pc_set_lan6_prefix(d.getUint32(0,!0),d.getUint32(4,!0),d.getUint32(8,!0),d.getUint32(12,!0))}catch{}}'
if old not in t:
    sys.exit("tcpip.mjs: setLan6Prefix anchor (RA-disable binding) not found")
p.write_text(t.replace(old, new, 1))
PY
      log "bound Stack.setLan6Prefix → pc_set_lan6_prefix"
    fi
    if ! grep -q 'setLan6Prefix' "$out"; then
      die "$out missing setLan6Prefix — LAN prefix binding failed"
    fi
  fi

  # Optional "copy": prebuilt assets pulled verbatim from node_modules
  # that ship self-contained and don't go through entry.mjs — e.g.
  # pdf.js's worker bundle, WASM decoders, and font/ICC data dirs. Each
  # ["src","dest"] is src relative to node_modules/, dest relative to
  # the subvendor dir. cp -R handles both single files and whole dirs.
  copy_pairs="$(node -e "const c=require('./$build_json').copy||[]; console.log(c.map(p=>p.join('\t')).join('\n'))")"
  if [[ -n "$copy_pairs" ]]; then
    while IFS=$'\t' read -r src dest; do
      [[ -n "$src" ]] || continue
      [[ -e "node_modules/$src" ]] || die "copy source missing: node_modules/$src"
      mkdir -p "$(dirname "$subdir/$dest")"
      rm -rf "$subdir/$dest"
      cp -R "node_modules/$src" "$subdir/$dest"
      log "copied $src → $name/$dest"
    done <<< "$copy_pairs"
  fi

  log "writing SOURCE.md + LICENSE"
  node -e "
    const fs = require('fs');
    const cfg = require('./$build_json');
    const lock = JSON.parse(fs.readFileSync('./package.json'));
    const rows = cfg.packages.map(p => {
      const v = lock.dependencies?.[p] ?? '(unpinned)';
      return \`| \\\`\${p}\\\` | \${v} |\`;
    }).join('\n');
    const sourceMd = \`# Vendored \${cfg.packages.join(', ')} — provenance

Vendored by \\\`vendor/build.sh\\\` on \${new Date().toISOString()}.

**Do not hand-edit \\\`${name}.mjs\\\` — re-run \\\`vendor/build.sh\\\`.**

| Package | Version (from vendor/package.json) |
|---|---|
\${rows}

Layout:
- \\\`entry.mjs\\\`  — re-export surface (the API our app code uses).
- \\\`${name}.mjs\\\` — bundled output, self-contained (no bare imports).
- \\\`LICENSE\\\`     — concatenated licenses from each upstream package.
- \\\`build.json\\\`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
\\\`\\\`\\\`
vendor/build.sh
\\\`\\\`\\\`
\`;
    fs.writeFileSync('$subdir/SOURCE.md', sourceMd);

    const licenses = cfg.packages.map(p => {
      const candidates = [
        \`node_modules/\${p}/LICENSE\`,
        \`node_modules/\${p}/LICENSE.md\`,
        \`node_modules/\${p}/LICENSE.txt\`,
        \`node_modules/\${p}/LICENSE-MIT\`,
        \`node_modules/\${p}/LICENSE-APACHE\`,
      ];
      // Dual-licensed packages (e.g. 'MIT OR Apache-2.0') ship per-license
      // files instead of a single LICENSE; concatenate every match so the
      // attribution stays complete and the regen is deterministic.
      const found = candidates.filter(c => fs.existsSync(c));
      const banner = '\\n'.repeat(2) + '='.repeat(64) + '\\nLicense for ' + p + '\\n' + '='.repeat(64) + '\\n\\n';
      return banner + (found.length ? found.map(c => fs.readFileSync(c, 'utf8')).join('\\n\\n') : '(no LICENSE file shipped in package)');
    }).join('');
    fs.writeFileSync('$subdir/LICENSE', licenses.trim() + '\\n');
  "

  # tcpip carries source-rebuilt artifacts beyond the plain npm bundle — point
  # readers at the patch docs (SOURCE.md itself is regenerated above).
  if [[ "$subdir" == "tcpip" ]]; then
    cat >> "$subdir/SOURCE.md" <<'EOF'

## Local source patches (not plain npm)

- **wasm:** `tcpip.wasm` is rebuilt from upstream C with lwIP fixes — see
  `WASM-PATCH.md` + `build-wasm.sh` + `wasm-patches/`.
- **JS (`@tcpip/dhcp`):** DHCPINFORM/DECLINE support is a TypeScript source
  patch, not a minified `bun patch` — see `JS-PATCH.md` + `build-js.sh` +
  `js-patches/` + `dhcp-overlay/`. `vendor/build.sh` applies the overlay
  before bundling.

EOF
  fi

  log "$name done — $(wc -c < "$out") bytes"
done

log "all sub-vendors built"
