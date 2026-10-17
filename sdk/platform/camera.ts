// The host's camera (#1803): how this desktop captures frames. A host binds
// it at boot (the browser's getUserMedia, the native desktop's SDL camera),
// and programs reach it through sdk/system/camera.ts. Nothing native crosses:
// a frame is copied straight RGBA, read asynchronously, so a renderer or a
// worker draws it like any other pixels (Painter.drawPixels).
//
// An unbound host fails loudly (renderer-boundary rule 3): there is no
// fallback to the browser.

/** What a program asks of the camera. */
export interface CameraConstraints {
  /** The width to prefer, in pixels (320 if not given). */
  readonly idealWidth?: number;
  /** The height to prefer, in pixels (240 if not given). */
  readonly idealHeight?: number;
}

/** A frame or a mask: straight RGBA, row by row, `width` × `height` × 4 bytes. */
export interface CameraPixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** Telling a person from the background, where the host can. */
export interface CameraSegmentation {
  start(): void;
  stop(): void;
  /** Still loading its model: no mask yet. */
  readonly loading: boolean;
  /** The newest mask, alpha 255 where a person is, at its own size; null
   *  before the first. */
  mask(): Promise<CameraPixels | null>;
}

/** One open camera. */
export interface CameraCapture {
  /** The newest frame at the camera's size; null before the first. */
  frame(): Promise<CameraPixels | null>;
  /** Person/background separation, or null where the host has none. */
  readonly segmentation: CameraSegmentation | null;
  /** Releases the camera (its indicator goes out). */
  close(): void;
}

export interface CameraHost {
  /** Opens the camera. Rejects with the host's reason: `NotAllowedError`
   *  (the user or the system said no), `NotFoundError` (no camera), or
   *  `MediaUnsupportedError` (this host cannot capture at all). */
  open(constraints: CameraConstraints): Promise<CameraCapture>;
}

/** This host has no camera service at all. */
export class CameraUnsupportedError extends Error {
  constructor(message = "This desktop has no camera service") {
    super(message);
    this.name = "MediaUnsupportedError";
  }
}

let bound: CameraHost | null = null;

/** The host binds its camera; returns the unbinding. */
export function bindCameraHost(host: CameraHost): () => void {
  bound = host;
  return () => {
    if (bound === host) bound = null;
  };
}

/** The bound camera host. Throws `MediaUnsupportedError` when none is. */
export function cameraHost(): CameraHost {
  if (!bound) throw new CameraUnsupportedError();
  return bound;
}
