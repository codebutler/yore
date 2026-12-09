import type { Length, Rect, TransformState } from "./types.ts";

/** CSS-compatible 2D affine coefficients: x'=ax+cy+e, y'=bx+dy+f. */
export type PaintTransform = readonly [number, number, number, number, number, number];

function cosDegrees(degrees: number): number {
  if (!Number.isFinite(degrees)) return NaN;
  const normalized = ((degrees % 360) + 360) % 360;
  if (normalized === 0) return 1;
  if (normalized === 180) return -1;
  if (normalized === 90 || normalized === 270) return 0;
  return Math.cos((degrees * Math.PI) / 180);
}

export function paintTransform(
  value: TransformState | undefined,
  rect: Rect,
  length: (value: Length, axis: "x" | "y") => number,
): PaintTransform {
  const translate = (value: number | Length | undefined, axis: "x" | "y") =>
    typeof value === "number" ? value : value ? length(value, axis) : 0;
  const x = translate(value?.translateX, "x"),
    y = translate(value?.translateY, "y");
  const sx = value?.scaleX ?? 1,
    sy = value?.scaleY ?? value?.scaleX ?? 1;
  const angle = ((value?.rotateDegrees ?? 0) * Math.PI) / 180;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  const cosY = value?.rotateYDegrees === undefined ? 1 : cosDegrees(value.rotateYDegrees);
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
  // CSS emits translate, scale, rotate, rotateY, in that order around
  // transform-origin. Without perspective, rotateY projects orthogonally onto
  // the z=0 plane, scaling the pre-rotation X axis by cos(rotateY).
  const a = sx * cos * cosY + 0,
    b = sy * sin * cosY + 0,
    c = -sx * sin + 0,
    d = sy * cos + 0;
  const result: PaintTransform = [
    a,
    b,
    c,
    d,
    ox + x - a * ox - c * oy + 0,
    oy + y - b * ox - d * oy + 0,
  ];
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
