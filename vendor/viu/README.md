# viu for the Yore shell

`viu.wasm` is the real [viu](https://github.com/atanunq/viu) Rust command-line
image viewer, built from our maintained source fork. Both Terminal shell
backends expose it as `viu` and `/bin/viu`.

```sh
viu /Home/Documents/photo.jpg
viu -w 32 /Home/Documents/photo.png
cat /Home/Documents/photo.webp | viu -
viu -b -w 32 /Home/Documents/photo.png
viu -s /Home/Documents/animation.gif
```

It fits the terminal by default. Width/height flags use terminal cells. Ghostty
shows images through Kitty's direct stream transport; xterm uses colored
blocks. `-b` explicitly selects blocks, and `-s` selects a still GIF frame.

Compiled decoders: PNG, JPEG, GIF, WebP, BMP, ICO, PNM, TGA, TIFF, QOI. No SVG,
AVIF, OpenEXR, or HDR. Static images are tested; GIF playback is not guaranteed.
The viewer uses the existing WASI worker and VFS. There is no GLib, npm package,
ImageMagick, external runtime download, or application-specific import.

## Source and updates

The original upstreams are read-only provenance:

- CLI: `atanunq/viu` → maintained `codebutler/viu`, branch `wasi`.
- Renderer: `atanunq/viuer` → maintained `codebutler/viuer`, branch `wasi`.

**Build from source, never install an npm wrapper or copy a prebuilt binary.**
Generic fixes belong in the codebutler forks; this directory owns packaging
and notices. Never post issues, pull requests, or comments to original upstreams.
See the forks' `WASI.md` for the portable terminal and decoder configuration.

1. Fetch/review upstream source changes read-only. Update the appropriate
   `codebutler/*` fork and run its Rust tests plus a WASI build.
2. Publish viuer changes first. Pin its exact commit in viu's Cargo.toml and
   Cargo.lock, test, and publish viu. Do not leave local path dependencies.
3. Update `VIU_REF` and `VIUER_REF` in `build.sh`. It verifies the renderer pin
   against both Cargo files. Change the pinned Rust version deliberately.
4. Run `bash vendor/viu/build.sh` with rustup, Git, Python 3.11+, Node, and
   standard shell tools installed. It installs Rust 1.98.0/WASI if necessary,
   compiles with the committed lockfile, verifies the WASI-only imports, and
   regenerates the binary, applet list, licenses, and SOURCE.md.
5. Run `bun test sdk/system/kernel/internal/wasi/viu-wasi.test.ts`, then the
   real-browser `scripts/e2e/terminal-images.js` fixture through the pinned
   `bunx agent-browser`. Run the normal repository CI gates before pushing.
   Keep `docs/terminal.md` §23.12 and this usage guide accurate.

`SOURCE.md` and `THIRD-PARTY-LICENSES.txt` are generated. The latter includes
source notices from Cargo's target dependency graph. The artifact and all
notices are checked in, so normal app use and offline use need no build tools.
