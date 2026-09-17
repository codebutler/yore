/** Compiled private icon geometry, independent of browser SVG objects. */
export interface IconVectorShape {
  readonly path: string;
  readonly fill: string;
  readonly stroke: string;
  readonly strokeWidth: number;
  readonly fillRule: "nonzero" | "evenodd";
  readonly lineCap: "butt" | "round" | "square";
  readonly lineJoin: "miter" | "round" | "bevel";
  readonly opacity: number;
  readonly antialias: boolean;
  readonly clips: readonly string[];
}
export interface IconVector {
  readonly viewBox: readonly [number, number, number, number];
  readonly shapes: readonly IconVectorShape[];
}
