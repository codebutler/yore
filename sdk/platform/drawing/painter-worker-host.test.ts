import { expect, test } from "bun:test";
import { spawnPainterWorker } from "./painter-worker-host.ts";
import type { JsonValue } from "../../std/json-value.ts";

test("a painter program receives messages queued while its platform entrypoint loads it", async () => {
  const worker = spawnPainterWorker(
    new URL("../../gui/painter-worker-program.fixture.ts", import.meta.url),
  );
  try {
    const received: JsonValue[] = [];
    await new Promise<void>((resolve, reject) => {
      worker.onError((message) => reject(new Error(message)));
      worker.onMessage((value) => {
        received.push(value);
        if (received.length === 3) resolve();
      });
      worker.post("first");
      worker.post({ number: 2 });
      worker.post("last");
    });
    expect(received).toEqual(["first", { number: 2 }, "last"]);
  } finally {
    worker.terminate();
  }
}, 30_000);
