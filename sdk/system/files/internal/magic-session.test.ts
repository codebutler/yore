import { bindModuleWorkerFactory, type ModuleWorker } from "../../../platform/make-worker.ts";
import { beginMagicSnifferSession, sniffMagic } from "./magic.ts";
import { expect, test } from "bun:test";

test("sniffer shutdown drains requests, rejects late work, and cannot retire a new session", async () => {
  const moduleUrl = new URL("./magic.ts", import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
    import assert from "node:assert/strict";
    const {beginMagicSnifferSession, sniffMagic} = await import(${JSON.stringify(moduleUrl)});
    const stop = beginMagicSnifferSession();
    const bytes = new TextEncoder().encode("A plain text file.\\n");
    const first = sniffMagic(bytes);
    const closed = stop();
    await assert.rejects(sniffMagic(bytes), /session has ended/);
    assert.equal((await first).mime, "text/plain");
    await closed;
    const stopReplacement = beginMagicSnifferSession();
    await stop();
    assert.equal((await sniffMagic(bytes)).mime, "text/plain");
    await stopReplacement();
    console.log("SNIFFER_CLOSED");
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
  expect(output).toContain("SNIFFER_CLOSED");
});

for (const mode of ["empty-reply", "worker-failure"] as const) {
  test(`sniffer retains ${mode} and awaits failed-generation retirement`, async () => {
    const retirement = Promise.withResolvers<undefined>();
    const retired = new Error("retirement failed");
    let terminations = 0;
    class FixtureWorker extends EventTarget implements ModuleWorker {
      onmessage: Worker["onmessage"] = null;
      onmessageerror: Worker["onmessageerror"] = null;
      onerror: Worker["onerror"] = null;
      postMessage(message: unknown): void {
        if (typeof message !== "object" || message === null || !("id" in message)) {
          throw new Error("Expected owner-issued sniffer request");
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
    const stop = beginMagicSnifferSession();
    try {
      let failure: unknown;
      try {
        await sniffMagic(new Uint8Array([1]));
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      expect(failure instanceof Error ? failure.message : null).toBe(
        mode === "empty-reply" ? "" : "worker failed",
      );
      const closing = stop();
      let closed = false;
      const observed = closing.then(
        () => {
          closed = true;
          return null;
        },
        (error: unknown) => {
          closed = true;
          return error;
        },
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(terminations).toBe(1);
      expect(closed).toBe(false);
      retirement.reject(retired);
      expect(await observed).toBe(retired);
    } finally {
      retirement.resolve(undefined);
      await stop().catch(() => {});
      release();
    }
  });
}
