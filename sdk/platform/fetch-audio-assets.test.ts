import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import { fetchAudioAssets } from "./fetch-audio-assets.ts";
import { bindAudioAssets, readAudioAsset } from "./audio-assets.ts";

// Exercise the real host fetch implementation; a Request must never be reduced
// to its URL when it crosses the audio-reader boundary.
test("fetch audio reader preserves Request method, headers, body and URL", async () => {
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      return Response.json({
        method: request.method,
        header: request.headers.get("x-audio"),
        body: await request.text(),
        path: new URL(request.url).pathname + new URL(request.url).search,
      });
    },
  });
  const release = bindAudioAssets(fetchAudioAssets);
  try {
    const request = new Request(new URL("/encoded%20asset?q=%E9%9F%B3", server.url), {
      method: "POST",
      headers: { "x-audio": "request-owned" },
      body: "audio body ☃",
    });
    const response = await readAudioAsset(request);
    expect(JSON.parse(new TextDecoder().decode(response))).toEqual({
      method: "POST",
      header: "request-owned",
      body: "audio body ☃",
      path: "/encoded%20asset?q=%E9%9F%B3",
    });
    expect(request.bodyUsed).toBe(true);
    for (const input of [server.url, server.url.href]) {
      const bytes = await readAudioAsset(input);
      const record: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (record === null || typeof record !== "object" || !("method" in record))
        throw new Error("Expected audio response metadata");
      expect(record.method).toBe("GET");
    }
  } finally {
    release();
    await server.stop(true);
  }
});

test("fetch audio reader retains inherited cancellation and explicit signal override", async () => {
  let began!: () => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/pending") {
        began();
        return pending;
      }
      return new Response(new Uint8Array([1, 2, 3]));
    },
  });
  try {
    const inherited = new AbortController();
    const inheritedFailure = new Error("request canceled");
    inherited.abort(inheritedFailure);
    const request = new Request(server.url, { signal: inherited.signal });
    expect(await fetchAudioAssets(request).catch((error: unknown) => error)).toBe(inheritedFailure);
    // An explicitly supplied live signal replaces the Request's aborted signal,
    // just as the original fetch(input, {signal}) implementation did.
    const override = new AbortController();
    expect([...(await fetchAudioAssets(request, override.signal))]).toEqual([1, 2, 3]);
    const ongoing = fetchAudioAssets(
      new Request(new URL("/pending", server.url)),
      override.signal,
    ).catch((error: unknown) => error);
    await started;
    const failure = new Error("explicit read canceled");
    override.abort(failure);
    expect(await ongoing).toBe(failure);
  } finally {
    finish(new Response());
    await server.stop(true);
  }
});

test("fetch audio reader retains data/blob bytes and HTTP failure context", async () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response("missing", { status: 404 }) });
  const blob = URL.createObjectURL(new Blob([new Uint8Array([0, 128, 255])]));
  try {
    expect([...(await fetchAudioAssets("data:application/octet-stream;base64,AID/"))]).toEqual([
      0, 128, 255,
    ]);
    expect([...(await fetchAudioAssets(blob))]).toEqual([0, 128, 255]);
    await rejects(fetchAudioAssets(server.url), (actualFailure: unknown) => {
      expect(actualFailure).toBeInstanceOf(Error);
      if (!(actualFailure instanceof Error)) return false;
      expect(actualFailure.message).toContain(`Audio asset: HTTP 404: ${server.url}`);
      return true;
    });
  } finally {
    URL.revokeObjectURL(blob);
    await server.stop(true);
  }
});
