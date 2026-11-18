// values.ts — the toolkit's Values widgets, a Wren module of their own
// ("gui/values") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Controls that show or pick a value: `Slider`, `Progress`, and `ColorPicker` in the Toolbox's Values group, plus the shared `ColorPickerPanel`.
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them.
 *
 * @example
 * ```wren
 * import "gui/values" for Slider
 * var volume = Slider.new(50, 0, 100)
 * ```
 *
 * @example
 * ```ts
 * import { Slider } from "../../sdk/gui/toolkit.ts";
 * const volume = new Slider(50, 0, 100);
 * ```
 *
 * @wren-service
 */
export { Progress } from "./internal/widgets/progress.ts";
export {
  Slider,
  type SliderCause,
  type SliderMark,
  type SliderMarkTone,
  type SliderSegment,
} from "./internal/widgets/slider.ts";
export { ColorPicker } from "./internal/widgets/color-picker.ts";
export {
  ColorPickerPanel,
  type ColorChange,
  type ColorPickerPanelOptions,
  type ColorPickerPhase,
  type ColorPickerThemeEntry,
} from "./internal/widgets/color-picker-panel.ts";
