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
#   vendor/<name>/build.json  — declares which npm packages this
#                               subvendor draws from + the required
#                               export symbols to verify post-build
#
# Doesn't touch sub-vendors that don't ship a build.json — vendor/
# trystero/ keeps its own self-contained build.sh (curl + tar, no bun).

set -euo pipefail
VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

log() { printf '\033[1;36m[vendor]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[vendor]\033[0m %s\n' "$*" >&2; exit 1; }

command -v bun  >/dev/null || die "bun missing (install: https://bun.sh)"
command -v node >/dev/null || die "node missing"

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
  log "── $name ───────────────────────────────────────"

  [[ -f "$subdir/entry.mjs" ]] || die "$subdir missing entry.mjs"

  out="$subdir/$name.mjs"
  log "bundling $subdir/entry.mjs → $out"
  bun build "$subdir/entry.mjs" \
    --target=browser \
    --format=esm \
    --outfile="$out" \
    --minify-whitespace

  if grep -qE '^import\s' "$out"; then
    log "stray bare-specifier imports remain:"
    grep -nE '^import\s' "$out" >&2
    die "$out is not self-contained"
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
      ];
      const lf = candidates.find(c => fs.existsSync(c));
      const banner = '\\n'.repeat(2) + '='.repeat(64) + '\\nLicense for ' + p + '\\n' + '='.repeat(64) + '\\n\\n';
      return banner + (lf ? fs.readFileSync(lf, 'utf8') : '(no LICENSE file shipped in package)');
    }).join('');
    fs.writeFileSync('$subdir/LICENSE', licenses.trim() + '\\n');
  "

  log "$name done — $(wc -c < "$out") bytes"
done

log "all sub-vendors built"
