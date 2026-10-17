import type { Length, Rect, TransformState } from "./types.ts";

/** CSS-compatible 2D affine coefficients: x'=ax+cy+e, y'=bx+dy+f. */
export type PaintTransform = readonly [number, number, number, number, number, number];

export function paintTransform(
  value: TransformState | undefined,
  rect: Rect,
  length: (value: Length, axis: "x" | "y") => number,
): PaintTransform {
  if (value?.rotateYDegrees !== undefined && value.rotateYDegrees !== 0)
    throw new Error("Skia 3D transforms are not implemented yet");
  const translate = (value: number | Length | undefined, axis: "x" | "y") =>
    typeof value === "number" ? value : value ? length(value, axis) : 0;
  const x = translate(value?.translateX, "x"),
    y = translate(value?.translateY, "y");
  const sx = value?.scaleX ?? 1,
    sy = value?.scaleY ?? value?.scaleX ?? 1;
  const angle = ((value?.rotateDegrees ?? 0) * Math.PI) / 180;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  const ox =
    rect.left +
    rect.width *
      (typeof value?.originX === "number"
        ? value.originX
        : value?.originX === "left"
          ? 0
          : value?.originX === "right"
            ? 1
            : 0.5);
  const oy =
    rect.top +
    rect.height *
      (typeof value?.originY === "number"
        ? value.originY
        : value?.originY === "top"
          ? 0
          : value?.originY === "bottom"
            ? 1
            : 0.5);
  // CSS emits translate, scale, rotate, in that order around transform-origin.
  const a = sx * cos,
    b = sy * sin,
    c = -sx * sin,
    d = sy * cos;
  const result: PaintTransform = [a, b, c, d, ox + x - a * ox - c * oy, oy + y - b * ox - d * oy];
  if (!result.every(Number.isFinite)) throw new Error("Invalid Skia paint transform");
  return result;
}

export function inverseTransformPoint(matrix: PaintTransform, point: { x: number; y: number }) {
  const [a, b, c, d, e, f] = matrix;
  const determinant = a * d - b * c;
  if (determinant === 0) return null;
  const x = point.x - e,
    y = point.y - f;
  return { x: (d * x - c * y) / determinant, y: (a * y - b * x) / determinant };
}

/** Whether a transform moves no point: projecting through it can be skipped. */
export function isIdentityTransform(matrix: PaintTransform): boolean {
  return (
    matrix[0] === 1 &&
    matrix[1] === 0 &&
    matrix[2] === 0 &&
    matrix[3] === 1 &&
    matrix[4] === 0 &&
    matrix[5] === 0
  );
}

export function transformPoint(matrix: PaintTransform, point: { x: number; y: number }) {
  const [a, b, c, d, e, f] = matrix;
  return { x: a * point.x + c * point.y + e, y: b * point.x + d * point.y + f };
}
