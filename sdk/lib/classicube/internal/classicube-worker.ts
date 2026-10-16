// Classic worker entrypoint for ClassiCube: the vendored factory is a classic
// script (importScripts in a browser worker). Its browser surface is the
// platform host's; this file only wires the session protocol to it.
import type {
  ClassicubeCanvasTransfer,
  ClassicubeWorkerHost,
} from "../../../platform/vendors/classicube-worker-host.ts";

import type * as HostModule from "../../../platform/vendors/classicube-worker-host.ts";
import type * as PublisherModule from "../../worker-frame-publisher.ts";

interface StoredRecord {
  readonly timestamp: number;
  readonly mode: number;
  readonly contents: Uint8Array | null;
}

interface Boot {
  readonly type: "boot";
  readonly base: string;
  readonly canvas: ClassicubeCanvasTransfer;
  readonly displayPaced?: boolean;
  readonly records: readonly [string, StoredRecord][];
}

let host: ClassicubeWorkerHost | undefined;
let stopped = false;

async function boot(message: Boot): Promise<void> {
  // Loaded by URL: a classic worker cannot use static imports.
  const [{ installClassicubeWorkerHost }, { workerFramePublisher }] = (await Promise.all([
    import(new URL("sdk/platform/vendors/classicube-worker-host.ts", message.base).href),
    import(new URL("sdk/lib/worker-frame-publisher.ts", message.base).href),
  ])) as [typeof HostModule, typeof PublisherModule];
  if (stopped) return;
  const records = new Map(
    message.records.map(([key, record]) => [
      key,
      {
        timestamp: new Date(record.timestamp),
        mode: record.mode,
        ...(record.contents ? { contents: record.contents } : {}),
      },
    ]),
  );
  host = await installClassicubeWorkerHost({
    root: message.base,
    records,
    onStore: (key, record) =>
      self.postMessage({
        type: "store",
        key,
        record: record && {
          timestamp: Number(record.timestamp),
          mode: record.mode,
          contents: record.contents ?? null,
        },
      }),
    onRequest: (request) => self.postMessage({ type: "request", request }),
  });
  let publish: (() => void) | null = null;
  let painted = false;
  const canvas = await host.canvas(message.canvas, () => {
    if (stopped) return;
    publish?.();
    if (message.displayPaced) self.postMessage({ type: "frame" });
    if (!painted) {
      painted = true;
      self.postMessage({ type: "painted" });
    }
  });
  publish = workerFramePublisher(message, "canvas", canvas);
  await host.loadModule({
    canvas,
    print: (text) => self.postMessage({ type: "log", text: String(text) }),
    printErr: (text) => self.postMessage({ type: "err", text: String(text) }),
    // "" means the client finished loading; anything else is progress.
    setStatus: (text) => self.postMessage({ type: "status", text: String(text) }),
    onAbort: (what) => self.postMessage({ type: "fatal", text: String(what) }),
  });
}

self.onmessage = ({ data }) => {
  if (data.type === "boot")
    void boot(data).catch((error: unknown) =>
      self.postMessage({
        type: "fatal",
        text: error instanceof Error ? error.message : String(error),
      }),
    );
  else if (data.type === "input") host?.dispatchInput(data);
  else if (data.type === "resize") host?.resize(data.width, data.height);
  else if (data.type === "pointer-lock") host?.pointerLock(data.locked);
  else if (data.type === "quit") {
    stopped = true;
    host?.stop();
    self.postMessage({ type: "quit-done" });
  }
};
