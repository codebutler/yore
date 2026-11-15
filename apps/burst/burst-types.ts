// Burst's shared scene-graph types. This module is type-only and has no
// runtime dependencies, so model, panels, rendering, and export can all use
// the same structural document definitions without import cycles.

export type BurstId = number | string;

export interface BurstFillStop {
  offset: number;
  color: string;
}
export type BurstFill =
  | { type: "solid"; color: string }
  | { type: "linear"; angle?: number; stops: BurstFillStop[] }
  | { type: "radial"; stops: BurstFillStop[] };

export interface BurstStroke {
  color: string;
  width: number;
  align?: "center" | "inside" | "outside";
  cap?: "butt" | "round" | "square";
  join?: "miter" | "round" | "bevel";
  dash?: number[] | null;
}

export type BurstEffect =
  | { type: "shadow"; color: string; blur: number; dx: number; dy: number }
  | { type: "glow"; color: string; blur: number }
  | { type: "blur"; amount: number }
  | { type: "adjust"; brightness: number; saturation: number };

export interface BurstStyle {
  name: string;
  fill?: BurstFill | null;
  stroke?: BurstStroke | null;
  effects?: BurstEffect[];
}

export interface BurstBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BurstPathPoint {
  x: number;
  y: number;
  h1?: [x: number, y: number] | null;
  h2?: [x: number, y: number] | null;
}

export interface BurstSlice {
  id: BurstId;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BurstObj {
  id: BurstId;
  kind: string;
  name?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  opacity?: number;
  fill?: BurstFill | null;
  stroke?: BurstStroke | null;
  effects?: BurstEffect[];
  styleRef?: string;
  symbolId?: BurstId;
  x2?: number;
  y2?: number;
  rx?: number;
  points?: BurstPathPoint[];
  subpaths?: { x: number; y: number }[][];
  closed?: boolean;
  text?: string;
  font?: string;
  size?: number;
  weight?: number;
  align?: "left" | "center" | "right";
  lineHeight?: number;
  src?: string;
  children?: BurstObj[];
}

export interface BurstLayer {
  id: BurstId;
  name?: string;
  visible: boolean;
  locked: boolean;
  objects: BurstObj[];
}

export interface BurstSymbol {
  id: BurstId;
  name: string;
  w: number;
  h: number;
  children: BurstObj[];
}

export interface BurstDoc {
  version?: number;
  width: number;
  height: number;
  bg?: string | null;
  layers: BurstLayer[];
  styles: BurstStyle[];
  slices: BurstSlice[];
  symbols?: BurstSymbol[];
  nextId: number;
}
