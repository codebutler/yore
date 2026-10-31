import { expect, test } from "bun:test";
import { installGeckoThreadDebug } from "./thread-debug.ts";

test("session debug records a pthread error even without detailed thread tracing", () => {
  const originalWorker = self.Worker;
  const originalPost = self.postMessage;
  const sent: unknown[] = [];
  class FakeWorker {
    readonly listeners = new Map<string, ((event: unknown) => void)[]>();
    constructor(_url: string | URL, _options?: WorkerOptions) {}
    addEventListener(type: string, listener: (event: unknown) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) || []), listener]);
    }
    postMessage(_message: unknown, _options?: unknown) {}
    emit(type: string, event: unknown) {
      for (const listener of this.listeners.get(type) || []) listener(event);
    }
  }
  try {
    self.Worker = FakeWorker as unknown as typeof Worker;
    self.postMessage = ((message: unknown) => sent.push(message)) as typeof self.postMessage;
    installGeckoThreadDebug(false, false, undefined, true);
    const worker = new self.Worker("pthread.js", { name: "em-pthread-1" });
    worker.postMessage({ cmd: 2, pthread_ptr: 123, start_routine: 456, arg: 0 });
    (worker as unknown as FakeWorker).emit("error", {
      message: "Maximum call stack size exceeded",
      preventDefault() {},
      stopImmediatePropagation() {},
    });
    expect(sent).toContainEqual({
      type: "thread-log",
      text: "[gecko-thread] pthread error ptr=123 name=em-pthread-1: Maximum call stack size exceeded",
    });
    expect(sent).toContainEqual({
      type: "fatal",
      text: "pthread em-pthread-1: Maximum call stack size exceeded",
    });
  } finally {
    self.Worker = originalWorker;
    self.postMessage = originalPost;
  }
});

test("a thread death line reports memBytes only when the thread sent it", () => {
  const originalWorker = self.Worker;
  const originalPost = self.postMessage;
  const sent: { type?: string; text?: string }[] = [];
  class FakeWorker {
    readonly listeners = new Map<string, ((event: unknown) => void)[]>();
    constructor(_url: string | URL, _options?: WorkerOptions) {}
    addEventListener(type: string, listener: (event: unknown) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) || []), listener]);
    }
    postMessage(_message: unknown, _options?: unknown) {}
    emit(type: string, event: unknown) {
      for (const listener of this.listeners.get(type) || []) listener(event);
    }
  }
  const death = (worker: FakeWorker, extra: Record<string, unknown>) =>
    worker.emit("message", {
      data: {
        geckoThread: "death",
        name: "em-pthread-1",
        ptr: 7,
        message: "unreachable",
        ...extra,
      },
      stopImmediatePropagation() {},
    });
  try {
    self.Worker = FakeWorker as unknown as typeof Worker;
    self.postMessage = ((message: { type?: string; text?: string }) =>
      sent.push(message)) as typeof self.postMessage;
    installGeckoThreadDebug(true, false);
    const worker = new self.Worker("pthread.js", {
      name: "em-pthread-1",
    }) as unknown as FakeWorker;
    death(worker, { memBytes: 1_400_000_000 });
    death(worker, {});
    const deaths = sent
      .map((m) => m.text || "")
      .filter((text) => text.startsWith("[gecko-thread] DEATH"));
    expect(deaths).toEqual([
      "[gecko-thread] DEATH ptr=7 name=em-pthread-1 unreachable memBytes=1400000000",
      "[gecko-thread] DEATH ptr=7 name=em-pthread-1 unreachable",
    ]);
  } finally {
    self.Worker = originalWorker;
    self.postMessage = originalPost;
  }
});
