# Try native Brush on macOS

From the repository root:

```sh
bun run native:brush
```

The launcher verifies the locally packaged native desktop, opens Brush through
the normal application catalog, and stays open while you paint. It does not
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

The command uses the verified package recorded in
`/private/tmp/yore-native-helper-phase2-sdl/package-catalog.json`. If that
temporary package is missing or stale, the launcher reports an error; it does
not silently run an unverified executable. Building/package setup is documented
in [the native helper README](../sdk/platform/native/macos-helper/README.md).
