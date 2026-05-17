#!/usr/bin/env bash
# Vendor @trystero-p2p/torrent (and its sole dep @trystero-p2p/core) from
# npm. Downloads the published tarballs, extracts dist/, and rewrites the
# one cross-package import so the bundle is self-contained — no CDN
# fetch at runtime, no esm.sh waterfall.
#
# Usage:
#   ./build.sh                        # default version
#   TRYSTERO_VERSION=0.24.0 ./build.sh
#
# Both packages must be on the same version. The torrent package depends
# on core via an exact version pin, so unless upstream changes that we
# only need one TRYSTERO_VERSION knob.

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

TRYSTERO_VERSION="${TRYSTERO_VERSION:-0.24.0}"
REGISTRY="${TRYSTERO_REGISTRY:-https://registry.npmjs.org}"

log() { printf '\033[1;36m[vendor-trystero]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[vendor-trystero]\033[0m %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null || die "curl missing"
command -v tar  >/dev/null || die "tar missing"

# Honor $TMPDIR if set (sandboxed shells require it); fall back to the
# system default otherwise.
WORK="$(mktemp -d "${TMPDIR:-/tmp}/vendor-trystero.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

fetch_pkg() {
  local pkg="$1"
  local url="$REGISTRY/@trystero-p2p/$pkg/-/$pkg-$TRYSTERO_VERSION.tgz"
  log "fetching @trystero-p2p/$pkg@$TRYSTERO_VERSION"
  curl -fsSL "$url" -o "$WORK/$pkg.tgz" \
    || die "failed to download $url"
  mkdir -p "$WORK/$pkg"
  tar -xzf "$WORK/$pkg.tgz" -C "$WORK/$pkg"
  [[ -d "$WORK/$pkg/package/dist" ]] || die "$pkg tarball missing dist/"
}

fetch_pkg core
fetch_pkg torrent

# Clean slate, then copy dist/ for each package. We drop .map files and
# .d.ts files — runtime doesn't need them and they triple the size.
log "writing vendored files"
rm -rf "$VENDOR_DIR/core" "$VENDOR_DIR/torrent"
mkdir -p "$VENDOR_DIR/core" "$VENDOR_DIR/torrent"
cp "$WORK/core/package/dist/"*.mjs    "$VENDOR_DIR/core/"
cp "$WORK/torrent/package/dist/"*.mjs "$VENDOR_DIR/torrent/"
cp "$WORK/core/package/LICENSE"    "$VENDOR_DIR/core/LICENSE"
cp "$WORK/torrent/package/LICENSE" "$VENDOR_DIR/torrent/LICENSE"

# Rewrite the one cross-package bare-specifier import. Internal core
# imports are already relative (./utils.mjs etc.) so they need no
# touching. We use sed -i with a BSD/GNU-portable inline pattern.
log "rewriting cross-package import in torrent/index.mjs"
TARGET="$VENDOR_DIR/torrent/index.mjs"
# Match the literal "@trystero-p2p/core" specifier (with optional version
# suffix if the registry ever ships a versioned form) and rewrite it to a
# relative path pointing at the sibling core/index.mjs.
if grep -q '"@trystero-p2p/core"' "$TARGET"; then
  # macOS sed and GNU sed both accept this -i form when given an empty arg.
  sed -i.bak 's|"@trystero-p2p/core"|"../core/index.mjs"|g' "$TARGET"
  rm -f "$TARGET.bak"
else
  die "torrent/index.mjs no longer imports '@trystero-p2p/core' — upstream layout changed, update this script"
fi

# Drop trackers we know don't work for us. Match by hostname only — any
# port/path suffix on the upstream URL is ignored, so this stays stable
# across upstream URL tweaks. Removed entries are deleted from the
# `defaultRelayUrls` array literal in torrent/index.mjs.
#   - tracker.btorrent.xyz: WebSocket connect consistently fails.
#   - tracker.files.fm:     same.
#   - tracker.webtorrent.dev: was alive at vendor time, currently
#     unreachable (timeouts). Public WSS-tracker availability is
#     volatile — re-probe with tracker-check.html and toggle entries
#     here as needed.
DENIED_TRACKER_HOSTS=(
  "tracker.btorrent.xyz"
  "tracker.files.fm"
  "tracker.webtorrent.dev"
)
for host in "${DENIED_TRACKER_HOSTS[@]}"; do
  # Match the opening quote + hostname; no closing quote so we also catch
  # entries with a ":port" or "/path" suffix. Dot-in-hostname is matched
  # literally by sed without escaping in BRE (rare hostnames with regex
  # metachars would need escaping, but tracker hostnames don't have any).
  if grep -qF "\"$host" "$TARGET"; then
    sed -i.bak "/\"$host/d" "$TARGET"
    rm -f "$TARGET.bak"
    log "dropped tracker: $host"
  else
    log "tracker not present (skip): $host"
  fi
done
# After deletions, the array can end with a dangling comma — JS tolerates
# trailing commas in array literals, so we leave it alone.

# Add extra trackers that aren't in trystero's default list but probe as
# alive (see tracker-check.html). Each entry is inserted as a new array
# element before the closing `].map(...)` line. Public WSS trackers are
# scarce — every working one increases peer-discovery reliability.
#   - tracker.novage.com.ua: Novage's WebTorrent tracker, currently up.
#   - peertube.cpy.re/tracker/socket: PeerTube's tracker, currently up.
#     (Note: peertube trackers are usually private:true and only respond
#     to their own instance's video hashes — cpy.re happens to be public
#     enough to swarm with us. Other peertube instances will 403.)
ADDITIONAL_TRACKERS=(
  "tracker.novage.com.ua"
  "peertube.cpy.re/tracker/socket"
)
for entry in "${ADDITIONAL_TRACKERS[@]}"; do
  if grep -qF "\"$entry\"" "$TARGET"; then
    log "tracker already present (skip): $entry"
  else
    # Insert before the `].map((url) =>` line (the array's closing
    # bracket). Use a tab indent to match the upstream style. The address
    # `/\].map((url) =>/i\` would also work but sed's `i\` syntax is
    # cranky across BSD/GNU — pipe through a single substitution instead.
    sed -i.bak "s|^].map((url) =>|	\"$entry\",\n].map((url) =>|" "$TARGET"
    rm -f "$TARGET.bak"
    log "added tracker: $entry"
  fi
done

# Sanity-check: no bare-specifier imports should remain anywhere.
if grep -RE 'from\s*"[^./]' "$VENDOR_DIR/core" "$VENDOR_DIR/torrent" >/dev/null; then
  log "stray bare-specifier imports detected:"
  grep -RnE 'from\s*"[^./]' "$VENDOR_DIR/core" "$VENDOR_DIR/torrent" >&2
  die "vendored bundle is not self-contained"
fi

# Provenance file. Matches the style of vendor/doom/SOURCE.md.
log "writing SOURCE.md"
TORRENT_SHASUM=$(curl -fsSL "$REGISTRY/@trystero-p2p/torrent/$TRYSTERO_VERSION" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["dist"]["shasum"])')
CORE_SHASUM=$(curl -fsSL "$REGISTRY/@trystero-p2p/core/$TRYSTERO_VERSION" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["dist"]["shasum"])')

# Render the denied-trackers list as a Markdown bullet list for SOURCE.md.
DENIED_MD=""
for h in "${DENIED_TRACKER_HOSTS[@]}"; do
  DENIED_MD+="  - \`$h\`"$'\n'
done

cat > "$VENDOR_DIR/SOURCE.md" <<EOF
# Vendored Trystero — provenance

Vendored by \`vendor/trystero/build.sh\` on $(date -u +"%Y-%m-%dT%H:%M:%SZ").

**Do not hand-edit files in this directory — re-run \`build.sh\` instead.**
The script is the source of truth. Hand-edits are silently clobbered on
the next re-vendor.

Trystero is a WebRTC peer-to-peer matchmaking library. We use the
\`torrent\` strategy (BitTorrent WebSocket trackers for signaling, WebRTC
for data). Imported statically by \`js/network/index.js\` — no CDN fetch
at runtime, no esm.sh waterfall.

- Upstream: https://github.com/dmotz/trystero (this is the
  \`@trystero-p2p\` community fork on npm; the npm package itself doesn't
  link back to a repo, but it's the maintained ESM successor to the
  original \`trystero\` package's \`trystero/torrent\` subpath.)
- Version:  $TRYSTERO_VERSION
- Tarballs:
  - \`@trystero-p2p/torrent\` shasum $TORRENT_SHASUM
  - \`@trystero-p2p/core\`    shasum $CORE_SHASUM
- License:  MIT (see core/LICENSE and torrent/LICENSE)

Layout:
- \`torrent/index.mjs\` — strategy entry point (exports \`joinRoom\`,
  \`selfId\`, \`getRelaySockets\`, etc.). The original bare
  \`@trystero-p2p/core\` import was rewritten at vendor time to a relative
  \`../core/index.mjs\` so the bundle is self-contained.
- \`core/*.mjs\` — runtime helpers reached via relative imports already
  in the published tarball.

Patches applied at vendor time:
1. Cross-package import in \`torrent/index.mjs\` rewritten to relative.
2. Trackers below removed from \`defaultRelayUrls\` because their
   WebSocket connections consistently fail. To add or remove an entry,
   edit the \`DENIED_TRACKER_HOSTS\` array in \`build.sh\` and re-run.
   Matching is hostname-only, so any port/path suffix is ignored.
$DENIED_MD
Reproduce:
\`\`\`
vendor/trystero/build.sh                       # default version + tracker filters
TRYSTERO_VERSION=$TRYSTERO_VERSION vendor/trystero/build.sh   # pin a specific version
\`\`\`

Updating: bump \`TRYSTERO_VERSION\` in \`build.sh\` (or pass it via env),
run the script, commit the diff under \`vendor/trystero/\`. The script
re-applies all patches automatically. If upstream renames the bare
specifier or restructures \`dist/\`, \`build.sh\` will \`die\` loudly rather
than silently producing a broken bundle.
EOF

# Size report.
log "vendored:"
( cd "$VENDOR_DIR" && find core torrent -name '*.mjs' -exec wc -c {} + | tail -n 20 )
log "done"
