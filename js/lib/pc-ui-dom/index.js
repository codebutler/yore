// pc-ui-dom — DOM backend for pc-ui.
//
// Public surface: defineApp / useKeyHandler / importCss + the widget
// catalog. Apps compose ONLY from widgets exported here. h() is
// exported as an escape hatch but apps shouldn't reach for it — if
// you need an HTML tag a widget doesn't cover, add a widget for it
// here. The widget set IS the public API; h() is implementation.
//
// Apps don't import widgets from this file directly — they import
// "pc-ui" (the import-map specifier) which resolves here OR to
// pc-ui-canvas depending on the host page.

export { defineApp } from "./define-app.js";
export { useKeyHandler } from "./use-key-handler.js";
export { importCss } from "../../css-import.js";
// h() is the renderer escape hatch — used by the widget impls + by
// the universal widgets in pc-ui/widgets. NOT an app-facing primitive.
// Compose widgets instead. If a tag isn't covered, add a widget.
export { h } from "./renderer.js";

// ── Universal widgets (shared with pc-ui-canvas) ─────────────────────
export { Box, Text, Image } from "../pc-ui/primitives.js";
export { VStack, HStack, Grid } from "../pc-ui/widgets/stack.js";
export { Label } from "../pc-ui/widgets/label.js";
export { Button } from "../pc-ui/widgets/button.js";
export { Icon } from "../pc-ui/widgets/icon.js";

// ── Composition helpers ──────────────────────────────────────────────
// styled(Base, baseStyle) — wrap any widget that takes `style: {}` and
// bake in a base style; the caller's style merges over it (including
// reactive thunks). For repeating named variations prefer a `variant`
// prop on the widget itself; see STYLE-CONVENTIONS.md.
export { styled } from "../pc-ui/styled.js";

// ── Form widgets ─────────────────────────────────────────────────────
export { Canvas } from "./widgets/canvas.js";
export { Checkbox } from "./widgets/checkbox.js";
export { Radio } from "./widgets/radio.js";
export { Select } from "./widgets/select.js";
export { TextField } from "./widgets/text-field.js";
export { TextArea } from "./widgets/text-area.js";
export { Slider } from "./widgets/slider.js";

// ── Media widgets ────────────────────────────────────────────────────
export { Video, Audio, Progress, Color, Img } from "./widgets/media.js";
export { Webview } from "./widgets/webview.js";
// SeekBar({ ariaLabel, onScrub, onScrubStart, onScrubEnd }) — factory
// returning { el, setMax, setValue, getValue, isScrubbing }. Imperative
// scrubbing bar, consumed by Amp + Flick.
export { SeekBar } from "./widgets/seek-bar.js";

// ── OS-chrome wrappers (cb-* custom elements) ───────────────────────
export { Window } from "./widgets/window.js";
export { StartMenu } from "./widgets/start-menu.js";
export { Tabs } from "./widgets/tabs.js";
export { Sidebar, SidebarSection, SidebarItem } from "./widgets/sidebar.js";
export { Toolbar, ToolButton, MenuButton } from "./widgets/toolbar.js";
export { Statusbar } from "./widgets/statusbar.js";
export { Empty } from "./widgets/empty.js";
export { ShareStatus } from "./widgets/share-status.js";
export { Tree } from "./widgets/tree.js";
export { Table } from "./widgets/table.js";
export {
  Taskbar,
  Tray,
  TrayIcon,
  TaskButton,
  StartButton,
  ShowDesktopButton,
  QuickLaunchIcon,
  Clock,
} from "./widgets/taskbar.js";
