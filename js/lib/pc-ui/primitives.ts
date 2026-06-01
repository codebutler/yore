// Barrel for the primitive surface. One primitive per file under ./primitives/
// (box, text, image, canvas, input, textarea, checkbox, radio, range,
// native-select, file-input); the shared inert-spec builder + sandbox-invariant
// doc live in ./primitives/spec.ts. This barrel preserves the `../primitives.ts`
// (and `pc-ui`) import surface — importers don't change when a primitive moves.
//
// Each primitive returns INERT spec DATA, never a DOM node — see ./primitives/
// spec.ts for the CRITICAL SANDBOX INVARIANT.
export { Box } from "./primitives/box.ts";
export type { BoxProps } from "./primitives/box.ts";
export { Text } from "./primitives/text.ts";
export type { TextProps } from "./primitives/text.ts";
export { Image } from "./primitives/image.ts";
export type { ImageProps } from "./primitives/image.ts";
export { Canvas } from "./primitives/canvas.ts";
export type { CanvasProps } from "./primitives/canvas.ts";
export { Input } from "./primitives/input.ts";
export type { InputProps } from "./primitives/input.ts";
export { TextArea } from "./primitives/textarea.ts";
export type { TextAreaProps } from "./primitives/textarea.ts";
export { Checkbox } from "./primitives/checkbox.ts";
export type { CheckboxProps } from "./primitives/checkbox.ts";
export { Radio } from "./primitives/radio.ts";
export type { RadioProps } from "./primitives/radio.ts";
export { Range } from "./primitives/range.ts";
export type { RangeProps } from "./primitives/range.ts";
export { NativeSelect } from "./primitives/native-select.ts";
export type { NativeSelectProps } from "./primitives/native-select.ts";
export { FileInput } from "./primitives/file-input.ts";
export type { FileInputProps } from "./primitives/file-input.ts";

export type { ElementSpec } from "./types.ts";
export type { NativeSelectOption } from "./types.ts";
