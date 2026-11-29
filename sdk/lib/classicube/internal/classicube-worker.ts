// Classic worker entrypoint for ClassiCube: the vendored factory is a classic
// script (importScripts in a browser worker). Its browser surface is the
// platform host's; this file only wires the session protocol to it.
import type { ClassicubeWorkerHost } from "../../../platform/vendors/classicube-worker-host.ts";
import type { Boot, ClassicubeCommand, ClassicubeEvent } from "./protocol.ts";

import type * as HostModule from "../../../platform/vendors/classicube-worker-host.ts";
import type * as PublisherModule from "../../worker-frame-publisher.ts";

function post(message: ClassicubeEvent): void {
  self.postMessage(message);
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
    onStore: (key, record) => {
      post({
        type: "store",
        key,
        record: record && {
          timestamp: Number(record.timestamp),
          mode: record.mode,
          contents: record.contents ?? null,
        },
      });
    },
    onRequest: (request) => {
      post({ type: "request", request });
    },
  });
  let publish: (() => void) | null = null;
  let painted = false;
  const canvas = await host.canvas(message.canvas, () => {
    if (stopped) return;
    publish?.();
    if (message.displayPaced) post({ type: "frame" });
    if (!painted) {
      painted = true;
      post({ type: "painted" });
    }
  });
  publish = workerFramePublisher(message, "canvas", canvas);
  await host.loadModule({
    canvas,
    print: (text: unknown) => {
      post({ type: "log", text: String(text) });
    },
    printErr: (text: unknown) => {
      post({ type: "err", text: String(text) });
    },
    // "" means the client finished loading; anything else is progress.
    setStatus: (text: unknown) => {
      post({ type: "status", text: String(text) });
    },
    onAbort: (what) => {
      post({ type: "fatal", text: String(what) });
    },
  });
}

self.onmessage = ({ data }: MessageEvent<ClassicubeCommand>) => {
  switch (data.type) {
    case "boot":
      void boot(data).catch((error: unknown) => {
        post({
          type: "fatal",
          text: error instanceof Error ? error.message : String(error),
        });
      });
      break;
    case "input":
      host?.dispatchInput(data);
      break;
    case "resize":
      host?.resize(data.width, data.height);
      break;
    case "pointer-lock":
      host?.pointerLock(data.locked);
      break;
    case "quit":
      stopped = true;
      host?.stop();
      post({ type: "quit-done" });
      break;
  }
};
