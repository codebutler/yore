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

// ── HTML-element widgets ─────────────────────────────────────────────
// Plain semantic wrappers around the HTML tags apps reach for. Use
// these instead of h("div"), h("span"), h("aside"), etc.
export {
  Container,
  Span,
  Aside,
  Section,
  Main,
  Nav,
  Header,
  Footer,
  Heading,
  Paragraph,
  Pre,
  Code,
  Strong,
  Em,
  Divider,
  Anchor,
  List,
  ListItem,
  Details,
  Summary,
  FieldLabel,
  Form,
  HTMLTable,
  THead,
  TBody,
  TR,
  TH,
  TD,
} from "./widgets/element.js";

// ── Form widgets ─────────────────────────────────────────────────────
export { Canvas } from "./widgets/canvas.js";
export { Checkbox } from "./widgets/checkbox.js";
export { Radio } from "./widgets/radio.js";
export { Select } from "./widgets/select.js";
export { TextField } from "./widgets/text-field.js";
export { TextArea } from "./widgets/text-area.js";
export { Slider } from "./widgets/slider.js";

// ── Media widgets ────────────────────────────────────────────────────
export { Iframe, Video, Audio, Progress, Color, Img } from "./widgets/media.js";
export { Webview } from "./widgets/webview.js";

// ── OS-chrome wrappers (cb-* custom elements) ───────────────────────
export { Tabs } from "./widgets/tabs.js";
export { Sidebar } from "./widgets/sidebar.js";
export { Toolbar, ToolButton, MenuButton } from "./widgets/toolbar.js";
export { Statusbar } from "./widgets/statusbar.js";
export { Empty } from "./widgets/empty.js";
export { ShareStatus } from "./widgets/share-status.js";
export { Tree } from "./widgets/tree.js";
export { Table } from "./widgets/table.js";
