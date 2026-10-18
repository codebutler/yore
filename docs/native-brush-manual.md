# Try native Brush on macOS

After the [native desktop setup](native-desktop-manual.md), run:

```sh
bun run native:brush
```

This boots the same shared desktop and requests Brush through the normal
catalog. Document windows, modal dialogs, parent-owned sheets and grouped
windows now use the shared semantic presentation transaction. A real Metal
regression opens a saved Brush document, draws through synthetic shared pointer
input, awaits quit/save, and reopens in a fresh Bun process with the same SQLite
file ID and exact PNG bytes. The decoded PNG contains the drawn stroke.
This is not physical HID or complete document-dialog acceptance.
See [window presentation evidence](native-window-presentation.md).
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

Native text editing/IME and selection-aware clipboard remain unfinished. Native
`/Home` document version sessions persist in SQLite, including named checkpoints
and restore. Filename-entry and rename journeys still depend on native
editing; Text explicitly rejects its unsupported code-editor surface. The rendered document close control follows normal
app policy, including confirmation where required; an unavailable confirmation
service must not silently discard a draft. Outer-window shutdown saves and
awaits cleanup.

Earlier CanvasKit CPU/SDL helper and packaged-probe results are historical.
They do not validate this GPU launcher. Packaging remains a separate workflow.

Brush paints through the same closed Painter commands on the browser and native
hosts. Pixel read/write operations copy straight RGBA bytes: undo and resize
must preserve every channel, including hidden RGB under zero alpha. Flood fill
compares all four channels in the shared pure pixel algorithm. The renderer owns
image decoding, PNG encoding, and all Skia resources; applications receive no
CanvasKit surface or vendor object.

The focused raster regressions are `apps/brush/strokes.test.ts`,
`apps/brush/brush-window-skia.test.ts`, `sdk/platform/renderer/skia-canvas.test.ts`
and `scripts/native/skia-brush.test.ts`. The last requires a current
`YORE_SKIA_FFI_LIBRARY`; `scripts/native/shared-filesystem-gpu.test.ts` also
requires `YORE_SKIA_GPU_TESTS=1` for its real Metal save/reopen journey.
