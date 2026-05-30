// pc-ui — universal widget surface. Apps import widgets from this
// barrel via the "pc-ui" import-map specifier. Both backends
// (pc-ui-canvas, pc-ui-dom) consume the same primitive trees these
// widgets produce.
//
// `defineApp` and `useKeyHandler` are backend-specific (cb-window
// integration, font init, surface management). They're re-exported
// from the backend's own barrel via dynamic resolution in the
// import map; this file does NOT export them.

export { Box, Text, Image } from "./primitives.js";

export { VStack, HStack, Grid } from "./widgets/stack.js";
export { Label } from "./widgets/label.js";
export { Button } from "./widgets/button.js";
export { Icon } from "./widgets/icon.js";

// Grid track-spec helpers — same shape both backends honor.
export { fr, px, percent, minmax, auto } from "../pc-ui-recipes/grid.js";
