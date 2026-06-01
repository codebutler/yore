// The `pc-ui` module specifier (resolved by the SES module map).
// Phase 1: the full 10-primitive port surface + styled() factory. Window/Label
// remain Phase-0 stubs until Task 8 replaces them with the real widgets.
export {
  Box, Text, Image, Canvas, Input, TextArea, Checkbox, Radio, Range,
  NativeSelect, FileInput,
} from "./primitives.ts";
export { styled } from "./styled.ts";
export type {
  ElementSpec, WidgetTree, StyleObject, StyleValue, Widget,
  StandardEventProps, BoxController, DragPayload, EffectAllowed, DropEffect,
} from "./types.ts";
export { For, Show, createSignal, createEffect } from "/vendor/solid/solid.mjs";
export { Window, Label } from "./phase0-stubs.ts";
