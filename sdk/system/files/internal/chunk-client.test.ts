import { expect, test } from "bun:test";
import { bindModuleWorkerFactory, type ModuleWorker } from "../../../platform/make-worker.ts";
import { disposeChunkWorker, encodeStreams } from "./chunk-client.ts";

for (const mode of ["empty-reply", "worker-failure"] as const) {
  test(`chunk owner preserves ${mode} and waits for asynchronous retirement`, async () => {
    const retirement = Promise.withResolvers<undefined>();
    const retired = new Error("retirement failed");
    let terminations = 0;
    class FixtureWorker extends EventTarget implements ModuleWorker {
      onmessage: Worker["onmessage"] = null;
      onmessageerror: Worker["onmessageerror"] = null;
      onerror: Worker["onerror"] = null;
      postMessage(message: unknown): void {
        if (typeof message !== "object" || message === null || !("id" in message)) {
          throw new Error("Expected chunk request");
        }
        queueMicrotask(() => {
          if (mode === "empty-reply") {
            this.onmessage?.call(
              this,
              new MessageEvent("message", { data: { id: message.id, error: "" } }),
            );
          } else {
            this.onerror?.call(this, new ErrorEvent("error", { message: "worker failed" }));
          }
        });
      }
      terminate(): Promise<void> {
        terminations++;
        return retirement.promise;
      }
    }
    const release = bindModuleWorkerFactory(() => new FixtureWorker());
    try {
      const failure: unknown = await encodeStreams([new ArrayBuffer(1)]).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(failure instanceof Error ? failure.message : null).toBe(
        mode === "empty-reply" ? "" : "worker failed",
      );
      let settled = false;
      const closing = disposeChunkWorker().then(
        () => {
          settled = true;
          return null;
        },
        (error: unknown) => {
          settled = true;
          return error;
        },
      );
      await Promise.resolve();
      expect(terminations).toBe(1);
      expect(settled).toBe(false);
      retirement.reject(retired);
      expect(await closing).toBe(retired);
      // A later owner has a fresh retirement set, not a stale failure.
      await disposeChunkWorker();
    } finally {
      retirement.resolve(undefined);
      await disposeChunkWorker();
      await release();
    }
  });
}

test("chunk worker preserves encoded bytes across owner replacement", async () => {
  const moduleUrl = new URL("./chunk-client.ts", import.meta.url).href;
  const codecUrl = new URL("./chunk-codec.ts", import.meta.url).href;
  const compressionUrl = new URL("../../../platform/compression.ts", import.meta.url).href;
  const streamsUrl = new URL("../../../platform/stream-compression.ts", import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
    import assert from "node:assert/strict";
    const {encodeStreams, disposeChunkWorker} = await import(${JSON.stringify(moduleUrl)});
    const {encodeStream} = await import(${JSON.stringify(codecUrl)});
    const {bindCompressionHost} = await import(${JSON.stringify(compressionUrl)});
    const {streamCompressionHost} = await import(${JSON.stringify(streamsUrl)});
    bindCompressionHost(streamCompressionHost);
    const bytes = new TextEncoder().encode("versioned file\\n".repeat(5000));
    const expected = await encodeStream(bytes);
    for (let generation = 0; generation < 2; generation++) {
      assert.deepEqual(await encodeStreams([bytes.slice().buffer]), [expected]);
      await disposeChunkWorker();
    }
    console.log("CHUNKS_CLOSED");
  `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, output, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ code, error }).toEqual({ code: 0, error: "" });
  expect(output).toContain("CHUNKS_CLOSED");
});
