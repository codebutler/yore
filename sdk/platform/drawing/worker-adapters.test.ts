import { expect, test } from "bun:test";
import { wrenDrawingWorker } from "../../wren/drawing-worker-adapter.ts";
import { painterDrawingWorker } from "./painter-worker-adapter.ts";
import type { SurfaceRequest } from "./thread.ts";
import { themePalette } from "../theme-palette.ts";

interface WireReceipt {
  op: string;
  surface: number;
  hasTarget: boolean;
  canvasIsNull: boolean;
  root: string | null;
  software: boolean | null;
}

for (const [name, create] of [
  ["Wren", wrenDrawingWorker],
  ["painter", painterDrawingWorker],
] as const) {
  test(`${name} translates command-stream attachments at the real worker boundary in order`, async () => {
    const raw = new Worker(new URL("./surface-wire.fixture.ts", import.meta.url), {
      type: "module",
    });
    const worker = create(raw);
    const receipts: WireReceipt[] = [];
    const received = new Promise<void>((resolve, reject) => {
      raw.addEventListener("message", (event: MessageEvent<WireReceipt>) => {
        receipts.push(event.data);
        if (receipts.length === 3) resolve();
      });
      worker.onError(reject);
    });
    const attach: Extract<SurfaceRequest, { op: "attach" }> = {
      type: "surface",
      op: "attach",
      surface: 1,
      target: { type: "drawing-command-stream", displayPaced: true },
      size: { width: 40, height: 30, density: 2 },
      appearance: { colorScheme: "light", palette: themePalette("light") },
      // The checkout's root: this attach starts kit-module.ts's one compile
      // for the whole process, and a root it cannot fetch would leave every
      // later CanvasKit worker in the process without the shared module.
      root: new URL("../../../", import.meta.url).href,
      software: true,
    };
    try {
      const bytes = new ArrayBuffer(4);
      expect(() => {
        worker.postMessage(
          {
            ...attach,
            target: { type: "canvas-worker-transfer", width: 40, height: 30, displayPaced: true },
          },
          [bytes],
        );
      }).toThrow("Canvas worker transfer is no longer available");
      expect(bytes.byteLength).toBe(4);
      worker.postMessage(attach);
      worker.postMessage({ type: "surface", op: "resize", surface: 1, size: attach.size });
      worker.postMessage({ type: "surface", op: "detach", surface: 1 });
      await received;
      expect(receipts).toEqual([
        {
          op: "attach",
          surface: 1,
          hasTarget: false,
          canvasIsNull: true,
          root: attach.root,
          software: true,
        },
        {
          op: "resize",
          surface: 1,
          hasTarget: false,
          canvasIsNull: false,
          root: null,
          software: null,
        },
        {
          op: "detach",
          surface: 1,
          hasTarget: false,
          canvasIsNull: false,
          root: null,
          software: null,
        },
      ]);
      const closing = worker.terminate();
      expect(worker.terminate()).toBe(closing);
      expect(() => {
        worker.postMessage(attach);
      }).toThrow("exited");
      await closing;
    } finally {
      await worker.terminate();
    }
  });
}
