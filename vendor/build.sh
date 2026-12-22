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
# Behavioral patches to third-party packages: use `bun patch <pkg>` ONLY when
# the published package ships readable (unminified) source. Edit, then
# `bun patch --commit <pkg>` to write patches/<pkg>+<ver>.patch and add
# `patchedDependencies` to package.json. Patches auto-apply on every
# `bun install` so the next vendor/build.sh run picks them up.
#
# NEVER bun-patch (or hand-edit) a minified dist blob — the diff is
# unreviewable and silently bitrots on the next upstream bump. If the
# package only publishes minified output, clone its source, patch the readable
# source, rebuild, and vendor the result. Dependencies with an Eric-owned fork
# are rebuilt from that fork instead (see vendor/tcpip/build-js.sh). Do NOT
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

  # tcpip.js is maintained in Eric's downstream fork. Replace the npm bootstrap
  # packages with builds from the exact fork commit before bundling.
  if [[ "$subdir" == "tcpip" && "${TCPIP_FORK_OVERLAY_READY:-0}" != "1" ]]; then
    log "building exact codebutler/tcpip.js fork commit"
    bash "$subdir/build-js.sh" --no-bundle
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
    # A CommonJS package that names __dirname/__filename (Emscripten glue's
    # Node branch) would otherwise carry this checkout's absolute path in the
    # bundle; no browser code reads either.
    bun build "$subdir/entry.mjs" \
      --target=browser \
      --format=esm \
      --outfile="$out" \
      --minify-whitespace \
      --define "process.env.NODE_ENV='production'" \
      --define "process.env.DEBUG_SAM='false'" \
      --define "__dirname='/'" \
      --define "__filename='/index.js'"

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

  # These symbols prove that the fork build, not the npm bootstrap packages,
  # made it into the self-contained bundle.
  if [[ "$subdir" == "tcpip" ]]; then
    if ! grep -q 'case"INFORM"' "$out"; then
      die "$out missing fork DHCP INFORM handler"
    fi
    if ! grep -q 'setRouterAdvertisements' "$out" || ! grep -q 'routes' "$out"; then
      die "$out missing generic fork interface/routing APIs"
    fi
  fi

  # Optional "copy": prebuilt assets pulled verbatim from node_modules
  # that ship self-contained and don't go through entry.mjs — e.g. a
  # worker bundle, WASM decoders, or data dirs. Each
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

  # tcpip replaces the npm bootstrap packages with an exact downstream-fork
  # build. SOURCE.md itself is regenerated above.
  if [[ "$subdir" == "tcpip" ]]; then
    cat >> "$subdir/SOURCE.md" <<'EOF'

## Downstream fork build

The npm versions above only bootstrap dependency installation. `build-js.sh`
replaces their dist directories with builds from Eric's `codebutler/tcpip.js`
fork at the exact commit recorded in that script. `build-wasm.sh` builds the
same commit. pc applies no local tcpip.js source or binary patch stack.

EOF
  fi

  # Preserve separately reviewed provenance (including non-package assets).
  if [[ -f "$subdir/NOTICE" ]]; then
    printf '\n' >> "$subdir/LICENSE"
    cat "$subdir/NOTICE" >> "$subdir/LICENSE"
  fi

  log "$name done — $(wc -c < "$out") bytes"
done

log "all sub-vendors built"
