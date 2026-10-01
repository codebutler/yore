# Try native Brush on macOS

After the [native desktop setup](native-desktop-manual.md), run:

```sh
bun run native:brush
```

This boots the same shared desktop and requests Brush through the normal
catalog. **The current GPU host rejects Brush document presentation** with
`This renderer does not provide modal, sheet, or document window presentation`.
The real launcher check exits with that error after awaited cleanup. Brush GUI
painting, document mount and reopen are not validated by this cut; native
byte-level restore/fill/snapshot/PNG integration tests pass.
The host uses Bun FFI, compiled Skia and Metal GPU presentation. TypeScript and
assets load directly from this checkout, without bundling or copying. Native
source or toolchain changes trigger compilation; TypeScript/assets are picked up on restart.
No test stroke or automatic resize is injected.

The separate durable Brush test profile is:

```text
~/Library/Application Support/Yore Native Test/brush-profile
```

Choose another named profile for a separate launch attempt without deleting
existing data:

```sh
bun run native:brush --profile "$HOME/Library/Application Support/Yore Native Test/brush-trial-2"
```

Use `--skia-cache <verified-cache>` and `--sdl <SDL3-install>` when dependencies
are outside the default cache. The SDL location is remembered by the native
build manifest after the first compilation. Missing or changed dependencies
stop launch; there is no CPU-renderer fallback or runtime download.

Native IME, text-selection clipboard and some document/modal presentation
services remain unfinished. The rendered document close control follows normal
app policy, including confirmation where required; an unavailable confirmation
service must not silently discard a draft. Outer-window shutdown saves and
awaits cleanup.

Earlier CanvasKit CPU/SDL helper and packaged-probe results are historical.
They do not validate this GPU launcher. Packaging remains a separate workflow.
