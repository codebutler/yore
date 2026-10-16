import { expect, test } from "bun:test";
import { EngineSession, type EngineSessionFactory } from "./engine-session.ts";
import type { EngineSurfaceEngine, EngineSurfaceHandlers } from "./engine-factories.ts";
import type { WidgetId } from "./renderer/types.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness(factory: EngineSessionFactory) {
  const overlays: Array<string | null> = [];
  const statuses: string[] = [];
  const busy: Array<{ engine: string; holder: string }> = [];
  const handlers: EngineSurfaceHandlers = {
    surfaceId: 1 as WidgetId,
    onOverlay: (message) => overlays.push(message),
    onStatus: (message) => statuses.push(message),
    onLocation: () => {},
    onTitle: () => {},
    onNewWindow: () => {},
  };
  const session = new EngineSession(
    { kind: factory.label, parked: false },
    () => factory,
    handlers,
    (engine, holder) => busy.push({ engine, holder }),
  );
  return { session, overlays, statuses, busy };
}

const load = { type: "load", options: { url: "test://boot" } } as const;

test("commands wait for startup and retain their issued order", async () => {
  const boot = deferred<void>();
  const reload = deferred<void>();
  const calls: string[] = [];
  const factory: EngineSessionFactory = {
    label: "Ordered fixture",
    create: () => ({
      load: () => {
        calls.push("load");
        return boot.promise;
      },
      reload: () => {
        calls.push("reload");
        return reload.promise;
      },
      back: async () => {
        calls.push("back");
      },
      resize: async () => {},
      dispose: () => {},
    }),
  };
  const { session } = harness(factory);
  const loading = session.command(load);
  const reloading = session.command({ type: "reload" });
  const backing = session.command({ type: "back" });
  await Promise.resolve();
  expect(calls).toEqual(["load"]);
  boot.resolve();
  await loading;
  await Promise.resolve();
  expect(calls).toEqual(["load", "reload"]);
  reload.resolve();
  await Promise.all([reloading, backing]);
  expect(calls).toEqual(["load", "reload", "back"]);
  await session.dispose();
});

test("exclusive engine claim lasts until asynchronous teardown finishes", async () => {
  const closing = deferred<void>();
  let creates = 0;
  const factory: EngineSessionFactory = {
    label: "Exclusive fixture",
    exclusive: true,
    create(): EngineSurfaceEngine {
      creates++;
      return {
        load: async () => {},
        reload: async () => {},
        resize: async () => {},
        dispose: () => closing.promise,
      };
    },
  };
  const first = harness(factory);
  const second = harness(factory);
  await first.session.command(load);
  const stopped = first.session.dispose();
  await second.session.command(load);
  expect(creates).toBe(1);
  expect(second.busy).toEqual([{ engine: "Exclusive fixture", holder: "Exclusive fixture" }]);
  closing.resolve();
  await stopped;
  await second.session.command(load);
  expect(creates).toBe(2);
  await second.session.dispose();
});

test("a failed first load releases its claim after teardown, then retries cleanly", async () => {
  const closing = deferred<void>();
  let creates = 0;
  const factory: EngineSessionFactory = {
    label: "Failing fixture",
    exclusive: true,
    create(): EngineSurfaceEngine {
      creates++;
      return {
        load: async () => {
          if (creates === 1) throw new Error("boot failed");
        },
        reload: async () => {},
        resize: async () => {},
        dispose: () => (creates === 1 ? closing.promise : undefined),
      };
    },
  };
  const owner = harness(factory);
  const blocked = harness(factory);
  const failed = owner.session.command(load);
  await Promise.resolve();
  await blocked.session.command(load);
  expect(blocked.busy).toHaveLength(1);
  closing.resolve();
  await failed;
  expect(owner.overlays).toContain("Error: boot failed");
  await owner.session.command(load);
  expect(creates).toBe(2);
  await owner.session.dispose();
  await blocked.session.dispose();
});

test("closing during boot ignores late completion and blocks further commands", async () => {
  const boot = deferred<void>();
  let creates = 0;
  let closes = 0;
  const factory: EngineSessionFactory = {
    label: "Late fixture",
    create: () => {
      creates++;
      return {
        load: () => boot.promise,
        reload: async () => {},
        resize: async () => {},
        dispose: () => {
          closes++;
        },
      };
    },
  };
  const { session, overlays } = harness(factory);
  const starting = session.command(load);
  await Promise.resolve();
  await session.dispose();
  await starting;
  await session.command(load);
  expect(creates).toBe(1);
  expect(closes).toBe(1);
  expect(overlays).toEqual([]);
  boot.resolve();
});
