# Build standalone Calc on Apple Silicon

Running `./calc` opens Yore’s calculator in its own macOS window. ScriptC compiles the shared calculator view, engine and renderer ahead of time. The executable includes SDL, Skia, Yoga, ICU data, fonts and icons. At runtime it uses the frameworks and libraries supplied by macOS.

## Build the compiler

Use macOS arm64 with Xcode command-line tools, LLVM 22.1.8, ICU 78.3, CMake, Ninja, Python 3.11 or later, Node 24, pnpm 11.1.3 and Bun. Start in the Yore checkout. The compiler revision below includes the upstream changes and the lowering fixes used for this build.

```sh
work=$(mktemp -d)
compiler="$work/scriptc-src"
export LLVM_BIN="$(brew --prefix llvm@22)/bin"
export PATH="$LLVM_BIN:$PATH"
git clone --branch calc-standalone-0.4.15 https://github.com/codebutler/scriptc.git "$compiler"
git -C "$compiler" checkout --detach f5103e84f582737b80124d00fc4ffbbd8e144bf6
(
  cd "$compiler" &&
  pnpm install --frozen-lockfile &&
  pnpm --filter @scriptc/compiler run build &&
  pnpm --filter scriptc run build &&
  CC="$LLVM_BIN/clang" node packages/runtime-darwin-arm64/scripts/build.mjs &&
  node packages/llvm-darwin-arm64/scripts/build.mjs
)
export CALC_SCRIPTC_CHECKOUT="$compiler"
cat > "$work/scriptc" <<'SH'
#!/bin/sh
exec node "$CALC_SCRIPTC_CHECKOUT/packages/cli/dist/main.js" "$@"
SH
chmod +x "$work/scriptc"
export SCRIPTC="$work/scriptc" SCRIPTC_CC=clang
export NODE_OPTIONS=--max-old-space-size=10240
export SCRIPTC_RUNTIME_PACK="$work/runtime-darwin-arm64"
python3 scripts/native/scriptc/calc/prepare-intl-pack.py "$compiler" "$SCRIPTC_RUNTIME_PACK" \
  --icu "$(brew --prefix icu4c@78)" --clang "$LLVM_BIN/clang"
```

The runtime staging step adds the ICU objects and data that the Darwin pack needs for this program. It writes into a new directory so the original ScriptC pack can serve other builds.

## Build and run Calc

Install Yore’s packages with `bun install --frozen-lockfile`. Run the Skia and SDL build commands under **First setup** in the [native desktop manual](../../../../docs/native-desktop-manual.md). With those two caches in their documented locations, run the following from the same shell.

```sh
export SKIA_CACHE="$HOME/Library/Caches/Yore Native/skia"
export SDL_SOURCE="$HOME/Library/Caches/Yore Native/sdl3-3.4.16/SDL3-3.4.16"
export SDL_SHARED="$HOME/Library/Caches/Yore Native/sdl3-3.4.16/install"
export SKIA_FRAME_CACHE="$work/frame-cache"
export YOGA_SOURCE_ARCHIVE="$work/yoga.tar.gz"
curl -fL https://codeload.github.com/react/yoga/tar.gz/f42d532527974a4504e644f6836946ad108d4133 \
  -o "$YOGA_SOURCE_ARCHIVE"
bun scripts/native/scriptc/skia/prove.mjs "$work/skia"
bun scripts/native/scriptc/probes/yoga-layout/build.mjs "$work/yoga"
bun scripts/native/scriptc/calc/build.ts "$work/skia/renderer.ffi.json" "$work/app" "$work/yoga/ffi.json"
cp "$work/app/calc" ./calc
otool -L ./calc
./calc
```

The Skia and Yoga commands build and exercise the two static interfaces. The last build embeds the assets and invokes ScriptC with Node islands disabled. Only `calc` needs to travel. To check the input path, type `7-2=` to display `5`, then click `+`, `4` and `=` to display `9`. Close the macOS window to exit.

Click the inner Calc title to open the command palette. The standalone window has no desktop-shell commands, so the list opens empty. Press Escape to dismiss the palette and return keyboard input to the calculator. The earlier compiler revision `dff8e569c` terminated during palette construction when resolving an inherited ListView method. The pinned revision includes the fix.
