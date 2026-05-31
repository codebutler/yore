// pc-ui-canvas — canvas/Skia backend for pc-ui.
//
// Public surface re-exports the universal widgets from js/lib/pc-ui/
// (apps and the DOM backend consume the same set). This barrel also
// exports:
//
//   * defineApp / useKeyHandler / importCss — backend-specific
//     shell-integration helpers.
//   * h                                     — bound hyperscript
//                                             escape hatch.
//
// Apps don't import widgets from this file directly — they import
// "pc-ui" (the import-map specifier) which resolves here OR to
// pc-ui-dom depending on the host page.
//
// Most DOM-shaped widgets (form inputs, OS-chrome custom elements,
// HTML semantic tags) stub to empty boxes here — canvas is parked
// and doesn't paint native chrome. The shared layout widgets
// (Box/VStack/HStack/Grid/Label/Button/Icon) work as expected.

import { h } from "./renderer.js";

export { defineApp } from "./define-app.js";
export { useKeyHandler } from "./use-key-handler.js";
export { importCss } from "../../css-import.js";
export { h };

// ── Universal widgets (shared with pc-ui-dom) ────────────────────────
export { Box, Text, Image } from "../pc-ui/primitives.js";
export { VStack, HStack, Grid } from "../pc-ui/widgets/stack.js";
export { Label } from "../pc-ui/widgets/label.js";
export { Button } from "../pc-ui/widgets/button.js";
export { Icon } from "../pc-ui/widgets/icon.js";

// ── Canvas — has native canvas-backend rendering via paint.js ───────
/** @param {any} props */
export function Canvas(props) {
  return h("canvas", {
    width: props.width,
    height: props.height,
    draw: props.draw,
  });
}

// ── Empty-box stubs for DOM-only widgets ─────────────────────────────
const stub = () => h("box", { style: null });
const stubChildren = (_props, ...children) => h("box", { style: null }, ...(children || []));

// HTML-element widgets (semantic wrappers).
export const Container = stubChildren;
export const Span = stubChildren;
export const Aside = stubChildren;
export const Section = stubChildren;
export const Main = stubChildren;
export const Nav = stubChildren;
export const Header = stubChildren;
export const Footer = stubChildren;
export const Heading = stubChildren;
export const Paragraph = stubChildren;
export const Pre = stubChildren;
export const Code = stubChildren;
export const Strong = stubChildren;
export const Em = stubChildren;
export const Divider = stub;
export const Anchor = stubChildren;
export const List = stubChildren;
export const ListItem = stubChildren;
export const Details = stubChildren;
export const Summary = stubChildren;
export const FieldLabel = stubChildren;
export const Form = stubChildren;
export const HTMLTable = stubChildren;
export const THead = stubChildren;
export const TBody = stubChildren;
export const TR = stubChildren;
export const TH = stubChildren;
export const TD = stubChildren;

// Form widgets.
export const Checkbox = stub;
export const Radio = stub;
export const Select = stub;
export const TextField = stub;
export const TextArea = stub;
export const Slider = stub;

// Media widgets.
export const Iframe = stub;
export const Video = stub;
export const Audio = stub;
export const Progress = stub;
export const Color = stub;
export const Img = stub;
export const Webview = stub;

// OS chrome.
export const Tabs = stub;
export const Sidebar = stub;
export const Toolbar = stubChildren;
export const ToolButton = stubChildren;
export const MenuButton = stubChildren;
export const Statusbar = stubChildren;
export const Empty = stubChildren;
export const ShareStatus = stub;
export const Tree = stub;
export const Table = stub;
