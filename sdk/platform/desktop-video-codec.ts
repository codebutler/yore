/** Optional, dependency-free video codec hook registry for Remote Desktop.
 *  Baseline lossless tiles + PNG always remain available; any platform host
 *  (e.g. browser WebCodecs H.264/VP8 or native hardware codec) may register a
 *  named codec here for capability negotiation without adding external deps. */
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

export const VIDEO_CODEC_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;

export interface DesktopVideoEncodedFrame {
  readonly bytes: Uint8Array;
  readonly keyframe: boolean;
}

export interface DesktopVideoEncoderSession {
  encode(pixels: CanvasPixels, forceKeyframe: boolean): Promise<DesktopVideoEncodedFrame | null>;
  close(): void;
}

export interface DesktopVideoDecoderSession {
  decode(
    bytes: Uint8Array,
    width: number,
    height: number,
    keyframe: boolean,
  ): Promise<CanvasPixels | null>;
  reset(): void;
  close(): void;
}

export interface DesktopVideoCodec {
  /** Short lowercase wire token (e.g. "vp8", "h264"). */
  readonly name: string;
  /** Optional runtime capability probe; defaults to true. */
  readonly available?: () => boolean;
  createEncoder(): DesktopVideoEncoderSession | null;
  createDecoder(): DesktopVideoDecoderSession | null;
}

const registry = new Map<string, DesktopVideoCodec>();

/** Registers a named video codec hook; returns an unregister callback. */
export function registerDesktopVideoCodec(codec: DesktopVideoCodec): () => void {
  if (!VIDEO_CODEC_NAME.test(codec.name))
    throw new Error(`Invalid video codec name: ${codec.name}`);
  if (registry.has(codec.name)) throw new Error(`Video codec already registered: ${codec.name}`);
  registry.set(codec.name, codec);
  return () => {
    if (registry.get(codec.name) === codec) registry.delete(codec.name);
  };
}

/** Returns a registered and currently available codec by name, or null. */
export function desktopVideoCodec(name: string): DesktopVideoCodec | null {
  if (!VIDEO_CODEC_NAME.test(name)) return null;
  const codec = registry.get(name);
  if (!codec) return null;
  try {
    return codec.available && !codec.available() ? null : codec;
  } catch {
    return null;
  }
}

/** Lists currently available video codec names in registration order (max 8). */
export function availableDesktopVideoCodecs(): string[] {
  const names: string[] = [];
  for (const codec of registry.values()) {
    if (names.length >= 8) break;
    try {
      if (!codec.available || codec.available()) names.push(codec.name);
    } catch {
      // Ignore failing capability probes; baseline tiles remain available.
    }
  }
  return names;
}

/** Picks the first client-offered codec that this host supports and has available. */
export function negotiateDesktopVideoCodec(
  clientCodecs: readonly string[],
): DesktopVideoCodec | null {
  for (const name of clientCodecs) {
    const codec = desktopVideoCodec(name);
    if (codec) return codec;
  }
  return null;
}
