import { workerService, type HostWorker } from "../../../platform/host-worker.ts";
import { createMagicSniffer } from "./magic.ts";
import type { MagicReply, MagicRequest } from "./magic-contract.ts";
import { expect, test } from "bun:test";

test("sniffer shutdown drains requests, rejects late work, and cannot retire a new session", async () => {
  const moduleUrl = new URL("./magic.ts", import.meta.url).href;
  const factoryUrl = new URL("./magic-worker-factory.ts", import.meta.url).href;
  const hostUrl = new URL("../../../../scripts/native/worker-factories.ts", import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
    import assert from "node:assert/strict";
    const {magicWorkers} = await import(${JSON.stringify(factoryUrl)});
    const {nativeWorkerFactories} = await import(${JSON.stringify(hostUrl)});
    const releaseHost = magicWorkers.bind(nativeWorkerFactories.magic);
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
    await releaseHost();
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
    const terminationStarted = Promise.withResolvers<undefined>();
    const retired = new Error("retirement failed");
    let terminations = 0;
    const replies = new Set<(reply: MagicReply) => void>();
    const failures = new Set<(error: unknown) => void>();
    const exits = new Set<() => void>();
    const workerFailure = new Error("worker failed");
    const raw: HostWorker<MagicRequest, MagicReply> = {
      postMessage(request) {
        queueMicrotask(() => {
          if (mode === "empty-reply") {
            for (const listener of replies) listener({ id: request.id, error: "" });
          } else {
            for (const listener of failures) listener(workerFailure);
          }
        });
      },
      onMessage(listener) {
        replies.add(listener);
        return () => replies.delete(listener);
      },
      onError(listener) {
        failures.add(listener);
        return () => failures.delete(listener);
      },
      onExit(listener) {
        exits.add(listener);
        return () => exits.delete(listener);
      },
      terminate() {
        terminations++;
        terminationStarted.resolve(undefined);
        return retirement.promise;
      },
    };
    const fixtureWorkers = workerService<MagicRequest, MagicReply>("magic session fixture");
    const release = fixtureWorkers.bind(() => raw);
    const sniffer = createMagicSniffer(() => fixtureWorkers.create());
    try {
      let receivedFailure: unknown;
      try {
        await sniffer.sniff(new Uint8Array([1]));
      } catch (error) {
        receivedFailure = error;
      }
      expect(receivedFailure).toBeInstanceOf(Error);
      expect(receivedFailure instanceof Error ? receivedFailure.message : null).toBe(
        mode === "empty-reply" ? "" : "worker failed",
      );
      const closing = sniffer.dispose();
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
      await terminationStarted.promise;
      expect(terminations).toBe(1);
      expect(closed).toBe(false);
      retirement.reject(retired);
      expect(await observed).toBe(retired);
    } finally {
      retirement.resolve(undefined);
      await sniffer.dispose().catch(() => {});
      await release().catch(() => {});
    }
  });
}
