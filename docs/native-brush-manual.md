# Try native Brush on macOS

The current launcher still uses the earlier CanvasKit CPU/SDL presentation
path. Compiled native Skia with direct Metal presentation is under investigation;
this command does not yet exercise that GPU backend.

From the repository root:

```sh
bun run native:brush
```

The launcher reads TypeScript and assets directly from the current checkout,
opens Brush through the normal application catalog, and stays open while you
paint. It compiles the native helper and addon only when native build inputs
change; there is no JavaScript bundling or asset copying for development. It does not
draw a test stroke or resize the window automatically.

Use the mouse to select tools, colors, and brush sizes. Close the **outer macOS
window using its red close button** to save and exit. Wait for the terminal to
report `Clean shutdown complete`, then run the same command to reopen your
draft.

Drawings live in a separate persistent test profile:

```text
~/Library/Application Support/Yore Native Test/brush-profile
```

To try a separate blank profile without changing your existing drawings:

```sh
bun run native:brush --profile "$HOME/Library/Application Support/Yore Native Test/brush-trial-2"
```

This is an early native desktop. Keyboard shortcuts, IME, title menus, rename,
sharing, and export are not available. The close control inside the rendered
Brush window follows document deletion policy; native draft confirmation is
unavailable, so that action refuses to delete a draft. Use the outer macOS
close button to save and quit instead.

Native build inputs and helper/addon hashes are checked on each launch. A failed
build stops the launch. TypeScript and asset edits are picked up on the next
launch without compiling native code. This is restart-based development, not
live reload of the running process.

The native toolchain and pinned SDL dependency are required. On first setup,
pass `--sdl-build /absolute/path/to/sdl-build` after building SDL as documented
in [the native helper README](../sdk/platform/native/macos-helper/README.md).
Packaged distribution remains a separate build/package workflow.
