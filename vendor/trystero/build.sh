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

fetch_trystero_pkg() {
  local pkg="$1"
  local url="$REGISTRY/@trystero-p2p/$pkg/-/$pkg-$TRYSTERO_VERSION.tgz"
  log "fetching @trystero-p2p/$pkg@$TRYSTERO_VERSION"
  curl -fsSL "$url" -o "$WORK/$pkg.tgz" \
    || die "failed to download $url"
  mkdir -p "$WORK/$pkg"
  tar -xzf "$WORK/$pkg.tgz" -C "$WORK/$pkg"
  [[ -d "$WORK/$pkg/package/dist" ]] || die "$pkg tarball missing dist/"
}

# Fetch a plain (non-scoped) npm package by name + version. Used for
# nostr's runtime dep on @noble/secp256k1. Doesn't assume a dist/
# layout — caller picks the file(s) to vendor.
fetch_npm_pkg() {
  local name="$1"      # e.g. "@noble/secp256k1"
  local version="$2"   # e.g. "3.1.0"
  # npm tarball URLs unscope the @ but keep the slash-encoded segment.
  local basename="${name##*/}"
  local url="$REGISTRY/$name/-/$basename-$version.tgz"
  log "fetching $name@$version"
  curl -fsSL "$url" -o "$WORK/$basename.tgz" \
    || die "failed to download $url"
  mkdir -p "$WORK/$basename"
  tar -xzf "$WORK/$basename.tgz" -C "$WORK/$basename"
}

fetch_trystero_pkg core
fetch_trystero_pkg torrent
fetch_trystero_pkg nostr

# Nostr's only runtime dep beyond core: @noble/secp256k1 for relay-event
# signing. Single 1300-line self-contained ESM file — easy to vendor.
NOBLE_SECP256K1_VERSION="3.1.0"
fetch_npm_pkg "@noble/secp256k1" "$NOBLE_SECP256K1_VERSION"

# Clean slate, then copy dist/ for each package. We drop .map files and
# .d.ts files — runtime doesn't need them and they triple the size.
log "writing vendored files"
rm -rf "$VENDOR_DIR/core" "$VENDOR_DIR/torrent" "$VENDOR_DIR/nostr" "$VENDOR_DIR/noble-secp256k1"
mkdir -p "$VENDOR_DIR/core" "$VENDOR_DIR/torrent" "$VENDOR_DIR/nostr" "$VENDOR_DIR/noble-secp256k1"
cp "$WORK/core/package/dist/"*.mjs    "$VENDOR_DIR/core/"
cp "$WORK/torrent/package/dist/"*.mjs "$VENDOR_DIR/torrent/"
cp "$WORK/nostr/package/dist/"*.mjs   "$VENDOR_DIR/nostr/"
cp "$WORK/core/package/LICENSE"    "$VENDOR_DIR/core/LICENSE"
cp "$WORK/torrent/package/LICENSE" "$VENDOR_DIR/torrent/LICENSE"
cp "$WORK/nostr/package/LICENSE"   "$VENDOR_DIR/nostr/LICENSE"
# @noble/secp256k1 is a flat package — index.js is the entry, no dist/.
cp "$WORK/secp256k1/package/index.js" "$VENDOR_DIR/noble-secp256k1/index.js"
cp "$WORK/secp256k1/package/LICENSE"  "$VENDOR_DIR/noble-secp256k1/LICENSE"

# Rewrite cross-package bare-specifier imports. Internal core imports
# are already relative (./utils.mjs etc.) so they need no touching. We
# use sed -i with a BSD/GNU-portable inline pattern.
rewrite_bare_import() {
  local file="$1" bare="$2" relative="$3"
  if grep -qF "\"$bare\"" "$file"; then
    sed -i.bak "s|\"$bare\"|\"$relative\"|g" "$file"
    rm -f "$file.bak"
  else
    die "$(basename "$(dirname "$file")")/$(basename "$file") no longer imports '$bare' — upstream layout changed, update this script"
  fi
}

log "rewriting cross-package imports in torrent/index.mjs"
TARGET="$VENDOR_DIR/torrent/index.mjs"
rewrite_bare_import "$TARGET" "@trystero-p2p/core" "../core/index.mjs"

log "rewriting cross-package imports in nostr/index.mjs"
NOSTR_TARGET="$VENDOR_DIR/nostr/index.mjs"
rewrite_bare_import "$NOSTR_TARGET" "@trystero-p2p/core" "../core/index.mjs"
rewrite_bare_import "$NOSTR_TARGET" "@noble/secp256k1"  "../noble-secp256k1/index.js"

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

# Patch TypeScript inference quirks. `jsconfig.json` in the parent project
# runs `tsc` over everything reachable by static import, including these
# vendored bundles. Upstream ships these as plain JS so TS infers some
# types too narrowly (noOp's `() => void`, the frozen secp256k1 constants
# as bigint literals, V8-only `Error.captureStackTrace`, etc.). Each sed
# below adds a JSDoc cast or widens a signature — runtime behavior is
# unchanged. Add new patches here when re-vendoring surfaces new errors.
log "patching type-inference quirks"

# Helper: assert literal substring present, then sed-replace it. Uses a
# `~` delimiter so JSDoc forward slashes don't need escaping; literal `~`
# in patterns would, but our JSDoc casts don't contain any.
patch_line() {
  local file="$1" pattern="$2" replacement="$3"
  grep -qF "$pattern" "$file" || die "patch target missing in $file: $pattern"
  sed -i.bak "s~$(printf '%s' "$pattern" | sed 's~[][\\/.*^$~]~\\&~g')~$replacement~" "$file"
  rm -f "$file.bak"
}

# `noOp = () => {}` is assigned to every listener slot; callers pass args.
# Widen the signature so TS doesn't reject the call sites.
patch_line "$VENDOR_DIR/core/utils.mjs" \
  "const noOp = () => {};" \
  "const noOp = (...args) => {};"

# Default-arg `= {}` makes TS infer the options bag as `{}` and reject
# the other destructured fields. Cast to `any`.
patch_line "$VENDOR_DIR/core/room.mjs" \
  "handshakeTimeoutMs = defaultHandshakeTimeoutMs } = {})" \
  "handshakeTimeoutMs = defaultHandshakeTimeoutMs } = /** @type {{ onPeerHandshake?: Function, onHandshakeError?: Function, handshakeTimeoutMs?: number }} */ ({}))"

# `Object.freeze(...)` narrows each property to its bigint literal type;
# downstream `M(a, N)`-style calls then mismatch. Widen to plain `bigint`.
patch_line "$VENDOR_DIR/noble-secp256k1/index.js" \
  "const { p: P, n: N, Gx, Gy, b: _b } = secp256k1_CURVE;" \
  "const { p: P, n: N, Gx, Gy, b: _b } = /** @type {{ p: bigint, n: bigint, h: bigint, a: bigint, b: bigint, Gx: bigint, Gy: bigint }} */ (secp256k1_CURVE);"

# `Error.captureStackTrace` is V8-only — not in TS's lib.es types.
patch_line "$VENDOR_DIR/noble-secp256k1/index.js" \
  "const { captureStackTrace } = Error;" \
  "const { captureStackTrace } = /** @type {{ captureStackTrace?: (target: object, ctor?: Function) => void }} */ (Error);"

# `.BYTES_PER_ELEMENT` is on TypedArray instances, not the ArrayBufferView
# union TS picks for the parameter.
patch_line "$VENDOR_DIR/noble-secp256k1/index.js" \
  "        a.BYTES_PER_ELEMENT === 1);" \
  "        /** @type {Uint8Array} */ (a).BYTES_PER_ELEMENT === 1);"

# `for (let d = this; ...; d = d.double())` — `d.double()` returns `Point`
# but TS infers `d` as `this`. Anchor the binding to `Point` explicitly.
patch_line "$VENDOR_DIR/noble-secp256k1/index.js" \
  "for (let d = this; n > 0n; d = d.double(), n >>= 1n) {" \
  "for (let d = /** @type {Point} */ (this); n > 0n; d = d.double(), n >>= 1n) {"

# Sanity-check: no bare-specifier imports should remain anywhere.
if grep -RE 'from\s*"[^./]' "$VENDOR_DIR/core" "$VENDOR_DIR/torrent" "$VENDOR_DIR/nostr" "$VENDOR_DIR/noble-secp256k1" >/dev/null; then
  log "stray bare-specifier imports detected:"
  grep -RnE 'from\s*"[^./]' "$VENDOR_DIR/core" "$VENDOR_DIR/torrent" "$VENDOR_DIR/nostr" "$VENDOR_DIR/noble-secp256k1" >&2
  die "vendored bundle is not self-contained"
fi

# Provenance file. Matches the style of vendor/doom/SOURCE.md.
log "writing SOURCE.md"
TORRENT_SHASUM=$(curl -fsSL "$REGISTRY/@trystero-p2p/torrent/$TRYSTERO_VERSION" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["dist"]["shasum"])')
CORE_SHASUM=$(curl -fsSL "$REGISTRY/@trystero-p2p/core/$TRYSTERO_VERSION" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["dist"]["shasum"])')
NOSTR_SHASUM=$(curl -fsSL "$REGISTRY/@trystero-p2p/nostr/$TRYSTERO_VERSION" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["dist"]["shasum"])')
NOBLE_SHASUM=$(curl -fsSL "$REGISTRY/@noble/secp256k1/$NOBLE_SECP256K1_VERSION" \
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

Trystero is a WebRTC peer-to-peer matchmaking library. We vendor two
signaling strategies — \`torrent\` (BitTorrent WebSocket trackers) and
\`nostr\` (Nostr relays) — plus shared \`core\` and nostr's \`@noble/
secp256k1\` runtime dep. Only one strategy is imported at runtime; the
import line in \`js/network/index.js\` picks which. Both are fully self-
contained: no CDN fetch at runtime, no \`esm.sh\` waterfall.

- Upstream: https://github.com/dmotz/trystero (this is the
  \`@trystero-p2p\` community fork on npm; the npm package itself doesn't
  link back to a repo, but it's the maintained ESM successor to the
  original \`trystero\` package.)
- Version:  $TRYSTERO_VERSION
- Tarballs:
  - \`@trystero-p2p/torrent\`  shasum $TORRENT_SHASUM
  - \`@trystero-p2p/nostr\`    shasum $NOSTR_SHASUM
  - \`@trystero-p2p/core\`     shasum $CORE_SHASUM
  - \`@noble/secp256k1@$NOBLE_SECP256K1_VERSION\` shasum $NOBLE_SHASUM
- License:  MIT (see each subdir's LICENSE)

Layout:
- \`torrent/index.mjs\` — BitTorrent-tracker strategy entry point.
- \`nostr/index.mjs\`   — Nostr-relay strategy entry point.
- \`core/*.mjs\`        — runtime helpers used by both strategies.
- \`noble-secp256k1/index.js\` — Schnorr signing for nostr's relay
  events. Pure ESM, zero deps, single file.

Patches applied at vendor time:
1. Bare-specifier cross-package imports rewritten to relative paths:
   - \`torrent/index.mjs\`: \`@trystero-p2p/core\` → \`../core/index.mjs\`
   - \`nostr/index.mjs\`: \`@trystero-p2p/core\` → \`../core/index.mjs\`,
     \`@noble/secp256k1\` → \`../noble-secp256k1/index.js\`
2. Trackers below removed from torrent's \`defaultRelayUrls\` because
   their WebSocket connections consistently fail. To add or remove an
   entry, edit the \`DENIED_TRACKER_HOSTS\` array in \`build.sh\` and re-
   run. Matching is hostname-only, so any port/path suffix is ignored.
$DENIED_MD
Reproduce:
\`\`\`
vendor/trystero/build.sh                       # default version + tracker filters
TRYSTERO_VERSION=$TRYSTERO_VERSION vendor/trystero/build.sh   # pin a specific version
\`\`\`

Updating: bump \`TRYSTERO_VERSION\` in \`build.sh\` (or pass it via env),
run the script, commit the diff under \`vendor/trystero/\`. The script
re-applies all patches automatically. If upstream renames a bare
specifier or restructures \`dist/\`, \`build.sh\` will \`die\` loudly rather
than silently producing a broken bundle.
EOF

# Size report.
log "vendored:"
( cd "$VENDOR_DIR" && find core torrent nostr noble-secp256k1 \( -name '*.mjs' -o -name '*.js' \) -exec wc -c {} + | tail -n 30 )
log "done"
