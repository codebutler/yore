// pc-ui-dom — DOM-targeting backend for pc-ui. Public re-exports.
//
// Architecture (see docs/pc-ui-plan.md for the full picture):
//   * Apps program against pc-ui widgets (props-only call shape).
//   * Apps openly use Solid for state + effects (createMutable,
//     createSignal, onMount, onCleanup, createEffect).
//   * pc-ui-dom is ONE renderer; future pc-ui-{native,canvas,imgui}
//     siblings will expose the same widget surface via different
//     solid-js/universal callback sets.
//   * Each widget is its own directory carrying its impl + style.css.
//     Importing this barrel evaluates every widget module and adopts
//     every widget's stylesheet into the app's shadow root.
//   * Single component function per app; lifecycle + shell-integration
//     via hooks called inside the component (useKeyHandler, …).

export { defineApp } from "./define-app.js";
export { useKeyHandler } from "./use-key-handler.js";
export { defineWidget } from "./define-widget.js";

// Apps load their own style.css via importCss(import.meta.url, "./style.css")
// and pass the resulting sheet to defineApp's styles config. App-specific
// variants live in the app's own CSS — the library only ships universal
// variants (display/heading/caption on Label, subtle/primary on Button).
export { importCss } from "../../css-import.js";

export { VStack } from "./vstack/index.js";
export { HStack } from "./hstack/index.js";
export { ZStack } from "./zstack/index.js";
export { Grid } from "./grid/index.js";
export { Spacer } from "./spacer/index.js";
export { Padding } from "./padding/index.js";
export { Label } from "./label/index.js";
export { Button } from "./button/index.js";
export { Icon } from "./icon/index.js";
export { Canvas } from "./canvas/index.js";
export { Webview } from "./webview/index.js";

// Grid track-spec helpers. Apps that need richer track templates than
// `cols: N` (e.g. mixed fr/px/auto, minmax) import these:
//   Grid({ cols: [fr(1), px(120), minmax(px(100), fr(2)), auto()] }, …)
export { fr, px, percent, minmax, auto } from "../pc-ui-recipes/grid.js";
