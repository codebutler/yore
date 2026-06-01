// Barrel for the primitive surface. One primitive per file under ./primitives/
// (box, text, image, canvas, input, textarea, checkbox, radio, range,
// native-select, file-input); the shared inert-spec builder + sandbox-invariant
// doc live in ./primitives/spec.ts. This barrel preserves the `../primitives.ts`
// (and `pc-ui`) import surface — importers don't change when a primitive moves.
//
// Each primitive returns INERT spec DATA, never a DOM node — see ./primitives/
// spec.ts for the CRITICAL SANDBOX INVARIANT.
export { Box } from "./primitives/box.tsx";
export type { BoxProps } from "./primitives/box.tsx";
export { Text } from "./primitives/text.tsx";
export type { TextProps } from "./primitives/text.tsx";
export { Image } from "./primitives/image.tsx";
export type { ImageProps } from "./primitives/image.tsx";
export { Canvas } from "./primitives/canvas.tsx";
export type { CanvasProps } from "./primitives/canvas.tsx";
export { Input } from "./primitives/input.tsx";
export type { InputProps } from "./primitives/input.tsx";
export { TextArea } from "./primitives/textarea.tsx";
export type { TextAreaProps } from "./primitives/textarea.tsx";
export { Checkbox } from "./primitives/checkbox.tsx";
export type { CheckboxProps } from "./primitives/checkbox.tsx";
export { Radio } from "./primitives/radio.tsx";
export type { RadioProps } from "./primitives/radio.tsx";
export { Range } from "./primitives/range.tsx";
export type { RangeProps } from "./primitives/range.tsx";
export { NativeSelect } from "./primitives/native-select.tsx";
export type { NativeSelectProps } from "./primitives/native-select.tsx";
export { FileInput } from "./primitives/file-input.tsx";
export type { FileInputProps } from "./primitives/file-input.tsx";

export type { ElementSpec } from "./types.ts";
export type { NativeSelectOption } from "./types.ts";
