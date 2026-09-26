# Try the native desktop on macOS

From the repository root:

```sh
bun run native:desktop
```

The launcher rebuilds and verifies the native helper and full catalog bundle,
then opens a desktop with a Start menu and taskbar. Click **Start**, scroll the
application list, and select an app. Calc, Reversi, and Brush are verified with
this shell. The complete catalog is listed; apps requiring unavailable host
capabilities display a launch error.

Click a task button to activate its window. Click the active task again to
minimize it; click once more to restore it. Minimization keeps the process and
window alive. The rendered window's minimize and close controls use the same
window manager. Dirty Brush draft deletion requires a confirmation service
that is not available in the native host, so that close action refuses deletion.

To save and quit, close the **outer macOS window** with its red close button.
Wait for `Clean shutdown complete` before relaunching. The shell starts with an
empty taskbar; opening Brush restores its saved draft from the same profile.

The desktop profile is separate from the single-app Brush test profile:

```text
~/Library/Application Support/Yore Native Test/desktop-profile
```

Choose another named test profile without deleting existing data:

```sh
bun run native:desktop --profile "$HOME/Library/Application Support/Yore Native Test/desktop-trial"
```

The native toolchain and pinned SDL build are required. On first setup, pass
`--sdl-build /absolute/path/to/sdl-build`; subsequent launches reuse that SDL
dependency but rebuild project code. See the [native helper README](../sdk/platform/native/macos-helper/README.md).

This milestone provides desktop surfaces, a catalog launcher, window switching,
and durable application storage. It does not yet provide the browser shell's
tray, desktop icons, Run dialog, virtual desktops, title menus, maximize/snap,
sharing, or export UI. Native keyboard shortcuts, text/IME, accessibility, and
outside-window pointer capture remain unfinished. Automated app interaction
uses the real CPU Skia renderer and pointer router; the packaged SDL check
proves boot, resize, presentation, and clean shutdown, not physical input.

After packaging, the existing bounded native probe can check shell boot,
resize, presentation, and shutdown without injecting input:

```sh
YORE_NATIVE_DESKTOP_SHELL=1 bun scripts/native/probe-macos-helper-phase2-desktop.mjs
```

It verifies the package record and writes evidence under `/private/tmp`.
