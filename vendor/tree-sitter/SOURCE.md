# Vendored web-tree-sitter + tree-sitter-bash — provenance

Prebuilt artifacts (Emscripten/WASM), checked in like `vendor/doom` /
`vendor/flite` — copied verbatim from npm, no bundling. The terminal's JS
shell (`js/shell/parser.js`) parses command lines with these.

**Why tree-sitter** (not bash-parser): bash-parser's word output is *lossy for
quote context* — `*`, `'*'`, `"*"`, and `\*` all collapse to the same text, so
glob-suppression for quoted patterns (`find . -name '*.txt'`) can't be done
correctly. tree-sitter-bash produces a **lossless concrete syntax tree**:
`'*'` → `raw_string`, `x*` → `word` (globbable), `"$H"` → `string >
simple_expansion`, bare `$H` → `simple_expansion` — the exact distinctions the
expander needs. MIT, actively maintained.

| Package | Version (from vendor/package.json) |
|---|---|
| `web-tree-sitter` | 0.26.9 |
| `tree-sitter-bash` | 0.25.1 |

Layout:
- `web-tree-sitter.js`    — the runtime ESM (self-contained; locates its wasm
                           sibling via `import.meta.url`). Exports `Parser`,
                           `Language`.
- `web-tree-sitter.wasm`  — the tree-sitter runtime (~196 KB).
- `tree-sitter-bash.wasm` — the compiled bash grammar (~1.3 MB), loaded via
                           `Language.load(url)`.
- `LICENSE`               — MIT (web-tree-sitter) + MIT (tree-sitter-bash).

These ship prebuilt, so they run as-is; no toolchain is needed unless you
rebuild the grammar. To refresh the assets: `bun install` in `vendor/`, then
copy from `node_modules/` and re-prepend the `// @ts-nocheck` line (checked-JS
follows the import into this file; the line keeps `tsc` clean, same as the
bundled subvendors):
```
cp node_modules/web-tree-sitter/web-tree-sitter.wasm   vendor/tree-sitter/
cp node_modules/tree-sitter-bash/tree-sitter-bash.wasm vendor/tree-sitter/
{ printf '// @ts-nocheck\n'; cat node_modules/web-tree-sitter/web-tree-sitter.js; } \
  > vendor/tree-sitter/web-tree-sitter.js
```
(No `build.json`/`entry.mjs`, so `vendor/build.sh` skips this dir — same as the
doom/wren self-contained-wasm subvendors.)
