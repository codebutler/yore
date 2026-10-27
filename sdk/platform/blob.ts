// Renderer-neutral image values. The browser host owns image decoding and
// scaling; a Blob data URL needs only bytes and works in every host.

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192)
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  return `data:${blob.type || "application/octet-stream"};base64,${btoa(chunks.join(""))}`;
}

/** A re-encoded image and its pixel size. */
export interface ScaledImage {
  blob: Blob;
  width: number;
  height: number;
}

export interface ImageScalingHost {
  scaleImage(
    source: Blob,
    options: { maxDim: number; type?: string; quality?: number },
  ): Promise<ScaledImage>;
  /** A small RGBA copy for host-neutral image contrast decisions. */
  sampleImage?(source: Blob, maxDim: number): Promise<ImageSample>;
}

export interface ImageSample {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

let scalingHost: ImageScalingHost | null = null;
export function bindImageScalingHost(host: ImageScalingHost): () => void {
  if (scalingHost) throw new Error("Image scaling host is already bound");
  scalingHost = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (scalingHost === host) scalingHost = null;
  };
}

/** Decode an image Blob, downscale it so its longest edge is at most `maxDim`
 * (never upscaled), and re-encode it as `type` at `quality`. */
export function scaleImage(
  source: Blob,
  options: { maxDim: number; type?: string; quality?: number },
): Promise<ScaledImage> {
  if (!scalingHost) return Promise.reject(new Error("Image scaling host is not bound"));
  return scalingHost.scaleImage(source, options);
}

/** Decode an image to at most `maxDim` pixels on its longest side. */
export function sampleImage(source: Blob, maxDim: number): Promise<ImageSample> {
  if (!scalingHost?.sampleImage)
    return Promise.reject(new Error("Image sampling host is not bound"));
  return scalingHost.sampleImage(source, maxDim);
}
