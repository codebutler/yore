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

test("a painter program import failure retires pending surface reads", async () => {
  const worker = spawnPainterWorker(new URL("./missing-painter-program.ts", import.meta.url));
  try {
    const failure = new Promise<string>((resolve) => worker.onError(resolve));
    const read = worker.thread.read(1).then(
      () => "unexpected pixels",
      (error: Error) => error.message,
    );
    expect(await failure).toContain("missing-painter-program");
    expect(await read).toBe("Canvas: the drawing thread stopped");
  } finally {
    worker.terminate();
  }
});
