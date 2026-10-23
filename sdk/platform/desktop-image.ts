import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

export interface DesktopImageDecoder {
  decode(bytes: Uint8Array, width: number, height: number): Promise<CanvasPixels>;
}

let current: DesktopImageDecoder | null = null;
export function desktopImageDecoder(): DesktopImageDecoder {
  if (!current) throw new Error("Desktop image decoder is unavailable on this host");
  return current;
}
export function bindDesktopImageDecoder(decoder: DesktopImageDecoder): () => void {
  if (current) throw new Error("Desktop image decoder is already bound");
  current = decoder;
  return () => {
    if (current === decoder) current = null;
  };
}
