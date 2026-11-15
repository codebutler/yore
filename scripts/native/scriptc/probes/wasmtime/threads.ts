import { readFileSync } from "node:fs";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

declare function wtLoadWat(wat: Uint8Array): number;
declare function wtCall(
  handle: number,
  name: Uint8Array,
  arg: number,
  onImport: (index: number, arg: number) => number,
): number;
declare function wtErrorLen(): number;
declare function wtErrorCopy(out: Uint8Array): void;

function lastError(): string {
  const out = new Uint8Array(wtErrorLen());
  wtErrorCopy(out);
  return new TextDecoder().decode(out);
}

interface Job {
  role: string;
  wat: string;
  arg: number;
}

if (isMainThread) {
  const wat = process.argv[2] ?? "threads.wat";
  const started = performance.now();
  const results: string[] = [];
  const run = (role: string, arg: number): Promise<void> =>
    new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { role, wat, arg } as Job,
      });
      worker.on("message", (text: string) => {
        results.push(text);
      });
      worker.on("error", reject);
      worker.on("exit", () => {
        resolve();
      });
    });
  const waiter = run("waiter", 0);
  // Give the waiter time to park in memory.atomic.wait32 before notifying.
  setTimeout(() => {
    void run("notifier", 123).then(async () => {
      await waiter;
      results.sort();
      for (const line of results) console.log(line);
      const ok = results.some((l) => l.startsWith("waiter result 123"));
      console.log(
        `${ok ? "PASS" : "FAIL"} shared-memory wait/notify across two scriptc worker threads (${String(Math.round(performance.now() - started))} ms)`,
      );
    });
  }, 200);
} else {
  const port = parentPort;
  if (!port) throw new Error("Wasmtime worker has no parent port");
  const job = workerData as Job;
  const handle = wtLoadWat(new Uint8Array(readFileSync(job.wat)));
  if (handle < 0) {
    port.postMessage(`${job.role} error ${lastError()}`);
  } else {
    const logs: number[] = [];
    const result = wtCall(handle, new TextEncoder().encode(job.role), job.arg, (_index, step) => {
      logs.push(step);
      return 0;
    });
    port.postMessage(
      `${job.role} result ${String(result)} imports-on-this-thread ${logs.join(",")}`,
    );
  }
}
