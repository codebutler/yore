# vendor/yoga-grid

Yoga layout engine with **CSS Grid** support — vendored from the fork
[intergalacticspacehighway/yoga@css-grid](https://github.com/intergalacticspacehighway/yoga/tree/css-grid),
which adds a CSS-Grid algorithm to upstream Yoga's flexbox.

Used by `pc-ui-canvas` to compute layout for widget trees. The DOM
backend (`pc-ui-dom`) is unaffected — the browser handles layout for
that path natively.

## Layout sample

```js
import Yoga from "yoga-grid";

const FR = (v) => ({ type: Yoga.GRID_TRACK_TYPE_FR, value: v });

const grid = Yoga.Node.create();
grid.setDisplay(Yoga.DISPLAY_GRID);
grid.setGridTemplateColumns([FR(1), FR(1), FR(1), FR(1)]);   // 4 × 1fr
grid.setGridTemplateRows([FR(1), FR(1), FR(1), FR(1), FR(1)]); // 5 × 1fr
grid.setGap(Yoga.GUTTER_ALL, 4);

const zero = Yoga.Node.create();
zero.setGridColumnStartSpan(2);   // span 2 columns
grid.insertChild(zero, 0);
```

## Rebuilding

Unlike most other sub-vendors, yoga-grid is **not** rebuilt by the
shared `vendor/build.sh` orchestrator — Yoga's build needs Emscripten,
which isn't installed in the default container. The recipe is captured
here for the next agent or human to run when the fork updates:

```sh
# 1. Tooling: clang + lld + emsdk + node + bun/npm. The repository's
#    own build script installs emsdk locally into javascript/.emsdk.

# 2. Clone the fork:
git clone https://github.com/intergalacticspacehighway/yoga.git /tmp/yoga
cd /tmp/yoga && git checkout css-grid

# 3. Build the JS bindings (this triggers emsdk install on first run):
cd javascript && npm install --legacy-peer-deps
node_modules/.bin/just build   # writes binaries/yoga-wasm-base64-esm.js

# 4. Transpile the TypeScript source to plain ESM JS:
node_modules/.bin/babel src --out-dir dist-js --extensions ".ts"

# 5. Stage into vendor/yoga-grid/raw/dist/:
ROOT=<pc repo root>
mkdir -p $ROOT/vendor/yoga-grid/raw/dist/{src/generated,binaries}
cp binaries/yoga-wasm-base64-esm.js $ROOT/vendor/yoga-grid/raw/dist/binaries/
cp dist-js/{index,load,wrapAssembly}.js $ROOT/vendor/yoga-grid/raw/dist/src/
cp dist-js/generated/*.js $ROOT/vendor/yoga-grid/raw/dist/src/generated/

# 6. Rewrite the .ts import specifiers to .js (babel preserves them):
cd $ROOT/vendor/yoga-grid/raw/dist/src
for f in *.js generated/*.js; do
  sed -i "s|\.ts'|.js'|g; s|\.ts\"|.js\"|g" "$f"
done

# 7. Bundle via the standard vendor/build.sh sub-target:
cd $ROOT/vendor && bash build.sh yoga-grid
```

The bundled `yoga-grid.mjs` is ~211 KB (the base-64-encoded wasm
accounts for the bulk).

## Layout

```
vendor/yoga-grid/
├── README.md            this file
├── LICENSE              MIT (from yoga)
├── SOURCE.md            generated provenance (skipped — fork is the source)
├── build.json           vendor/build.sh config
├── entry.mjs            re-exports from raw/dist/src/index.js
├── yoga-grid.mjs        bundled output (211 KB)
├── yoga-grid.d.mts      type stub for tsc
└── raw/dist/            staged build artifacts (wasm-base64 + JS wrappers)
```
