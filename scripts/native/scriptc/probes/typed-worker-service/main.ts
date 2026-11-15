import { Worker } from "node:worker_threads";
import { workerService, type WorkerFactory } from "../../../../../sdk/platform/host-worker.ts";

import { nodeWorker } from "../../../node-worker.ts";

type Ping = { readonly type: "ping"; readonly value: number };
type Pong = { readonly type: "pong"; readonly value: number };
interface Protocols {
  readonly first: { readonly input: Ping; readonly output: Pong };
  readonly second: { readonly input: Ping; readonly output: Pong };
}
type Factories = {
  readonly [Id in keyof Protocols]: WorkerFactory<Protocols[Id]["input"], Protocols[Id]["output"]>;
};
const factories: Factories = {
  first: () => nodeWorker(new Worker(new URL("./child.ts", import.meta.url))),
  second: () => nodeWorker(new Worker(new URL("./child.ts", import.meta.url))),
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
  console.log(`${id}: ${String((await response).value)}`);
  await release();
  console.log(`${id} exited: ${String(owned.signal.aborted)}`);
}
for (const id of ["first", "second"] as const) await ask(id);
