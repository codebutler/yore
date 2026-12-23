# libarchive.js

WASM port of [libarchive](https://www.libarchive.org/) for the browser —
reads zip, rar, 7z, tar, gz, bz2, xz, iso, cab, and more from a single
engine. Powers the Archiver app (`js/apps/archiver/`).

- **Upstream:** https://github.com/nika-begiashvili/libarchivejs
- **npm:** `libarchive.js`
- **Version:** 2.0.2
- **License:** MIT (see `LICENSE`)

## Why pre-built artifacts (no `build.json`)

Like `doom/` and `wren/`, this is a self-contained Emscripten WASM build,
not a bun-bundled re-export. `vendor/build.sh` skips it (no `build.json`).
The npm package already ships a finished ESM bundle + module worker + wasm;
we just copy those three artifacts. Rebuilding the wasm needs the upstream
Emscripten toolchain and is not done here.

## Files

| Vendored file        | npm source (`dist/`)  | Notes                                              |
| -------------------- | --------------------- | -------------------------------------------------- |
| `libarchive.mjs`     | `libarchive.js`       | ESM entry — exports `Archive`/`ArchiveFormat`/`ArchiveCompression`. |
| `worker-bundle.js`   | `worker-bundle.js`    | Module worker the entry spawns; loads the wasm.    |
| `libarchive.wasm`    | `libarchive.wasm`     | The compiled libarchive engine (~1 MB).            |

`libarchive.d.mts` is ours: the types of what `sdk/lib/archive/internal/backends.ts` uses.

The three MUST stay co-located: `libarchive.mjs` spawns the worker via
`new URL("./worker-bundle.js", import.meta.url)`, and the worker fetches
`new URL("libarchive.wasm", import.meta.url)` — both resolve sibling-relative,
and `sdk/lib/archive/internal/backends.ts` starts the worker itself, by a name a
packaged app's build can read.
All three are same-origin, so they load fine under the page's
`COOP: same-origin` + `COEP: require-corp` cross-origin isolation.

## Refresh

```sh
cd /tmp && rm -rf arctest && mkdir arctest && cd arctest
echo '{}' > package.json
bun add libarchive.js@2.0.2
DEST=/path/to/pc/vendor/libarchive
cp node_modules/libarchive.js/dist/libarchive.js   "$DEST/libarchive.mjs"
cp node_modules/libarchive.js/dist/worker-bundle.js "$DEST/worker-bundle.js"
cp node_modules/libarchive.js/dist/libarchive.wasm  "$DEST/libarchive.wasm"
cp node_modules/libarchive.js/LICENSE               "$DEST/LICENSE"
# Re-prepend the tsc opt-out (libarchive.mjs is imported by app code, and
# the minified bundle otherwise trips `bunx tsc -p jsconfig.json` — same
# `// @ts-nocheck` header the bun-bundled subvendors get via tsNoCheck):
printf '// @ts-nocheck\n%s' "$(cat "$DEST/libarchive.mjs")" > "$DEST/libarchive.mjs.tmp"
mv "$DEST/libarchive.mjs.tmp" "$DEST/libarchive.mjs"
```
