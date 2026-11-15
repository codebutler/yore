import { Worker } from "node:worker_threads";
import { staticSymbols as s } from "./symbols.ts";
function check(value: boolean, message: string): void {
  if (!value) throw new Error(message);
}
async function run(mode: string): Promise<void> {
  const worker = new Worker(new URL("./thread-worker.fixture.ts", import.meta.url));
  let pixels = false;
  let failure = false;
  const ready = new Promise<void>((resolve) => {
    worker.on("message", (value: string) => {
      pixels = value === "pixels";
      resolve();
    });
  });
  const exited = new Promise<void>((resolve) => {
    worker.on("exit", () => {
      check(s.ys_live() === 1, "TLS resources still live in exit callback");
      resolve();
    });
  });
  worker.on("error", () => {
    failure = true;
  });
  worker.postMessage(mode);
  await ready;
  check(pixels, "worker pixel acknowledgement");
  if (mode === "spin") {
    await worker.terminate();
    check(s.ys_live() === 1, "TLS resources still live after terminate");
  }
  await exited;
  check(failure === (mode === "error"), "worker error accounting");
}
const owned = s.ys_surface_raster(1, 1);
check(owned !== 0, "main owner");
await run("close");
await run("error");
await run("spin");
check(s.ys_release(owned) === 1 && s.ys_live() === 0, "main owner and all workers retired");
console.log(
  "scriptc Skia worker pixels and TLS cleanup before natural/error/terminated exit: pass",
);
