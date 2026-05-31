#!/usr/bin/env bash
# Phase 0 bootstrap for pc-ui v2.
#
# Copies the kept-from-v1 modules listed in the spec's "What carries
# over from the v1 branch" table onto a fresh branch off main, sets
# up the SES + sucrase + JSX scaffolding, verifies the carry-over
# files at least parse, and stops with a checklist of remaining
# Phase 0 work.
#
# Run from the repo root after fetching origin/main and the v1
# branch:
#
#   git fetch origin main claude/jolly-sagan-aH8AO
#   bash scripts/phase0-bootstrap.sh
#
# Idempotent up to branch creation: if `v2-phase0` already exists the
# script exits with a clear error rather than clobbering.

set -euo pipefail

V1_BRANCH="claude/jolly-sagan-aH8AO"
V2_BRANCH="v2-phase0"
BASE_REF="origin/main"

# Files / directories we promised in the spec's carries-over table.
# Anything not in these lists gets a fresh v2 implementation in later
# phases. Paths are repo-relative.

CARRIES_OVER_FROM_V1=(
  # Solid universal renderer + per-window emotion + Shadow DOM plumbing
  "js/lib/pc-ui-dom/renderer.js"
  "js/lib/pc-ui-dom/emotion-css.js"
  "js/lib/pc-ui-dom/emotion-css.test.js"
  "js/lib/pc-ui-dom/inject-global.js"
  "js/lib/pc-ui-dom/sheets.js"
  "js/lib/pc-ui-dom/active-emotion.js"

  # Skia / CanvasKit-wasm scaffold (backs pc-os/canvas + future
  # canvas-rendered backend)
  "js/lib/pc-ui-canvas/skia.js"
  "js/lib/pc-ui-canvas/skia.test.js"
  "js/lib/pc-ui-canvas/paint.js"
  "js/lib/pc-ui-canvas/yoga-bind.js"
  "js/lib/pc-ui-canvas/css-parse.js"
  "js/lib/pc-ui-canvas/css-parse.test.js"
  "js/lib/pc-ui-canvas/hit-test.js"
  "js/lib/pc-ui-canvas/define-app.js"
  "js/lib/pc-ui-canvas/svg-icon.js"
  "js/lib/pc-ui-canvas/svg-icon.test.js"
  "js/lib/pc-ui-canvas/icon-cache.js"
  "js/lib/pc-ui-canvas/image-cache.js"
  "js/lib/pc-ui-canvas/layout.js"
  "js/lib/pc-ui-canvas/scheduler.js"
  "js/lib/pc-ui-canvas/index.js"

  # styled() factory
  "js/lib/pc-ui/styled.js"
  "js/lib/pc-ui/styled.test.js"

  # Vendored CanvasKit-wasm
  "vendor/canvaskit"

  # Spec docs (the source of truth going forward)
  "docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md"
  "docs/superpowers/specs/2026-05-31-pc-ui-canvas-design.md"
)

# Everything else mentioned in the carries-over table already lives
# on main (it's pre-refactor v1 service code):
#   js/vfs/, js/network/, js/buddies/, js/mail/, js/collab/,
#   js/identity.js, js/file-opener.js, js/url-schemes.js,
#   js/external-drop.js, js/window-clusters.js, js/audio.js,
#   js/midi-fluidsynth.js, js/dialog.js, js/menu.js, js/file-picker.js,
#   js/quick-look.js, js/properties-window.js, js/app-registry.js,
#   js/canvas-grid.js, js/desktop-obstacles.js, css/tokens.css,
#   css/cursors.css, css/reset.css, sw.js, scripts/visual/,
#   vendor/{yjs,trystero,tanstack-table,pdfjs,web-llm,doom,wren,...}.
# Nothing to copy for those — they're already there.

color() { printf "\033[%sm%s\033[0m\n" "$1" "$2"; }
hdr()   { echo; color "1;36" "── $* ──"; }
ok()    { color "1;32" "✓ $*"; }
warn()  { color "1;33" "! $*"; }
fail()  { color "1;31" "✗ $*"; exit 1; }

# ── Preconditions ────────────────────────────────────────────────────

hdr "Preconditions"

[ -d .git ] || fail "not in a git repo root"
git diff-index --quiet HEAD -- || fail "working tree is dirty — commit or stash first"
git rev-parse --verify "$BASE_REF" >/dev/null || fail "$BASE_REF not found (run: git fetch origin main)"
git rev-parse --verify "$V1_BRANCH" >/dev/null || fail "$V1_BRANCH not found (run: git fetch origin $V1_BRANCH)"
if git rev-parse --verify "$V2_BRANCH" >/dev/null 2>&1; then
  fail "branch $V2_BRANCH already exists. Delete or rename first: git branch -D $V2_BRANCH"
fi
command -v bun >/dev/null || fail "bun not installed"
ok "git tree clean, refs exist, bun installed"

# ── Branch ───────────────────────────────────────────────────────────

hdr "Create $V2_BRANCH off $BASE_REF"

git checkout -b "$V2_BRANCH" "$BASE_REF"
ok "checked out $V2_BRANCH at $(git rev-parse --short HEAD)"

# ── Copy carries-over from v1 ────────────────────────────────────────

hdr "Copy ${#CARRIES_OVER_FROM_V1[@]} kept-from-v1 paths from $V1_BRANCH"

for path in "${CARRIES_OVER_FROM_V1[@]}"; do
  if git cat-file -e "$V1_BRANCH:$path" 2>/dev/null; then
    # File or directory exists at this path on the v1 branch. Use
    # `git checkout <ref> -- <path>` which handles both cases and
    # stages the files.
    git checkout "$V1_BRANCH" -- "$path"
    ok "copied $path"
  else
    warn "$V1_BRANCH does not have $path — skipped (verify spec carries-over table)"
  fi
done

git commit -m "feat(phase-0): carry over kept-from-v1 modules

Solid universal renderer + per-window emotion + Shadow DOM plumbing,
Skia / CanvasKit-wasm scaffold, styled() factory, the canvaskit
vendor bundle, and the v2 + canvas-backend design specs. Per the
spec's 'What carries over from the v1 branch' table.

Everything else mentioned in carries-over (services, vfs, network,
collab, vendor deps, sw.js, css tokens, scripts/visual/) is already
on main — no copy needed."

# ── New Phase 0 scaffolding ──────────────────────────────────────────

hdr "New Phase 0 scaffolding"

# tsconfig (replaces jsconfig). Strict-enough to catch real bugs;
# allow .ts + .tsx; emit nothing (the service worker transpiles at
# request time).
cat > tsconfig.json <<'JSON'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "allowJs": true,
    "checkJs": true,
    "jsx": "preserve",
    "jsxImportSource": "/js/lib/pc-ui",
    "strict": false,
    "noImplicitAny": false,
    "strictNullChecks": false,
    "noEmit": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "allowImportingTsExtensions": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable", "WebWorker"]
  },
  "include": ["js/**/*", "scripts/**/*"]
}
JSON
ok "tsconfig.json written"

# JSX runtime stub — re-exports Solid's automatic JSX runtime so
# sucrase's `jsxImportSource: "/js/lib/pc-ui"` resolves here. Real
# wiring happens once Solid is vendored.
mkdir -p js/lib/pc-ui
cat > js/lib/pc-ui/jsx-runtime.js <<'JS'
// JSX automatic runtime endpoint for sucrase's jsxImportSource.
//
// Apps and pc-ui widgets write JSX; sucrase compiles
//   <Window title="foo" />
// to
//   import { jsx } from "/js/lib/pc-ui/jsx-runtime";
//   jsx(Window, { title: "foo" });
//
// We re-export Solid's automatic runtime. Future canvas backend
// substitutes its own /js/lib/pc-ui-canvas/jsx-runtime equivalent
// via the SES module map.
//
// TODO Phase 0: once vendor/solid is in place, switch the import
// from the placeholder to the vendored module:
//   export { jsx, jsxs, Fragment } from "../../../vendor/solid/h/jsx-runtime.mjs";

export function jsx(type, props) {
  if (typeof type === "function") return type(props);
  throw new Error("jsx-runtime: Solid runtime not wired up yet (Phase 0 TODO)");
}
export function jsxs(type, props) {
  return jsx(type, props);
}
export const Fragment = Symbol.for("pc-ui.Fragment");
JS
ok "js/lib/pc-ui/jsx-runtime.js stub written"

# Vendor entry for sucrase — Phase 0 task adds this to
# vendor/package.json + runs vendor/build.sh.
mkdir -p vendor/sucrase
cat > vendor/sucrase/entry.mjs <<'JS'
// Sucrase entry — re-exports the `transform` function used by sw.js
// to transpile .ts/.tsx requests on the fly. Bundled by
// vendor/build.sh into vendor/sucrase/sucrase.mjs.
export { transform } from "sucrase";
JS
cat > vendor/sucrase/build.json <<'JSON'
{
  "packages": ["sucrase"],
  "expects": ["transform"]
}
JSON
cat > vendor/sucrase/SOURCE.md <<'MD'
# sucrase

Pinned via `vendor/package.json`. See https://github.com/alangpierce/sucrase for upstream docs.

Used by `sw.js` to transpile `.ts` / `.tsx` requests on the fly. Type-strip only; no full TS semantics. `bunx tsc --noEmit` is the actual type checker.
MD
ok "vendor/sucrase/ entry written (run vendor/build.sh after adding sucrase to vendor/package.json)"

git add tsconfig.json js/lib/pc-ui/jsx-runtime.js vendor/sucrase/
git commit -m "feat(phase-0): scaffolding for TS+JSX via service worker

- tsconfig.json (replaces jsconfig.json on main; allowJs+checkJs
  keeps existing .js compiling while .ts/.tsx are first-class).
- js/lib/pc-ui/jsx-runtime.js stub at the path sucrase's
  jsxImportSource resolves to. Real Solid runtime wires up later
  in Phase 0 once vendor/solid is in place.
- vendor/sucrase/{entry.mjs,build.json,SOURCE.md} entry — bundle
  produced by vendor/build.sh once 'sucrase' is added to
  vendor/package.json."

# ── Verify ───────────────────────────────────────────────────────────

hdr "Verify carry-over files"

# Each kept-from-v1 module should at minimum parse as JavaScript.
# Bun is more permissive than tsc and faster to run.
PARSE_FAIL=0
for path in "${CARRIES_OVER_FROM_V1[@]}"; do
  [[ "$path" == *.md ]] && continue
  [[ "$path" == */ || -d "$path" ]] && continue
  [[ ! -f "$path" ]] && continue
  if ! bun build "$path" --no-bundle --target=browser 2>/dev/null >/dev/null; then
    warn "parse error in $path"
    PARSE_FAIL=$((PARSE_FAIL + 1))
  fi
done
if [ "$PARSE_FAIL" -eq 0 ]; then
  ok "all carry-over .js files parse cleanly"
else
  warn "$PARSE_FAIL file(s) failed to parse — likely missing imports from v1 modules"
  warn "expected for files that import deleted v1 dependencies; fix as Phase 0 proceeds"
fi

# ── Next steps ───────────────────────────────────────────────────────

hdr "Done. Phase 0 next steps"

cat <<EOF
On branch: $V2_BRANCH (from $BASE_REF)
Commits added:
  $(git log --oneline "$BASE_REF..HEAD")

Remaining Phase 0 work:

  [ ] Vendor sucrase:
        Add "sucrase": "^3.35.0" (or current) to vendor/package.json
        Run: bash vendor/build.sh
  [ ] Vendor Solid (the runtime, not vendored on main):
        Add "solid-js": "^1.9.0" to vendor/package.json
        Build entry that re-exports jsx, jsxs, Fragment from
        solid-js/h/jsx-runtime, plus createSignal/createEffect/etc.
        Update js/lib/pc-ui/jsx-runtime.js to import from the
        vendored bundle.
  [ ] Vendor Endo/SES:
        Add "@endo/init", "ses" to vendor/package.json
        Loader in index.html (must run before any app code).
  [ ] Extend sw.js: intercept .ts/.tsx → sucrase.transform → return
      text/javascript. Caching disabled in Phase 0 (every request
      transpiles fresh).
  [ ] Add js/system/sandbox-host.js: spawn SES Compartment, load
      a hello-world .tsx app, mount its widget tree.
  [ ] Hello-world app: js/apps/hello/index.tsx returning one
      Window containing one Label. Confirms the whole pipeline
      (sw transpile → SES compartment → Solid renderer → emotion →
      Shadow DOM mount) end-to-end.
  [ ] Lint rule wiring: oxlint custom rule (or AST script in CI)
      flagging document.*/window.*/Element refs outside js/system/
      + outside Webview onLoad callbacks.

When hello-world renders, Phase 0 is done. Phase 1 (Foundation)
begins next: the rest of the 10 primitives + foundation widgets +
Window widget with full chrome prop surface.

Reference: docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md
EOF
