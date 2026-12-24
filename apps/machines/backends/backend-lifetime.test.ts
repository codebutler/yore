import { expect, spyOn, test } from "bun:test";
import { Box, Canvas } from "../../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../../sdk/gui/test-environment.ts";
import { acquireSlot, releaseSlot } from "../../../sdk/lib/emscripten.ts";
import { bindClipboardHost } from "../../../sdk/platform/clipboard.ts";
import * as vnet from "../../../sdk/system/vnet.ts";
import { required } from "../../../sdk/std/testing/required.ts";
import {
  createBackendLifetime,
  retireBackendWorker,
  runBackendCleanup,
  type BackendWorker,
} from "./backend-lifetime.ts";
import type { Backend, Profile, VmHandle } from "./backend-types.ts";
import { qemuBackend } from "./qemu.ts";
import { v86Backend } from "./v86.ts";
import { basiliskiiBackend } from "./basiliskii.ts";
import * as assets from "./catalog-asset.ts";

async function drain() {
  for (let n = 0; n < 16; n++) await Promise.resolve();
}

function workerFixture(
  options: {
    termination?: Promise<void>;
    acknowledge?: boolean;
    bootError?: string;
    /** It never says that it has started. */
    silent?: boolean;
    postFailure?: Error;
  } = {},
) {
  const workers: FixtureWorker[] = [];
  class FixtureWorker extends EventTarget implements BackendWorker {
    onmessage: BackendWorker["onmessage"] = null;
    onmessageerror: BackendWorker["onmessageerror"] = null;
    onerror: BackendWorker["onerror"] = null;
    readonly sent: unknown[] = [];
    terminated = 0;
    constructor(_url?: string | URL, _options?: WorkerOptions) {
      super();
      workers.push(this);
    }
    emit(data: unknown) {
      const event = new MessageEvent("message", { data });
      this.onmessage?.call(this, event);
      this.dispatchEvent(event);
    }
    postMessage(message: unknown, _options?: Transferable[] | StructuredSerializeOptions): void {
      expect(workers).toContain(this);
      this.sent.push(message);
      if (typeof message !== "object" || message === null || !("type" in message)) return;
      if (options.postFailure !== undefined && message.type === "destroy")
        throw options.postFailure;
      if (message.type === "init" && !options.silent)
        queueMicrotask(() => {
          this.emit(
            options.bootError ? { type: "error", message: options.bootError } : { type: "ready" },
          );
        });
      if (message.type === "destroy" && options.acknowledge !== false)
        queueMicrotask(() => {
          this.emit({ type: "destroyed" });
        });
    }
    terminate(): Promise<void> {
      expect(workers).toContain(this);
      this.terminated++;
      return options.termination ?? Promise.resolve();
    }
  }
  return { FixtureWorker, workers };
}

function profile(backend: Backend): Profile {
  return {
    id: "fixture",
    name: "Lifecycle fixture",
    icon: "px-computer",
    description: "No emulator or assets",
    config:
      backend === qemuBackend
        ? { engineFiles: [], pack: [], engineJs: "fixture.js", args: [], net: false }
        : {},
  };
}

function backendFixture(backend: Backend, options: Parameters<typeof workerFixture>[0] = {}) {
  const host = recordingEnvironment();
  const container = new Box();
  host.environment.mount(container);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  const workers = workerFixture(options);
  Object.defineProperty(globalThis, "Worker", { value: workers.FixtureWorker, configurable: true });
  const port = {
    id: "fixture-port",
    detach() {
      expect(this).toBe(port);
    },
  };
  const detach = spyOn(port, "detach");
  const enabled = spyOn(vnet, "isEnabled").mockReturnValue(true);
  const addPort = spyOn(vnet, "addPort").mockReturnValue(port);
  let running: VmHandle | undefined;
  return {
    container,
    host,
    workers: workers.workers,
    detach,
    async boot(config: Record<string, unknown> = {}, signal?: AbortSignal) {
      const selected = profile(backend);
      running = await backend.boot(
        container,
        { ...selected, config: { ...selected.config, ...config } },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        signal,
      );
      return running;
    },
    async dispose() {
      try {
        if (running && container.childNodes.length) await running.destroy();
      } finally {
        detach.mockRestore();
        enabled.mockRestore();
        addPort.mockRestore();
        if (descriptor) Object.defineProperty(globalThis, "Worker", descriptor);
        else Reflect.deleteProperty(globalThis, "Worker");
        container.dispose();
        host.environment.dispose();
      }
    },
  };
}

test("backend close is prepublished, eager and idempotent while pending native jobs retire", async () => {
  const life = createBackendLifetime();
  const pending = Promise.withResolvers<undefined>();
  const calls: string[] = [];
  life.own(pending.promise);
  let nested: Promise<void> | undefined;
  const closed = life.close(() => {
    calls.push("cleanup");
    nested = life.close(() => {
      calls.push("duplicate");
    });
  });
  expect(nested).toBe(closed);
  expect(life.isActive()).toBe(false);
  expect(calls).toEqual(["cleanup"]);
  let settled = false;
  const observed = closed.then(() => {
    settled = true;
  });
  await drain();
  expect(settled).toBe(false);
  pending.resolve(undefined);
  await observed;
});

test("backend caller-owned jobs are joined with their exact promise and error remains caller-owned", async () => {
  const life = createBackendLifetime();
  const pending = Promise.withResolvers<undefined>();
  expect(life.returned(pending.promise)).toBe(pending.promise);
  const observed = pending.promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  let settled = false;
  const closed = life
    .close(() => {})
    .then(() => {
      settled = true;
    });
  await drain();
  expect(settled).toBe(false);
  const failure = new Error("RPC refused");
  pending.reject(failure);
  expect(await observed).toBe(failure);
  await closed;
});

test("backend cleanup preserves eager synchronous order and continues after native completion fails", async () => {
  const pending = Promise.withResolvers<undefined>();
  const calls: string[] = [];
  const failure = new Error("native termination failed");
  const observed = runBackendCleanup([
    () => {
      calls.push("port");
    },
    () => {
      calls.push("terminate");
      return pending.promise;
    },
    () => {
      calls.push("screen");
    },
  ]).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(calls).toEqual(["port", "terminate"]);
  pending.reject(failure);
  expect(await observed).toBe(failure);
  expect(calls).toEqual(["port", "terminate", "screen"]);
});

test("backend close retains independent cleanup and callback failures", async () => {
  const life = createBackendLifetime();
  const pending = Promise.withResolvers<undefined>();
  const first = new Error("callback failed"),
    second = new Error("cleanup failed");
  life.own(pending.promise);
  const observed = life
    .close(() => {
      throw second;
    })
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  pending.reject(first);
  const failure = await observed;
  expect(failure).toBeInstanceOf(AggregateError);
  if (!(failure instanceof AggregateError)) throw new Error("expected both original failures");
  expect(failure.errors).toEqual([second, first]);
});

test("worker retirement keeps destroy/ack/terminate order and waits for actual termination", async () => {
  const pending = Promise.withResolvers<undefined>();
  const f = workerFixture({ termination: pending.promise });
  const worker = new f.FixtureWorker();
  let settled = false;
  const retired = retireBackendWorker(worker).then(() => {
    settled = true;
  });
  expect(worker.sent).toEqual([{ type: "destroy" }]);
  await drain();
  expect(worker.terminated).toBe(1);
  expect(settled).toBe(false);
  pending.resolve(undefined);
  await retired;
});

test("worker retirement still terminates after destroy post throws and preserves raw failure", async () => {
  const failure = new Error("native post failed");
  const f = workerFixture({ postFailure: failure });
  const worker = new f.FixtureWorker();
  const observed = retireBackendWorker(worker).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(await observed).toBe(failure);
  expect(worker.terminated).toBe(1);
});

test("worker retirement's bounded fallback still terminates a silent transport", async () => {
  const f = workerFixture({ acknowledge: false });
  const worker = new f.FixtureWorker();
  await retireBackendWorker(worker, 1);
  expect(worker.terminated).toBe(1);
});

for (const backend of [qemuBackend, v86Backend]) {
  test(`${backend.id} mock transport destroy joins termination, cleans its screen and settles pending RPCs`, async () => {
    const pending = Promise.withResolvers<undefined>();
    const f = backendFixture(backend, { termination: pending.promise });
    try {
      const handle = await f.boot();
      const worker = required(f.workers[0], "mock backend worker");
      const saved = handle.saveState().then(
        () => undefined,
        (error: unknown) => error,
      );
      const retired = handle.destroy();
      expect(handle.destroy()).toBe(retired);
      await drain();
      expect(worker.terminated).toBe(1);
      expect(f.container.childNodes).toHaveLength(1);
      const saveFailure = await saved;
      expect(saveFailure).toBeInstanceOf(Error);
      if (!(saveFailure instanceof Error)) throw new Error("pending save was not rejected");
      expect(saveFailure.message).toContain("destroyed");
      pending.resolve(undefined);
      await retired;
      expect(f.container.childNodes).toHaveLength(0);
      if (backend === v86Backend) expect(f.detach).toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve(undefined);
      await f.dispose();
    }
  });

  test(`${backend.id} start that hangs ends when its window closes`, async () => {
    const f = backendFixture(backend, { silent: true });
    const closing = new AbortController();
    try {
      const ended = f.boot({}, closing.signal).then(
        () => "started",
        () => "cancelled",
      );
      const started = () =>
        f.workers[0]?.sent.some((message) => (message as { type?: string }).type === "init");
      while (!started()) await new Promise((resolve) => setTimeout(resolve, 1));
      closing.abort();
      expect(await ended).toBe("cancelled");
      expect(required(f.workers[0], "hanging mock worker").terminated).toBe(1);
      expect(f.container.childNodes).toHaveLength(0);
    } finally {
      await f.dispose();
    }
  });

  test(`${backend.id} mock worker boot refusal retires its worker and screen`, async () => {
    const f = backendFixture(backend, { bootError: "fixture engine refused" });
    try {
      const observed = f.boot().then(
        () => undefined,
        (error: unknown) => error,
      );
      const failure = await observed;
      expect(failure).toBeInstanceOf(Error);
      if (!(failure instanceof Error)) throw new Error("expected original boot failure");
      expect(failure.message).toBe("fixture engine refused");
      expect(required(f.workers[0], "refused mock worker").terminated).toBe(1);
      expect(f.container.childNodes).toHaveLength(0);
    } finally {
      await f.dispose();
    }
  });
}

test("Basilisk asset refusal cleans its screen and releases the real exclusive slot", async () => {
  const container = new Box();
  const failure = new Error("fixture ROM refused");
  const read = spyOn(assets, "readCatalogAsset").mockRejectedValue(failure);
  try {
    const observed = basiliskiiBackend
      .boot(container, {
        ...profile(basiliskiiBackend),
        config: { rom: "fixture", disk: "fixture", ramsize: 1 },
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(await observed).toBe(failure);
    expect(container.childNodes).toHaveLength(0);
    acquireSlot("fixture-after-basilisk", "Fixture");
    releaseSlot("fixture-after-basilisk");
  } finally {
    read.mockRestore();
    container.dispose();
    releaseSlot("basiliskii");
  }
});

test("a Basilisk start whose download hangs ends when its window closes", async () => {
  const container = new Box();
  const closing = new AbortController();
  const asked = spyOn(globalThis, "fetch").mockImplementation(
    ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new Error("the download was ended"));
        });
      })) as typeof fetch,
  );
  try {
    const ended = basiliskiiBackend
      .boot(
        container,
        { ...profile(basiliskiiBackend), config: { rom: "fixture", disk: "fixture", ramsize: 1 } },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        closing.signal,
      )
      .then(
        () => "started",
        (error: unknown) => (error as Error).message,
      );
    await drain();
    expect(asked).toHaveBeenCalledTimes(1);
    closing.abort();
    expect(await ended).toBe("the download was ended");
    expect(container.childNodes).toHaveLength(0);
    // Another start may have the engine at once.
    acquireSlot("fixture-after-basilisk", "Fixture");
    releaseSlot("fixture-after-basilisk");
  } finally {
    asked.mockRestore();
    container.dispose();
    releaseSlot("basiliskii");
  }
});

test("QEMU admitted clipboard read is joined and cannot post its late text after teardown", async () => {
  const pending = Promise.withResolvers<string | null>();
  let reads = 0;
  const release = bindClipboardHost({
    readText() {
      reads++;
      return pending.promise;
    },
    writeText: () => Promise.resolve(true),
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(true),
  });
  const f = backendFixture(qemuBackend);
  try {
    const handle = await f.boot({ clipboard: true });
    const canvas = required(f.container.childNodes[0]?.childNodes[0], "QEMU fixture canvas");
    if (!(canvas instanceof Canvas)) throw new Error("QEMU screen did not contain its canvas");
    f.host.renderer.emit({
      type: "pointer",
      id: canvas.id,
      phase: "down",
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 1,
      clientX: 2,
      clientY: 2,
      movementX: 0,
      movementY: 0,
      pressure: 0.5,
      bounds: { left: 0, top: 0, width: 720, height: 400, right: 720, bottom: 400 },
      modifiers: { ctrl: false, alt: false, shift: false, meta: false },
    });
    // It asks first whether a password was copied.
    await drain();
    expect(reads).toBe(1);
    let settled = false;
    const retired = handle.destroy().then(() => {
      settled = true;
    });
    await drain();
    expect(settled).toBe(false);
    pending.resolve("late native clipboard");
    await retired;
    const worker = required(f.workers[0], "clipboard fixture worker");
    expect(
      worker.sent.some(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          "type" in message &&
          message.type === "clip-in",
      ),
    ).toBe(false);
  } finally {
    pending.resolve(null);
    release();
    await f.dispose();
  }
});

for (const backend of [qemuBackend, v86Backend]) {
  test(`${backend.id} native termination rejection still releases the screen and preserves failure identity`, async () => {
    const pending = Promise.withResolvers<undefined>();
    const f = backendFixture(backend, { termination: pending.promise });
    try {
      const handle = await f.boot();
      const observed = handle.destroy().then(
        () => undefined,
        (error: unknown) => error,
      );
      await drain();
      const failure = new Error("native worker retirement failed");
      pending.reject(failure);
      expect(await observed).toBe(failure);
      expect(f.container.childNodes).toHaveLength(0);
    } finally {
      pending.resolve(undefined);
      await f.dispose();
    }
  });
}

test("backend close observes the native job returned by a synchronously reentrant host callback", async () => {
  const life = createBackendLifetime();
  const pending = Promise.withResolvers<undefined>();
  let closed: Promise<void> | undefined;
  const callback = () => {
    closed = life.close(() => {});
    return pending.promise;
  };
  life.own(callback());
  let settled = false;
  const observed = required(closed, "reentrant close receipt").then(
    () => {
      settled = true;
      return undefined;
    },
    (error: unknown) => {
      settled = true;
      return error;
    },
  );
  await drain();
  expect(settled).toBe(false);
  const failure = new Error("native callback completion failed");
  pending.reject(failure);
  expect(await observed).toBe(failure);
});
