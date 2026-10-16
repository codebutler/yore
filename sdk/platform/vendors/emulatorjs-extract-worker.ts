// Runs EmulatorJS's own 7z extractor (vendor/emulatorjs/data/compression/
// extract7z.js, an old Emscripten worker script) on every host. The script
// picks its environment by sniffing, and in a Bun worker it would take its
// Node branch; here it is told it is a worker, and the archive that arrives
// before it is ready waits for it. Protocol (the extractor's own): post the
// archive bytes; receive { t: 2, file, data } per file, { t: 4, current,
// total } for progress and { t: 1 } when done.

/* eslint-disable */
// @ts-nocheck — hosts a vendored worker script.

const pending: MessageEvent[] = [];
self.onmessage = (event) => void pending.push(event);

const base = new URL("../../../", import.meta.url).href;
const source = await (
  await fetch(new URL("vendor/emulatorjs/data/compression/extract7z.js", base))
).text();
const own = self.onmessage;
// Its worker branch names importScripts (a Bun worker has none) but loads
// nothing with it.
const importScripts =
  self.importScripts?.bind(self) ??
  (() => {
    throw new Error("extract7z.js: importScripts is unavailable here");
  });
new Function("Module", "process", "require", "importScripts", source)(
  { ENVIRONMENT: "WORKER" },
  undefined,
  undefined,
  importScripts,
);
const extractor = self.onmessage;
if (extractor === own) throw new Error("extract7z.js did not install its message handler");
for (const event of pending.splice(0)) extractor.call(self, event);
