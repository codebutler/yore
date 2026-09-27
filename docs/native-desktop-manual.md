# Try the native desktop on macOS

The current launcher still uses the earlier CanvasKit CPU/SDL presentation
path. Compiled native Skia with direct Metal presentation is under investigation;
this command does not yet exercise that GPU backend.

From the repository root:

```sh
bun run native:desktop
```

The launcher loads TypeScript and assets directly from this checkout, without
bundling or copying them. It compiles the native helper and addon only when
native build inputs change, then opens a desktop using the web shell's actual
Start menu, Quick Launch, task buttons, clock, and Show Desktop implementations. Click **Start**,
hover a category to open its submenu, and select an app. Calc, Reversi, and Brush
are verified through this shared composition. The complete catalog is listed; apps requiring unavailable host
capabilities display a launch error.

Click a task button to activate its window. Click the active task again to
minimize it; click once more to restore it. Minimization keeps the process and
window alive. The rendered window's minimize and close controls use the same
window manager. Dirty Brush draft deletion requires a confirmation service
that is not available in the native host, so that close action refuses deletion.

Use an app's secondary-click menu to pin it to Quick Launch. Pins and their order
persist in the desktop profile. Native profiles do not yet seed the browser's
default pins; file and folder pins report unavailable opening services.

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
dependency. JavaScript/TypeScript and asset edits take effect on the next launch;
only native source/toolchain changes require compilation. Development is currently
restart-based, not live reload. Packaging remains a separate distribution workflow. See the [native helper README](../sdk/platform/native/macos-helper/README.md).

This milestone provides the shared categorized launcher and taskbar, window
switching, Show Desktop, and durable application storage. Native composition
still omits tray, workspace and volume controls, task previews,
desktop icons, and wallpaper. File opening, Run, Lock, Log Off, and maximize
actions report unavailable services. Native document title menus, rename,
sharing, and export are also unavailable. Native keyboard shortcuts, text/IME, accessibility, and
outside-window pointer capture remain unfinished. Automated app interaction
uses the real CPU Skia renderer and pointer router; the packaged SDL check
proves boot, resize, presentation, and clean shutdown, not physical input.

After packaging, the existing bounded native probe can check shell boot,
resize, presentation, and shutdown without injecting input:

```sh
YORE_NATIVE_DESKTOP_SHELL=1 bun scripts/native/probe-macos-helper-phase2-desktop.mjs
```

It verifies the package record and writes evidence under `/private/tmp`.
