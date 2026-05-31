// The `pc-ui` module specifier (resolved by the SES module map).
// Phase 0: primitives + minimal Window/Label stubs. Phase 1 expands to the
// full 10-primitive set + real widgets.
export { Box, Text } from "./primitives.ts";
export { For, Show, createSignal, createEffect } from "/vendor/solid/solid.mjs";
export { Window, Label } from "./phase0-stubs.ts";
