// A Gecko engine pthread under Bun. Emscripten recognises a pthread worker by
// `WorkerGlobalScope` and a name starting "em-pthread", neither of which a Bun
// worker has, and its glue refuses to run where it sees Node. The spawning
// worker (gecko-worker-host.ts) starts this bootstrap instead and sends the
// name and the glue; messages that arrive before the glue has installed its
// handler are replayed to it.

/* eslint-disable */
// @ts-nocheck — compatibility adapter for the vendored Gecko engine.

import { evaluateGeckoScript, prepareGeckoWorkerScope, transferable } from "./gecko-worker-host.ts";

const post = self.postMessage.bind(self);
self.postMessage = (message, transfer) => post(message, transferable(transfer));

const early: MessageEvent[] = [];
self.onmessage = (event) => void early.push(event);
self.addEventListener("message", async function boot(event) {
  if (event.data?.type !== "yore-gecko-pthread") return;
  self.removeEventListener("message", boot);
  early.length = 0;
  self.onmessage = (later) => void early.push(later);
  prepareGeckoWorkerScope(event.data.engineUrl);
  self.name = event.data.name;
  evaluateGeckoScript(await event.data.source.text(), "gecko-pthread.js");
  const handler = self.onmessage;
  for (const queued of early.splice(0)) handler?.call(self, queued);
});
