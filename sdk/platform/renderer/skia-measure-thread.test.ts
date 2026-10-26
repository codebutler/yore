import { expect, test } from "bun:test";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { SkiaMeasureThread } from "./skia-measure-thread.ts";

function fixture() {
  const workers: {
    onmessage: ((event: unknown) => void) | null;
    onerror: ((event: unknown) => void) | null;
    onmessageerror: (() => void) | null;
    messages: unknown[];
    terminated: boolean;
    postMessage(value: unknown): void;
    terminate(): void;
  }[] = [];
  const unbind = bindModuleWorkerFactory(() => {
    const worker = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      messages: [] as unknown[],
      terminated: false,
      postMessage(value: unknown) {
        this.messages.push(value);
      },
      terminate() {
        this.terminated = true;
      },
    };
    workers.push(worker);
    return worker as unknown as Worker;
  });
  const thread = new SkiaMeasureThread({ faces: {}, stacks: {} });
  return {
    workers,
    thread,
    dispose() {
      thread.dispose();
      unbind();
    },
  };
}
const request = { text: "large", style: { size: 14 }, width: 100, styled: null, wrap: null };

test("measurement worker starts lazily and returns metrics by request id", async () => {
  const f = fixture();
  try {
    expect(f.workers).toHaveLength(0);
    const pending = f.thread.measure(request);
    expect(f.workers).toHaveLength(1);
    expect(f.workers[0].messages[0]).toMatchObject({
      type: "init",
      fonts: { faces: {}, stacks: {} },
    });
    expect(f.workers[0].messages[1]).toMatchObject({ type: "measure", ...request, id: 1 });
    const metrics = {
      width: 42,
      height: 20,
      baseline: 15,
      minContentWidth: 10,
      maxContentWidth: 42,
      lines: 1,
    };
    f.workers[0].onmessage!({ data: { id: 1, metrics } });
    expect(await pending).toEqual(metrics);
  } finally {
    f.dispose();
  }
  expect(f.workers[0].terminated).toBe(true);
});

test("worker death rejects pending work and the next request respawns; disposal rejects everything", async () => {
  const f = fixture();
  try {
    const first = f.thread.measure(request);
    f.workers[0].onerror!({ message: "crashed" });
    await expect(first).rejects.toThrow("crashed");
    expect(f.workers[0].terminated).toBe(true);
    const second = f.thread.measure(request);
    expect(f.workers).toHaveLength(2);
    f.workers[0].onerror!({ message: "late error from retired worker" });
    expect(f.workers[1].terminated).toBe(false);
    f.thread.dispose();
    await expect(second).rejects.toThrow("disposed");
    await expect(f.thread.measure(request)).rejects.toThrow("disposed");
    expect(f.workers[1].terminated).toBe(true);
  } finally {
    f.dispose();
  }
});
