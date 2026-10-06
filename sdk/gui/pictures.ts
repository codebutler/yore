// pictures.ts — the toolkit's Pictures group, a Wren module of its own
// ("gui/pictures") so a program that draws nothing does not compile it, and
// gui/toolkit stays within its line budget. TypeScript imports these from
// toolkit.ts, which re-exports this file.

/**
 * Pictures: `Canvas` (painted with `gui/drawing`'s Painter), `Image`, `Img`, `PictureBox`, `Shape`, `Line`, `Icon`, `Glyph`, `LcdDevice` and `AssistantCharacter` — the Toolbox's Pictures group.
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them.
 *
 * @example
 * ```wren
 * import "gui/pictures" for Canvas, Icon
 * var canvas = Canvas.new()
 * var star = Icon.new("star")
 * ```
 *
 * @example
 * ```ts
 * import { Canvas, Icon } from "../../sdk/gui/toolkit.ts";
 * const canvas = new Canvas();
 * const star = new Icon("star");
 * ```
 *
 * @wren-service
 */
export {
  Canvas,
  type CanvasPaintEvent,
  type CanvasUpdateEvent,
} from "./internal/widgets/canvas.ts";
export {
  Glyph,
  type GlyphComposite,
  type GlyphIcon,
  type GlyphMetrics,
  type GlyphOptions,
  type GlyphSpec,
} from "./internal/widgets/glyph.ts";
export { Icon } from "./internal/widgets/icon.ts";
export { Image } from "./internal/widgets/image.ts";
export { Img } from "./internal/widgets/img.ts";
export { PictureBox } from "./internal/widgets/picture-box.ts";
export { Line, type LineDirection } from "./internal/widgets/line.ts";
export { Shape, type ShapeFigure } from "./internal/widgets/shape.ts";
export { LcdDevice, type LcdDeviceAction } from "./internal/widgets/lcd-device.ts";
export { AssistantCharacter } from "./internal/widgets/assistant-character.ts";
