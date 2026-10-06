// Closed renderer contract for a retained camera source. Native video and
// MediaStream objects never cross this seam; callers receive only a drawable
// frame capability with live dimensions.

/** What a camera is asked for. */
export interface CameraConstraints {
  /** The width wanted, in pixels (the camera picks the nearest it has). */
  readonly idealWidth?: number;
  /** The height wanted, in pixels. */
  readonly idealHeight?: number;
  /** The microphone too. */
  readonly audio?: boolean;
}

export const drawableFrame: unique symbol = Symbol("drawable-frame");
export interface DrawableFrame {
  readonly type: "drawable-frame";
  readonly [drawableFrame]: true;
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
