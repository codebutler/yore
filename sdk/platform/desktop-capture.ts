import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

/** The host's composed desktop. Browser DOM may hand over owned RGBA pixels
 * and defer PNG encoding until a keyframe is actually needed. */
interface DesktopCaptureGeometry {
  readonly width: number;
  readonly height: number;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  /** Where the desktop itself says what it changed: this picture's
   *  number, and the parts that differ from picture `last`; null when
   *  that is not known. Everything else is as it was. */
  readonly revision?: number;
  readonly changedSince?: (last: number) => readonly DesktopCapturePart[] | null;
}

/** Transferable browser bitmap, described without a DOM dependency in the
 * server's system layer. The platform worker owns it after transfer. */
export interface DesktopCaptureBitmap {
  readonly width: number;
  readonly height: number;
  close(): void;
}

/** A part of a picture, in its pixels. */
export interface DesktopCapturePart {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type DesktopCaptureFrame = DesktopCaptureGeometry &
  (
    | {
        readonly png: Uint8Array;
        readonly pixels?: never;
        readonly bitmap?: never;
        readonly encodePng?: never;
      }
    | {
        readonly pixels: CanvasPixels;
        readonly encodePng: () => Promise<Uint8Array>;
        readonly png?: never;
        readonly bitmap?: never;
      }
    | {
        readonly bitmap: DesktopCaptureBitmap;
        readonly encodePng: () => Promise<Uint8Array>;
        readonly png?: never;
        readonly pixels?: never;
      }
  );

export interface DesktopCaptureSource {
  readonly backend?: "dom-html-canvas" | "browser-skia" | "native-skia";
  available(): boolean;
  /** Whether snapshots can reduce physical pixels while preserving logical geometry. */
  readonly supportsScale?: boolean;
  /** Whether this host can dynamically adjust its logical desktop dimensions
   *  (virtual display / guest resize) for a remote viewer. */
  readonly supportsResize?: boolean;
  /** Request a logical display resize (bounds-checked by the protocol). Returns
   *  true when the new dimensions were applied or scheduled. */
  resize?(width: number, height: number): Promise<boolean> | boolean;
  /** Restore any virtual display override when remote sharing stops. */
  resetDisplay?(): Promise<void> | void;
  /** A null result means this source retired during the asynchronous read. */
  snapshot(options?: {
    scale?: number;
    preferPixels?: boolean;
  }): Promise<DesktopCaptureFrame | null>;
  onChanged(listener: () => void): () => void;
}

let bound: DesktopCaptureSource | null = null;

export function desktopCapture(): DesktopCaptureSource | null {
  return bound;
}

export function bindDesktopCapture(source: DesktopCaptureSource): () => void {
  if (bound) throw new Error("Desktop capture source already bound");
  bound = source;
  return () => {
    if (bound === source) bound = null;
  };
}
