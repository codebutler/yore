import { Worker } from "node:worker_threads";
import {
  workerService,
  type HostWorker,
  type WorkerFactory,
} from "../../../../../sdk/platform/host-worker.ts";

type Ping = { readonly type: "ping"; readonly value: number };
type Pong = { readonly type: "pong"; readonly value: number };
interface Protocols {
  readonly first: { readonly input: Ping; readonly output: Pong };
  readonly second: { readonly input: Ping; readonly output: Pong };
}
type Factories = {
  readonly [Id in keyof Protocols]: WorkerFactory<Protocols[Id]["input"], Protocols[Id]["output"]>;
};
function adapt(raw: Worker): HostWorker<Ping, Pong> {
  return {
    postMessage(message, transfer = []) {
      raw.postMessage(message, [...transfer]);
    },
    onMessage(listener) {
      raw.on("message", listener);
      return () => {
        raw.off("message", listener);
      };
    },
    onError(listener) {
      raw.on("error", listener);
      return () => {
        raw.off("error", listener);
      };
    },
    onExit(listener) {
      raw.on("exit", listener);
      return () => {
        raw.off("exit", listener);
      };
    },
    async terminate() {
      await raw.terminate();
    },
  };
}
const factories: Factories = {
  first: () => adapt(new Worker(new URL("./child.ts", import.meta.url))),
  second: () => adapt(new Worker(new URL("./child.ts", import.meta.url))),
};
async function ask(id: keyof Protocols): Promise<void> {
  const service = workerService<Ping, Pong>(id);
  const release = service.bind(factories[id]);
  const owned = service.create();
  const response = new Promise<Pong>((resolve, reject) => {
    owned.worker.onMessage(resolve);
    owned.worker.onError(reject);
  });
  owned.worker.postMessage({ type: "ping", value: 41 });
  console.log(`${id}: ${(await response).value}`);
  await release();
  console.log(`${id} exited: ${owned.signal.aborted}`);
}
for (const id of ["first", "second"] as const) await ask(id);
