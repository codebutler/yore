// pc-ui-dom — DOM backend for pc-ui.
//
// Public surface re-exports the universal widgets from js/lib/pc-ui/.
// Backend-specific bits exported here:
//
//   * defineApp / useKeyHandler / importCss — shell integration.
//   * h                                     — bound hyperscript
//                                             primitives.js uses to
//                                             build DOM trees.
//   * Canvas                                — <canvas> escape hatch
//                                             with reactive draw
//                                             callback (DOM-only).
//
// Apps don't import widgets from this file directly — they import
// "pc-ui" (the import-map specifier) which resolves here OR to
// pc-ui-canvas depending on the host page.

export { defineApp } from "./define-app.js";
export { useKeyHandler } from "./use-key-handler.js";
export { importCss } from "../../css-import.js";
export { h } from "./renderer.js";

// Universal widget surface, shared with pc-ui-canvas.
export { Box, Text, Image } from "../pc-ui/primitives.js";
export { VStack, HStack, Grid } from "../pc-ui/widgets/stack.js";
export { Label } from "../pc-ui/widgets/label.js";
// DOM-specific Button (real <button>) overrides the universal Box-
// backed Button that pc-ui-canvas still re-exports as its fallback.
export { Button } from "./widgets/button.js";
export { Icon } from "../pc-ui/widgets/icon.js";
// Track-spec helpers (fr/px/percent/minmax/auto) live in
// pc-ui-recipes/grid.js. Not re-exported here — no app uses them
// today; the `cols: N` shorthand covers every call site.

// DOM-only widgets. The universal pc-ui surface doesn't ship these
// (they wrap native DOM primitives — <canvas>, <input>, <select>);
// the canvas backend exports same-name stubs so apps that import
// them from "pc-ui" don't fail to resolve.
export { Canvas } from "./widgets/canvas.js";
export { Checkbox } from "./widgets/checkbox.js";
export { Radio } from "./widgets/radio.js";
export { Select } from "./widgets/select.js";
export { TextField } from "./widgets/text-field.js";
export { TextArea } from "./widgets/text-area.js";
export { Slider } from "./widgets/slider.js";
// OS-chrome custom-element wrappers — keep apps off the raw <cb-*> tag
// names + their custom-event contracts.
export { Tabs } from "./widgets/tabs.js";
export { Sidebar } from "./widgets/sidebar.js";
export { Toolbar, ToolButton, MenuButton } from "./widgets/toolbar.js";
export { Statusbar } from "./widgets/statusbar.js";
