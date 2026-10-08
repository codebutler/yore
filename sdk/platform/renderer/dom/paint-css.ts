// CSS lowering of retained layout and paint values, shared by the DOM
// renderer's inline styles and its generated recipe stylesheet.
import type {
  BackgroundLayer,
  Insets,
  Length,
  PaintState,
  ShadowState,
  ThemeColor,
} from "../types.ts";
import { cssColor as color } from "./css-color.ts";

export function length(value: Length): string {
  switch (value.unit) {
    case "px":
      return `${value.value}px`;
    case "em":
      return `${value.value}em`;
    case "character":
      return `${value.value}ch`;
    case "percent":
      return `${value.value}%`;
    case "viewport-width":
      return `${value.value}vw`;
    case "viewport-height":
      return `${value.value}vh`;
    case "fraction":
      return `${value.value}fr`;
    case "calculation":
      return `calc(${length(value.left)} ${value.operator === "add" ? "+" : "-"} ${length(value.right)})`;
    case "environment":
      return `env(${value.name})`;
    case "none":
      return "none";
    case "fill":
      return "100%";
    case "content":
      return "fit-content";
    case "max-content":
      return "max-content";
    case "auto":
      return "auto";
  }
}

export function insets(value: Insets): string {
  return `${value.top}px ${value.right}px ${value.bottom}px ${value.left}px`;
}

export function linearGradient(
  value: PaintState["linearGradient"],
  stopColor: (value: ThemeColor) => string = color,
): string | undefined {
  if (!value || value.stops.length < 2) return undefined;
  const stops = value.stops
    .map(
      (stop) =>
        `${stopColor(stop.color)}${stop.position === undefined ? "" : ` ${stop.position}%`}`,
    )
    .join(", ");
  return `linear-gradient(${value.angleDegrees}deg, ${stops})`;
}

export function repeatingLinearGradient(
  value: PaintState["repeatingLinearGradient"],
  stopColor: (value: ThemeColor) => string = color,
): string | undefined {
  if (!value || value.stops.length < 2) return undefined;
  const stops = value.stops
    .map(
      (stop) =>
        `${stopColor(stop.color)}${stop.position === undefined ? "" : ` ${length(stop.position)}`}`,
    )
    .join(", ");
  return `repeating-linear-gradient(${value.angleDegrees}deg, ${stops})`;
}

export function radialGradient(
  value: PaintState["radialGradient"],
  stopColor: (value: ThemeColor) => string = color,
): string | undefined {
  if (!value || value.stops.length < 2) return undefined;
  const stops = value.stops
    .map(
      (stop) =>
        `${stopColor(stop.color)}${stop.position === undefined ? "" : ` ${stop.position}%`}`,
    )
    .join(", ");
  return `radial-gradient(${value.shape} at ${value.center[0]}% ${value.center[1]}%, ${stops})`;
}

// An opaque RGB stop is written without its alpha: Chrome blends a stop
// written `rgb(r g b / 1)` a shade differently from the same colour as `#rrggbb`
// or `rgb(r g b)` (measured: 1 in 255 across the LCD's glow).
function layerStopColor(value: ThemeColor): string {
  if ("light" in value)
    return `light-dark(${layerStopColor(value.light)}, ${layerStopColor(value.dark)})`;
  if ("rgb" in value && value.opacity === 1) return `rgb(${value.rgb.join(" ")})`;
  return color(value);
}

/** The `background-image` list of background layers, topmost first. An
 *  empty list is `none`. */
export function backgroundImage(layers: readonly BackgroundLayer[]): string {
  if (!layers.length) return "none";
  return layers
    .map((layer) =>
      "linear" in layer
        ? linearGradient(layer.linear, layerStopColor)
        : "repeatingLinear" in layer
          ? repeatingLinearGradient(layer.repeatingLinear, layerStopColor)
          : radialGradient(layer.radial, layerStopColor),
    )
    .join(",");
}

/** A `box-shadow` list. */
export function boxShadows(shadows: readonly ShadowState[]): string {
  return shadows
    .map(
      (shadow) =>
        `${shadow.inset ? "inset " : ""}${shadow.offsetX}px ${shadow.offsetY}px ${shadow.blur}px ${shadow.spread}px ${color(shadow.color)}`,
    )
    .join(",");
}

export function borderRadius(value: PaintState["radius"]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") return `${value}px`;
  if ("percent" in value) return `${value.percent[0]}% / ${value.percent[1]}%`;
  return `${value.topLeft}px ${value.topRight}px ${value.bottomRight}px ${value.bottomLeft}px`;
}

export function transform(value: PaintState["transform"]): string | undefined {
  if (!value) return undefined;
  const parts: string[] = [];
  if (value.translateX !== undefined || value.translateY !== undefined)
    parts.push(
      `translate(${typeof value.translateX === "number" ? `${value.translateX}px` : value.translateX ? length(value.translateX) : "0px"}, ${typeof value.translateY === "number" ? `${value.translateY}px` : value.translateY ? length(value.translateY) : "0px"})`,
    );
  if (value.scaleX !== undefined || value.scaleY !== undefined)
    parts.push(`scale(${value.scaleX ?? 1}, ${value.scaleY ?? value.scaleX ?? 1})`);
  if (value.rotateDegrees !== undefined) parts.push(`rotate(${value.rotateDegrees}deg)`);
  if (value.rotateYDegrees !== undefined) parts.push(`rotateY(${value.rotateYDegrees}deg)`);
  return parts.join(" ") || undefined;
}

/** The keyframes a `spin` animation runs: a flat turn, or a turn about the
 *  vertical axis in perspective. The `y` turn reads its distance and tilt
 *  from `--yore-spin-perspective` / `--yore-spin-tilt` on the element. */
export function spinKeyframes(axis: "z" | "y"): string {
  return axis === "z" ? "yore-retained-spin-z" : "yore-retained-spin-y";
}

export const SPIN_KEYFRAMES_CSS = `@keyframes yore-retained-spin-z { from { transform:rotate(0deg); } to { transform:rotate(360deg); } }
@keyframes yore-retained-spin-y { from { transform:perspective(var(--yore-spin-perspective)) rotateX(var(--yore-spin-tilt)) rotateY(0deg); } to { transform:perspective(var(--yore-spin-perspective)) rotateX(var(--yore-spin-tilt)) rotateY(360deg); } }`;
