// The `pc-ui` module specifier (resolved by the SES module map).
// Phase 1: the full 10-primitive port surface + styled() factory + the
// foundation widgets (VStack/HStack/Grid, Label, Icon, Button, Tooltip). Only
// `Window` remains a Phase-0 stub until Task 8 replaces it with the real widget.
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

// ── Foundation widgets (Phase 1) ─────────────────────────────────────────────
// Thin compositions over the primitives above. Each returns an inert ElementSpec.
export { VStack, HStack, Grid } from "./widgets/stack.ts";
export type { StackProps, GridProps } from "./widgets/stack.ts";
export { Label } from "./widgets/label.ts";
export type { LabelProps, LabelVariant, LabelSize } from "./widgets/label.ts";
export { Icon } from "./widgets/icon.ts";
export type { IconProps } from "./widgets/icon.ts";
export { Button } from "./widgets/button.ts";
export type { ButtonProps, ButtonVariant, ButtonSize } from "./widgets/button.ts";
export { Tooltip } from "./widgets/tooltip.ts";
export type { TooltipProps } from "./widgets/tooltip.ts";

export { Window } from "./phase0-stubs.ts";
