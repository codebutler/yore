import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { nativeAudioAssets } from "./assets.ts";

test("native audio reader retains checkout resolution, confinement and explicit cancellation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-audio-assets-"));
  const root = pathToFileURL(directory + "/");
  const reader = nativeAudioAssets(root.href);
  try {
    await Bun.write(new URL("sample%20%E9%9F%B3.bin", root), new Uint8Array([0, 128, 255]));
    expect([...(await reader("sample%20%E9%9F%B3.bin"))]).toEqual([0, 128, 255]);
    expect([...(await reader(new URL("sample%20%E9%9F%B3.bin", root)))]).toEqual([0, 128, 255]);
    await rejects(reader("../outside.bin"), /Audio asset outside checkout/);
    await rejects(reader("ftp://example.invalid/file"), /Unsupported audio asset protocol/);
    const canceled = new AbortController();
    const reason = new Error("native read canceled");
    canceled.abort(reason);
    await rejects(reader("sample%20%E9%9F%B3.bin", canceled.signal), (actualFailure: unknown) => {
      expect(actualFailure).toBe(reason);
      return true;
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("native audio reader preserves HTTP Request fields and inherited signal", async () => {
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      return Response.json({
        method: request.method,
        header: request.headers.get("x-audio"),
        body: await request.text(),
      });
    },
  });
  const reader = nativeAudioAssets(new URL("./", import.meta.url).href);
  try {
    const request = new Request(server.url, {
      method: "POST",
      headers: { "x-audio": "native" },
      body: "native request body",
    });
    expect(JSON.parse(new TextDecoder().decode(await reader(request)))).toEqual({
      method: "POST",
      header: "native",
      body: "native request body",
    });
    const controller = new AbortController();
    const reason = new Error("native Request canceled");
    controller.abort(reason);
    const canceled = new Request(server.url, { signal: controller.signal });
    expect(await reader(canceled).catch((error: unknown) => error)).toBe(reason);
    expect([...(await reader("data:application/octet-stream;base64,AID/"))]).toEqual([0, 128, 255]);
  } finally {
    await server.stop(true);
  }
});
