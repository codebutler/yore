import { motionEase } from "./motion-easing.ts";
import { resolveThemeColor, type ThemePalette } from "../theme-palette.ts";
import { plainEqual } from "./plain-equal.ts";
import type {
  BorderState,
  Insets,
  LayoutState,
  Length,
  MotionProperty,
  MotionState,
  PaintState,
  RgbColor,
  ShadowState,
  ThemeColor,
  TransformState,
  WidgetId,
} from "./types.ts";

type LayoutMotionProperty = Extract<MotionProperty, keyof LayoutState>;
type Value =
  | LayoutState[LayoutMotionProperty]
  | PaintState[Extract<MotionProperty, keyof PaintState> | "shadows"];
type Style = { readonly layout: LayoutState; readonly paint: PaintState };
type Run = {
  readonly from: Value;
  readonly to: Value;
  readonly start: number;
  readonly motion: MotionState;
};

const LAYOUT_PROPERTIES = new Set<MotionProperty>([
  "width",
  "height",
  "minWidth",
  "minHeight",
  "maxWidth",
  "maxHeight",
  "padding",
  "margin",
  "marginLeft",
  "marginRight",
]);

/** Properties whose motion changes only how a node paints: not its box, not
 *  where it or its subtree paints (a shadow's reach and a transform do). A
 *  node moving only these paints within its still extent. */
const PAINT_ONLY = new Set<MotionProperty>(["opacity", "brightness", "background", "foreground"]);

function isLayoutMotionProperty(property: MotionProperty): property is LayoutMotionProperty {
  return LAYOUT_PROPERTIES.has(property);
}

function isShadowList(value: Value): value is readonly ShadowState[] {
  return Array.isArray(value);
}

function value(state: Style, property: MotionProperty): Value {
  if (isLayoutMotionProperty(property)) return state.layout[property];
  if (property === "shadow") return state.paint.shadows ?? state.paint.shadow;
  return state.paint[property];
}

function ease(motion: MotionState, elapsed: number): number {
  const duration = Math.max(0.001, motion.durationMs);
  return motionEase(
    Math.max(0, Math.min(1, (elapsed - (motion.delayMs ?? 0)) / duration)),
    motion.easing,
  );
}

const number = (a: number, b: number, t: number) => a + (b - a) * t;

function length(
  a: number | Length | undefined,
  b: number | Length | undefined,
  t: number,
): number | Length | undefined {
  if (a === undefined || b === undefined) return undefined;
  let left = typeof a === "number" ? { unit: "px", value: a } : a;
  let right = typeof b === "number" ? { unit: "px", value: b } : b;
  if (left.unit !== right.unit && "value" in left && left.value === 0)
    left = { unit: right.unit, value: 0 } as Length;
  if (left.unit !== right.unit && "value" in right && right.value === 0)
    right = { unit: left.unit, value: 0 } as Length;
  if (
    left.unit !== right.unit ||
    !("value" in left) ||
    !("value" in right) ||
    typeof left.value !== "number" ||
    typeof right.value !== "number"
  )
    return undefined;
  const result = { unit: left.unit, value: number(left.value, right.value, t) } as Length;
  return typeof a === "number" && typeof b === "number" ? number(a, b, t) : result;
}

function insets(a: Insets | undefined, b: Insets | undefined, t: number): Insets {
  const left = a ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const right = b ?? { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    top: number(left.top, right.top, t),
    right: number(left.right, right.right, t),
    bottom: number(left.bottom, right.bottom, t),
    left: number(left.left, right.left, t),
  };
}

function transform(
  a: TransformState | undefined,
  b: TransformState | undefined,
  t: number,
): TransformState | undefined {
  const x = length(a?.translateX ?? 0, b?.translateX ?? 0, t);
  const y = length(a?.translateY ?? 0, b?.translateY ?? 0, t);
  if (x === undefined || y === undefined) return undefined;
  return {
    ...b,
    translateX: x,
    translateY: y,
    scaleX: number(a?.scaleX ?? 1, b?.scaleX ?? 1, t),
    scaleY: number(a?.scaleY ?? a?.scaleX ?? 1, b?.scaleY ?? b?.scaleX ?? 1, t),
    rotateDegrees: number(a?.rotateDegrees ?? 0, b?.rotateDegrees ?? 0, t),
    rotateYDegrees: number(a?.rotateYDegrees ?? 0, b?.rotateYDegrees ?? 0, t),
    originX: b?.originX ?? a?.originX,
    originY: b?.originY ?? a?.originY,
  };
}

function color(
  a: ThemeColor | undefined,
  b: ThemeColor | undefined,
  t: number,
  palette: ThemePalette,
  mode: "light" | "dark",
): RgbColor | undefined {
  if (
    !a ||
    !b ||
    ("token" in a && a.token === "inherit") ||
    ("token" in b && b.token === "inherit")
  )
    return undefined;
  const left = resolveThemeColor(a, palette, palette.foreground, mode);
  const right = resolveThemeColor(b, palette, palette.foreground, mode);
  return {
    rgb: [
      number(left.rgb[0], right.rgb[0], t),
      number(left.rgb[1], right.rgb[1], t),
      number(left.rgb[2], right.rgb[2], t),
    ],
    opacity: number(left.opacity, right.opacity, t),
  };
}

function border(
  a: BorderState | undefined,
  b: BorderState | undefined,
  t: number,
  palette: ThemePalette,
  mode: "light" | "dark",
  colorOnly = false,
): BorderState | undefined {
  if (!a || !b || a.pattern !== b.pattern) return undefined;
  const mixed = color(a.color, b.color, t, palette, mode);
  return (
    mixed && {
      width: colorOnly ? b.width : number(a.width, b.width, t),
      color: mixed,
      pattern: b.pattern,
    }
  );
}

function shadow(
  a: ShadowState | undefined,
  b: ShadowState | undefined,
  t: number,
  palette: ThemePalette,
  mode: "light" | "dark",
): ShadowState | undefined {
  const blank = (template: ShadowState): ShadowState => ({
    offsetX: 0,
    offsetY: 0,
    blur: 0,
    spread: 0,
    inset: template.inset,
    color: { ...resolveThemeColor(template.color, palette, palette.foreground, mode), opacity: 0 },
  });
  a ??= b && blank(b);
  b ??= a && blank(a);
  if (!a || !b || a.inset !== b.inset) return undefined;
  const mixed = color(a.color, b.color, t, palette, mode);
  return (
    mixed && {
      offsetX: number(a.offsetX, b.offsetX, t),
      offsetY: number(a.offsetY, b.offsetY, t),
      blur: number(a.blur, b.blur, t),
      spread: number(a.spread, b.spread, t),
      color: mixed,
      inset: b.inset,
    }
  );
}

function interpolate(
  property: MotionProperty,
  from: Value,
  to: Value,
  t: number,
  palette: ThemePalette,
  mode: "light" | "dark",
): Value | undefined {
  if (property === "transform")
    return transform(from as TransformState | undefined, to as TransformState | undefined, t);
  if (property === "opacity" || property === "brightness")
    return number((from as number | undefined) ?? 1, (to as number | undefined) ?? 1, t);
  if (property === "padding" || property === "margin")
    return insets(from as Insets | undefined, to as Insets | undefined, t);
  if (
    property === "marginLeft" ||
    property === "marginRight" ||
    ["width", "height", "minWidth", "minHeight", "maxWidth", "maxHeight"].includes(property)
  )
    return length(from as Length | undefined, to as Length | undefined, t);
  if (property === "background") {
    let left = from as ThemeColor | undefined;
    let right = to as ThemeColor | undefined;
    if (!left && right)
      left = { ...resolveThemeColor(right, palette, palette.foreground, mode), opacity: 0 };
    if (!right && left)
      right = { ...resolveThemeColor(left, palette, palette.foreground, mode), opacity: 0 };
    return color(left, right, t, palette, mode);
  }
  if (property === "foreground")
    return color(from as ThemeColor | undefined, to as ThemeColor | undefined, t, palette, mode);
  if (["border", "borderTop", "borderRight", "borderBottom", "borderLeft"].includes(property))
    return border(
      from as BorderState | undefined,
      to as BorderState | undefined,
      t,
      palette,
      mode,
      property === "border",
    );
  if (property === "shadow") {
    if (Array.isArray(from) || Array.isArray(to)) {
      const left = Array.isArray(from) ? from : from ? [from as ShadowState] : [];
      const right = Array.isArray(to) ? to : to ? [to as ShadowState] : [];
      const result = Array.from({ length: Math.max(left.length, right.length) }, (_, index) =>
        shadow(
          left[index] as ShadowState | undefined,
          right[index] as ShadowState | undefined,
          t,
          palette,
          mode,
        ),
      );
      return result.every(Boolean) ? (result as ShadowState[]) : undefined;
    }
    return shadow(from as ShadowState | undefined, to as ShadowState | undefined, t, palette, mode);
  }
  return undefined;
}

/** Presentation-only transitions. The retained scene always keeps the authored target state. */
export class SkiaWidgetMotion {
  readonly #runs = new Map<WidgetId, Map<MotionProperty, Run>>();
  readonly #targets = new Map<WidgetId, Style>();

  present(
    id: WidgetId,
    layout: LayoutState,
    paint: PaintState,
    now: number,
    reducedMotion: boolean,
    palette: () => ThemePalette,
    mode: () => "light" | "dark",
  ): Style {
    const prior = this.#targets.get(id);
    const next = { layout, paint };
    this.#targets.set(id, next);
    const motion = paint.motion;
    if (reducedMotion || !motion || motion.durationMs <= 0) {
      this.#runs.delete(id);
      return next;
    }
    if (prior) {
      let runs = this.#runs.get(id);
      for (const property of motion.properties) {
        const oldValue = value(prior, property);
        const newValue = value(next, property);
        if (plainEqual(oldValue, newValue)) continue;
        if (!runs) {
          runs = new Map();
          this.#runs.set(id, runs);
        }
        const previous = runs.get(property);
        let from = oldValue;
        if (previous) {
          const sampled = interpolate(
            property,
            previous.from,
            previous.to,
            ease(previous.motion, now - previous.start),
            palette(),
            mode(),
          );
          if (sampled !== undefined) from = sampled;
        }
        runs.set(property, { from, to: newValue, start: now, motion });
      }
    }
    return this.#runs.has(id) ? this.sample(id, layout, paint, now, palette(), mode()) : next;
  }

  sample(
    id: WidgetId,
    layout: LayoutState,
    paint: PaintState,
    now: number,
    palette: ThemePalette,
    mode: "light" | "dark",
  ): { layout: LayoutState; paint: PaintState } {
    const runs = this.#runs.get(id);
    if (!runs) return { layout, paint };
    let outputLayout = layout;
    let outputPaint = paint;
    for (const [property, run] of runs) {
      const elapsed = now - run.start;
      if (elapsed >= run.motion.durationMs + (run.motion.delayMs ?? 0)) {
        runs.delete(property);
        continue;
      }
      const sampled = interpolate(
        property,
        run.from,
        run.to,
        ease(run.motion, elapsed),
        palette,
        mode,
      );
      if (sampled === undefined) {
        runs.delete(property);
        continue;
      }
      if (isLayoutMotionProperty(property)) outputLayout = { ...outputLayout, [property]: sampled };
      else if (property === "shadow" && isShadowList(sampled))
        outputPaint = { ...outputPaint, shadows: sampled };
      else outputPaint = { ...outputPaint, [property]: sampled };
    }
    if (runs.size === 0) this.#runs.delete(id);
    return { layout: outputLayout, paint: outputPaint };
  }

  get active(): boolean {
    return this.#runs.size > 0;
  }
  /** Every running property only changes how its node paints (`PAINT_ONLY`):
   *  no node's box or painted extent moves. True when nothing runs. */
  paintOnly(): boolean {
    for (const runs of this.#runs.values())
      for (const property of runs.keys()) if (!PAINT_ONLY.has(property)) return false;
    return true;
  }
  /** The nodes in motion and the properties each animates (paint trace). */
  running(): { readonly id: WidgetId; readonly properties: readonly string[] }[] {
    return [...this.#runs].map(([id, runs]) => ({ id, properties: [...runs.keys()] }));
  }
  clear(): void {
    this.#runs.clear();
  }
  prune(contains: (id: WidgetId) => boolean): void {
    for (const id of this.#runs.keys()) if (!contains(id)) this.#runs.delete(id);
    for (const id of this.#targets.keys()) if (!contains(id)) this.#targets.delete(id);
  }
}
