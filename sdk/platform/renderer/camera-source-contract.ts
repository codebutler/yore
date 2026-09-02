// Closed renderer contract for a retained camera source. Native video and
// MediaStream objects never cross this seam; callers receive only a drawable
// frame capability with live dimensions.

export interface CameraConstraints {
  readonly idealWidth?: number;
  readonly idealHeight?: number;
  readonly audio?: boolean;
}

export interface FrameTarget {
  drawImage(source: unknown, ...coordinates: number[]): void;
}

export interface DrawableFrame {
  drawTo(target: FrameTarget, ...coordinates: number[]): void;
}

export interface CameraFrame extends DrawableFrame {
  readonly width: number;
  readonly height: number;
}

export type CameraSourceAction =
  | {
      readonly type: "start";
      readonly requestId: number;
      readonly constraints: CameraConstraints;
    }
  | { readonly type: "stop" }
  | { readonly type: "frame" };
