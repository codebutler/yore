// Runs EmulatorJS's own 7z extractor (vendor/emulatorjs/data/compression/
// extract7z.js, an old Emscripten worker script) on every host. The script
// picks its environment by sniffing, and in a Bun worker it would take its
// Node branch; here it is told it is a worker, and the archive that arrives
// before it is ready waits for it. Protocol (the extractor's own): post the
// archive bytes; receive { t: 2, file, data } per file, { t: 4, current,
// total } for progress and { t: 1 } when done.

interface ExtractorWorkerScope {
  onmessage: ((this: ExtractorWorkerScope, event: MessageEvent<unknown>) => unknown) | null;
  importScripts?: (...urls: string[]) => void;
}
// This module only runs in a worker; browser and Bun workers expose this small shared surface.
const scope = globalThis as unknown as ExtractorWorkerScope;

const pending: MessageEvent<unknown>[] = [];
scope.onmessage = (event) => {
  pending.push(event);
};

const base = new URL("../../../", import.meta.url).href;
const source = await (
  await fetch(new URL("vendor/emulatorjs/data/compression/extract7z.js", base))
).text();
const own = scope.onmessage;
// Its worker branch names importScripts (a Bun worker has none) but loads
// nothing with it.
const importScripts =
  scope.importScripts?.bind(scope) ??
  (() => {
    throw new Error("extract7z.js: importScripts is unavailable here");
  });
// Execute the fixed, same-origin vendored classic worker in its intended worker environment.
// oxlint-disable-next-line typescript/no-implied-eval
const initialize = new Function("Module", "process", "require", "importScripts", source) as (
  ...args: unknown[]
) => unknown;
initialize({ ENVIRONMENT: "WORKER" }, undefined, undefined, importScripts);
// The classic script installs its callback during initialize; read again across that boundary.
const currentHandler = () => scope.onmessage;
const extractor = currentHandler();
if (!extractor || extractor === own)
  throw new Error("extract7z.js did not install its message handler");
for (const event of pending.splice(0)) extractor.call(scope, event);
