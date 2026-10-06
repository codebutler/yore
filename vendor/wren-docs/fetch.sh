#!/usr/bin/env bash
# Copy Wren's own documentation and core-library source into vendor/wren-docs/
# as PRISTINE upstream files. Help's Wren section adapts the markdown under
# docs/wren/ and generates its Core Library member lists from the source, so
# a re-fetch shows up as a reviewable diff against what was adapted.
#
# The source of record is Eric's fork, https://github.com/codebutler/wren
# (see .claude/rules/wren.md). Never point this at, or contact, wren-lang/wren.
#
# The ref must be the commit vendor/wren/build.sh builds, so the documented
# core library is the one pc actually runs (js/apps/help/wren-ref.test.ts
# enforces this).
#
# Usage:
#   vendor/wren-docs/fetch.sh
#   WREN_SRC=/path/to/wren vendor/wren-docs/fetch.sh   # local checkout, no clone

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WREN_REPO="${WREN_REPO:-https://github.com/codebutler/wren.git}"
WREN_REF="${WREN_REF:-f950b489bba402e7ea495291c18fe8f5933bdf29}"

if [[ -n "${WREN_SRC:-}" ]]; then
  SRC="$WREN_SRC"
else
  SRC="${TMPDIR:-/tmp}/cb-wren-docs"
  if [[ -d "$SRC/.git" ]]; then
    git -C "$SRC" remote set-url origin "$WREN_REPO"
    git -C "$SRC" fetch --quiet origin
  else
    rm -rf "$SRC"
    git clone --quiet "$WREN_REPO" "$SRC"
  fi
  git -C "$SRC" checkout --quiet "$WREN_REF"
fi
SHA=$(git -C "$SRC" rev-parse HEAD)

# The language guide pages Help adapts (docs/wren/guide/).
GUIDE=(syntax variables values method-calls control-flow classes functions
  lists maps concurrency error-handling modularity)
# The core classes (docs/wren/core/) plus the optional modules the VM links.
CORE=(bool class fiber fn list map null num object range sequence string system)

rm -rf "$VENDOR_DIR/doc" "$VENDOR_DIR/src"
mkdir -p "$VENDOR_DIR/doc/modules/core" "$VENDOR_DIR/doc/modules/random" \
  "$VENDOR_DIR/doc/modules/meta" "$VENDOR_DIR/src"
for page in "${GUIDE[@]}"; do
  cp "$SRC/doc/site/$page.markdown" "$VENDOR_DIR/doc/"
done
for page in "${CORE[@]}"; do
  cp "$SRC/doc/site/modules/core/$page.markdown" "$VENDOR_DIR/doc/modules/core/"
done
cp "$SRC/doc/site/modules/random/random.markdown" "$VENDOR_DIR/doc/modules/random/"
cp "$SRC/doc/site/modules/meta/meta.markdown" "$VENDOR_DIR/doc/modules/meta/"
# The core library's member lists come from these: the C primitives and the
# Wren-defined half of core, plus the optional modules' Wren declarations.
cp "$SRC/src/vm/wren_core.c" "$SRC/src/vm/wren_core.wren" "$VENDOR_DIR/src/"
cp "$SRC/src/optional/wren_opt_random.wren" "$SRC/src/optional/wren_opt_meta.wren" "$VENDOR_DIR/src/"
cp "$SRC/LICENSE" "$VENDOR_DIR/LICENSE"

cat > "$VENDOR_DIR/SOURCE.md" <<MD
# Wren documentation + core-library source — provenance

Pristine copies from the codebutler/wren fork (MIT, see \`LICENSE\`). Fetched
by \`vendor/wren-docs/fetch.sh\`; **do not hand-edit** — re-run it.

- Fork:   $WREN_REPO
- Commit: $SHA (the commit \`vendor/wren/build.sh\` builds)

What uses it:
- \`doc/*.markdown\`, \`doc/modules/**\` — the originals of Help's adapted
  Wren pages under \`docs/wren/\` (guide + core-library descriptions). The
  adaptations are rewritten to pc's voice, trimmed to what our embedding
  supports, and every code example runs in
  \`js/apps/help/wren-examples.test.ts\`.
- \`src/wren_core.c\`, \`src/wren_core.wren\`, \`src/wren_opt_*.wren\` — read at
  view time by \`js/apps/help/wren-store.ts\` (parsed by \`wren-ref.ts\`) to
  list every core-library member, so the Core Library reference cannot drift
  from the VM.

Refresh after bumping \`WREN_REF\` in \`vendor/wren/build.sh\`:
\`\`\`
WREN_REF=<same sha> vendor/wren-docs/fetch.sh
bun test js/apps/help
\`\`\`
The tests fail on any core member with no description (or a description for
a member that no longer exists) until \`docs/wren/core/*.md\` catch up.
MD
echo "vendored Wren docs + core source at $SHA"
