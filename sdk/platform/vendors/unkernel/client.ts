import { unkernelDebugEnabled } from "./debug.ts";
import {
  portNames,
  type EnginePorts,
  type FromWorker,
  type ToWorker,
  type WorkerRequest,
} from "./protocol.ts";

export interface EngineClient {
  post(m: ToWorker): void;
  on(cb: (m: FromWorker) => void): () => void;
  ports: EnginePorts;
  terminate(): void;
}

export function startEngine(opts: { debug?: boolean } = {}): EngineClient {
  const worker = new Worker(new URL("./engine-worker.ts", import.meta.url), { type: "module" });
  const ports = {} as EnginePorts;
  const peers = {} as EnginePorts;
  for (const name of portNames) {
    const channel = new MessageChannel();
    ports[name] = channel.port1;
    peers[name] = channel.port2;
  }
  const listeners = new Set<(message: FromWorker) => void>();
  function emit(m: FromWorker) {
    for (const cb of listeners) cb(m);
  }
  function terminate() {
    worker.terminate();
    for (const name of portNames) {
      ports[name].close();
      peers[name].close();
    }
    listeners.clear();
  }
  worker.onmessage = (event: MessageEvent<FromWorker>) => {
    emit(event.data);
  };
  worker.onerror = (event) => {
    try {
      emit({ t: "error", message: event.message || "Engine worker failed" });
    } finally {
      terminate();
    }
  };
  worker.onmessageerror = () => {
    try {
      emit({ t: "error", message: "Engine worker message deserialization failed" });
    } finally {
      terminate();
    }
  };
  return {
    ports,
    post(m) {
      if (m.t === "boot") {
        const debug = opts.debug ?? unkernelDebugEnabled();
        const boot: WorkerRequest = {
          ...m,
          imageUrl: new URL(m.imageUrl, document.baseURI).href,
          ...peers,
          debug,
        };
        const transfers: Transferable[] = Object.values(peers);
        if (m.ninepRoot?.rootPort) transfers.push(m.ninepRoot.rootPort);
        if (m.ninepRoot?.nixStorePort) transfers.push(m.ninepRoot.nixStorePort);
        worker.postMessage(boot, transfers);
      } else {
        worker.postMessage(m);
      }
    },
    on(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    terminate,
  };
}

export async function prefetchDebianImage(
  image: NonNullable<Extract<ToWorker, { t: "prefetch-all" }>["image"]>,
  progress: (loaded: number, total: number) => void,
  start = startEngine,
) {
  const client = start();
  try {
    await new Promise<void>((resolve, reject) => {
      client.on((m) => {
        if (m.t === "prefetched") resolve();
        if (m.t === "prefetch-progress") progress(m.loaded, m.total);
        if (m.t === "error") reject(new Error(m.message));
      });
      client.post({ t: "prefetch-all", image });
    });
  } finally {
    client.terminate();
  }
}
