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
