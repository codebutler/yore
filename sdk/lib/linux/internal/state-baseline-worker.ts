import { applyDiskOverlayReadableStreamInPlace } from "../../emulator/disk-overlay.ts";

type BaselineWorkerRequest = {
  buffer: SharedArrayBuffer;
  overlay: Blob;
  expectedBlockSize: number;
};

self.onmessage = async (event: MessageEvent<BaselineWorkerRequest>) => {
  try {
    const { buffer, overlay, expectedBlockSize } = event.data;
    await applyDiskOverlayReadableStreamInPlace(
      new Uint8Array(buffer),
      overlay.stream().pipeThrough(new DecompressionStream("gzip")),
      expectedBlockSize,
      (written, total) => {
        self.postMessage({ type: "progress", written, total });
      },
    );
    self.postMessage({ type: "done" });
  } catch (error) {
    self.postMessage({
      type: "error",
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
