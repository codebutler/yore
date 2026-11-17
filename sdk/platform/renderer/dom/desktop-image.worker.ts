/** Browser-only PNG decode and RGBA readback away from the desktop thread. */
const scope = self as unknown as {
  onmessage:
    | ((
        event: MessageEvent<{ id: number; bytes: Uint8Array; width: number; height: number }>,
      ) => void)
    | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

const decodeFrame = async ({
  data: { id, bytes, width, height },
}: MessageEvent<{
  id: number;
  bytes: Uint8Array;
  width: number;
  height: number;
}>): Promise<void> => {
  try {
    const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
    try {
      if (image.width !== width || image.height !== height)
        throw new Error("Remote frame dimensions do not match its header");
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Remote frame decoder is unavailable");
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, width, height).data;
      scope.postMessage({ id, pixels }, [pixels.buffer]);
    } finally {
      image.close();
    }
  } catch (error) {
    scope.postMessage({ id, error: String(error) });
  }
};

// The worker protocol owns the completion: decodeFrame posts its result or error.
scope.onmessage = (event) => {
  void decodeFrame(event);
};
