// CSS lowering of retained layout and paint values, shared by the DOM
// renderer's inline styles and its generated recipe stylesheet.
import { ANIMATION_FRAMES } from "../animation-frames.ts";
import type { Insets, LayoutState, Length, PaintState, ShadowState } from "../types.ts";
import { cssColor as color } from "./css-color.ts";

export function length(value: Length): string {
  switch (value.unit) {
    case "px":
      return `${String(value.value)}px`;
    case "em":
      return `${String(value.value)}em`;
    case "character":
      return `${String(value.value)}ch`;
    case "percent":
      return `${String(value.value)}%`;
    case "viewport-width":
      return `${String(value.value)}vw`;
    case "viewport-height":
      return `${String(value.value)}vh`;
    case "fraction":
      return `${String(value.value)}fr`;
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
    case "min-content":
      return "min-content";
    case "auto":
      return "auto";
  }
}

/** `align-items` for a layout's `align`. */
export function alignItems(value: NonNullable<LayoutState["align"]>): string {
  return value === "start" || value === "end" ? `flex-${value}` : value;
}

const JUSTIFY_CONTENT = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  between: "space-between",
  around: "space-around",
} as const;

/** `justify-content` for a layout's `justify`. */
export function justifyContent(value: NonNullable<LayoutState["justify"]>): string {
  return JUSTIFY_CONTENT[value];
}

const ALIGN_CONTENT = {
  start: "start",
  center: "center",
  end: "end",
  stretch: "stretch",
  between: "space-between",
  around: "space-around",
} as const;

/** `align-content` for a layout's `contentAlign`. */
export function alignContent(value: NonNullable<LayoutState["contentAlign"]>): string {
  return ALIGN_CONTENT[value];
}

export function insets(value: Insets): string {
  return `${String(value.top)}px ${String(value.right)}px ${String(value.bottom)}px ${String(value.left)}px`;
}

export function linearGradient(value: PaintState["linearGradient"]): string | undefined {
  if (!value || value.stops.length < 2) return undefined;
  const stops = value.stops
    .map(
      (stop) =>
        `${color(stop.color)}${stop.position === undefined ? "" : ` ${String(stop.position)}%`}`,
    )
    .join(", ");
  return `linear-gradient(${String(value.angleDegrees)}deg, ${stops})`;
}

export function repeatingLinearGradient(
  value: PaintState["repeatingLinearGradient"],
): string | undefined {
  if (!value || value.stops.length < 2) return undefined;
  const stops = value.stops
    .map(
      (stop) =>
        `${color(stop.color)}${stop.position === undefined ? "" : ` ${length(stop.position)}`}`,
    )
    .join(", ");
  return `repeating-linear-gradient(${String(value.angleDegrees)}deg, ${stops})`;
}

export function radialGradient(value: PaintState["radialGradient"]): string | undefined {
  if (!value || value.stops.length < 2) return undefined;
  const stops = value.stops
    .map(
      (stop) =>
        `${color(stop.color)}${stop.position === undefined ? "" : ` ${String(stop.position)}%`}`,
    )
    .join(", ");
  return `radial-gradient(${value.shape} at ${String(value.center[0])}% ${String(value.center[1])}%, ${stops})`;
}

/** A `box-shadow` list. */
export function boxShadows(shadows: readonly ShadowState[]): string {
  return shadows
    .map(
      (shadow) =>
        `${shadow.inset ? "inset " : ""}${String(shadow.offsetX)}px ${String(shadow.offsetY)}px ${String(shadow.blur)}px ${String(shadow.spread)}px ${color(shadow.color)}`,
    )
    .join(",");
}

export function borderRadius(value: PaintState["radius"]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") return `${String(value)}px`;
  return `${String(value.topLeft)}px ${String(value.topRight)}px ${String(value.bottomRight)}px ${String(value.bottomLeft)}px`;
}

export function transform(value: PaintState["transform"]): string | undefined {
  if (!value) return undefined;
  const parts: string[] = [];
  if (value.translateX !== undefined || value.translateY !== undefined)
    parts.push(
      `translate(${typeof value.translateX === "number" ? `${String(value.translateX)}px` : value.translateX ? length(value.translateX) : "0px"}, ${typeof value.translateY === "number" ? `${String(value.translateY)}px` : value.translateY ? length(value.translateY) : "0px"})`,
    );
  if (value.scaleX !== undefined || value.scaleY !== undefined)
    parts.push(`scale(${String(value.scaleX ?? 1)}, ${String(value.scaleY ?? value.scaleX ?? 1)})`);
  if (value.rotateDegrees !== undefined) parts.push(`rotate(${String(value.rotateDegrees)}deg)`);
  if (value.rotateYDegrees !== undefined) parts.push(`rotateY(${String(value.rotateYDegrees)}deg)`);
  return parts.join(" ") || undefined;
}

/** The keyframes a `spin` animation runs: a flat turn, or a turn about the
 *  vertical axis in perspective. The `y` turn reads its distance and tilt
 *  from `--yore-spin-perspective` / `--yore-spin-tilt` on the element. */
export function spinKeyframes(axis: "z" | "y"): string {
  return axis === "z" ? "yore-retained-spin-z" : "yore-retained-spin-y";
}

/** The looping widget animations' keyframes, from the table Skia samples
 *  too (animation-frames.ts): start, middle and end frames of each. */
const threeFrames = (name: string, frame: (i: number) => string) =>
  `@keyframes ${name} { 0% { ${frame(0)} } 50% { ${frame(1)} } 100% { ${frame(2)} } }`;
export const LOOP_KEYFRAMES_CSS = [
  "@keyframes yore-retained-marquee { from { transform:translateX(0); } to { transform:translateX(-50%); } }",
  threeFrames(
    "yore-retained-pulse",
    (i) => `opacity:${String(ANIMATION_FRAMES.pulse.opacity[i])};`,
  ),
  threeFrames(
    "yore-widget-attention",
    (i) =>
      `opacity:${String(ANIMATION_FRAMES.attention.opacity[i])}; transform:scale(${String(ANIMATION_FRAMES.attention.scale[i])});`,
  ),
  threeFrames(
    "yore-widget-background-pulse",
    (i) =>
      `background-color:var(${ANIMATION_FRAMES["background-pulse"].mix[i] ? "--yore-animation-to" : "--yore-animation-from"});`,
  ),
].join("\n");

export const SPIN_KEYFRAMES_CSS = `@keyframes yore-retained-spin-z { from { transform:rotate(0deg); } to { transform:rotate(360deg); } }
@keyframes yore-retained-spin-y { from { transform:perspective(var(--yore-spin-perspective)) rotateX(var(--yore-spin-tilt)) rotateY(0deg); } to { transform:perspective(var(--yore-spin-perspective)) rotateX(var(--yore-spin-tilt)) rotateY(360deg); } }`;

/** The note-pad lines (`ruledLines`) over `background`, one per line box of
 *  `lineHeight`, scrolling with the content (`local`). */
export function ruledBackground(
  lines: NonNullable<PaintState["ruledLines"]>,
  lineHeight: NonNullable<PaintState["typography"]>["lineHeight"],
  background: PaintState["background"],
): string {
  const pitch =
    typeof lineHeight === "number"
      ? `${String(lineHeight)}em`
      : lineHeight !== undefined && lineHeight !== "normal" && lineHeight.unit === "px"
        ? length(lineHeight)
        : undefined;
  if (pitch === undefined) throw new Error("ruled lines need a numeric or pixel line height");
  const ink = color(lines.color);
  return (
    `repeating-linear-gradient(to bottom, transparent 0, transparent calc(${pitch} - 1px), ` +
    `${ink} calc(${pitch} - 1px), ${ink} ${pitch}) 0 ${String(lines.offset)}px repeat local, ` +
    (background ? color(background) : "transparent")
  );
}

/** The faint cell grid (`gridLines`): `background-image` and `background-size`. */
export function gridLineBackground(lines: NonNullable<PaintState["gridLines"]>): {
  image: string;
  size: string;
} {
  const ink = color(lines.color);
  return {
    image: `linear-gradient(to right, ${ink} 1px, transparent 1px),linear-gradient(to bottom, ${ink} 1px, transparent 1px)`,
    size: `${String(lines.spacing)}px ${String(lines.spacing)}px`,
  };
}
