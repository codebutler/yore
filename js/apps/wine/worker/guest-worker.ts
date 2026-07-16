// guest-worker.js — bootstrap for the Wine guest worker (issue #594).
//
// This is a CLASSIC worker on purpose (same reasoning as wat-worker.js): the
// vendored wine-assembly runtime is a set of classic scripts (top-level vars +
// `window.*` registrations) that only importScripts() can load, and
// importScripts doesn't exist in module workers. The engine itself lives in
// guest-main.ts — dedicated-worker fetches go through the page's service
// worker, so the dynamic import() below gets the .ts transpiled on the fly
// exactly like page code does. Messages that arrive while guest-main.ts is
// still loading (the shell posts "boot" immediately after new Worker()) are
// buffered and replayed in order once the handler exists.
const scope = (self as any);

let handler: (arg0: any) => void = null;
const queue: any[] = [];

scope.onmessage = (e) => {
  if (handler) handler(e.data);
  else queue.push(e.data);
};

// A script-level error before/outside the handler (importScripts failure,
// a stray throw in a vendored classic script) surfaces as a boot failure
// instead of a silently dead worker.
scope.onerror = (e) => {
  try {
    scope.postMessage({ type: "fatal", message: String((e && e.message) || e) });
  } catch {
    /* worker already torn down */
  }
};

import(new URL("./guest-main.ts", scope.location.href).href)
  .then((mod) => {
    handler = mod.createGuestMain(scope);
    for (const d of queue.splice(0)) handler(d);
  })
  .catch((err) =>
    scope.postMessage({ type: "fatal", message: String((err && err.message) || err) }),
  );
