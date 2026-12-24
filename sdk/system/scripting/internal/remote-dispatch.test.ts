import { expect, test } from "bun:test";
import { RemoteAppGone, type AppPlace, type RemoteAppCall } from "../../../platform/remote-apps.ts";
import type { createAppDispatcher } from "./app-dispatch.ts";
import { acrossProcesses, answerRemoteCall } from "./remote-dispatch.ts";

type Dispatcher = ReturnType<typeof createAppDispatcher>;
const APPS = {
  me: { label: "Me" },
  calc: { label: "Calculator" },
  firefox: { label: "Firefox" },
};

function rig(options: { running?: string[]; deny?: boolean; gone?: boolean } = {}) {
  const log: string[] = [];
  const running = new Set(options.running);
  const local = {
    exists: (id: string) => id in APPS,
    listApps: () => Object.keys(APPS).map((id) => ({ id, isRunning: id === "me" })),
    launch: (id: string) => Promise.resolve(void log.push(`local launch ${id}`)),
    windows: () => [{ id: "w", app: "me" }],
    tell: (id: string, verb: string) => Promise.resolve(`local ${id}.${verb}`),
  } as unknown as Dispatcher;
  const place = (id: string): AppPlace =>
    id === "calc" ? "elsewhere" : id === "firefox" ? "program" : "here";
  const all = acrossProcesses(
    local,
    {
      place,
      running: (ids) => Promise.resolve(new Set(ids.filter((id) => running.has(id)))),
      start(id, told) {
        log.push(`start ${id}${told ? " told" : ""}`);
        running.add(id);
        return Promise.resolve();
      },
      call(id, { operation, args }, forward) {
        log.push(`${id} ${operation} ${JSON.stringify(args)}${forward ? " forward" : ""}`);
        if (options.gone) return Promise.reject(new RemoteAppGone("gone"));
        return Promise.resolve({
          value: operation === "windows" ? [{ id: "w1", app: "own-id" }] : 42,
        });
      },
      kill: (id) => Promise.resolve(void log.push(`kill ${id}`)),
    },
    {
      apps: APPS,
      raises: (_id, verb) => verb !== "display",
      checkPermission: (id, verb) => {
        log.push(`ask ${id}.${verb}`);
        return options.deny ? Promise.reject(new Error("PERMISSION_DENIED")) : Promise.resolve();
      },
    },
  );
  return { all, log };
}

test("a verb goes to the app's own process, which is started for it without its window", async () => {
  const { all, log } = rig();
  expect(await all.tell("calc", "press", { key: "7" })).toBe(42);
  expect(await all.tell("calc", "display", null)).toBe(42);
  expect(log).toEqual([
    "ask calc.press",
    "start calc told",
    'calc tell ["press",{"key":"7"},null] forward',
    "ask calc.display",
    'calc tell ["display",null,null]',
  ]);
});

test("the user is asked before an app is so much as started", async () => {
  const { all, log } = rig({ deny: true });
  expect(await all.tell("calc", "press", null).catch(String)).toContain("PERMISSION_DENIED");
  expect(await all.launch("calc").catch(String)).toContain("PERMISSION_DENIED");
  expect(log).toEqual(["ask calc.press", "ask calc.launch"]);
});

test("what an app that is not running is asked does not start it", async () => {
  const { all, log } = rig();
  expect(await all.windows("calc")).toEqual([]);
  expect(await all.isVisible("calc")).toBe(false);
  expect(await all.tell("calc", "windowCount", null)).toBe(0);
  await all.quit("calc");
  await all.hide("calc");
  expect(log.filter((line) => !line.startsWith("ask"))).toEqual([]);
});

test("a window is known by the id its app has here", async () => {
  const { all, log } = rig({ running: ["calc"] });
  expect(await all.windows("calc")).toEqual([{ id: "w1", app: "calc" }] as never);
  await all.actOnWindow({ app: "calc", id: "w1" }, "focus");
  await all.actOnWindow({ app: "calc", id: "w1" }, "minimize");
  expect(log.slice(1)).toEqual([
    "ask calc.focus",
    'calc actOnWindow ["w1","focus"] forward',
    "ask calc.minimize",
    'calc actOnWindow ["w1","minimize"]',
  ]);
});

test("an app that quits before it answers has quit", async () => {
  const { all } = rig({ running: ["calc"], gone: true });
  await all.quit("calc");
  expect(
    await all.tell("calc", "press", null).catch((error: unknown) => (error as Error).name),
  ).toBe("RemoteAppGone");
});

test("another program is opened, and says it takes no calls", async () => {
  const { all, log } = rig({ running: ["firefox"] });
  await all.launch("firefox");
  expect(log).toEqual(["local launch firefox"]);
  for (const refused of [
    all.tell("firefox", "openTab", null),
    all.quit("firefox"),
    all.windows("firefox"),
  ])
    expect(await refused.catch((error: unknown) => (error as { code?: string }).code)).toBe(
      "NOT_SCRIPTABLE",
    );
  expect((await all.listApps()).map(({ id, isRunning }) => [id, isRunning])).toEqual([
    ["me", false],
    ["calc", false],
    ["firefox", true],
  ] as never);
});

test("this process's own app is asked here", async () => {
  const { all, log } = rig();
  expect(await all.tell("me", "x", null)).toBe("local me.x");
  expect(await all.windows("me")).toEqual([{ id: "w", app: "me" }] as never);
  expect(log).toEqual([]);
});

test("the app's side runs what it is asked on its own app, and nothing else", async () => {
  const asked: unknown[] = [];
  const note =
    (name: string) =>
    (...args: unknown[]) => {
      asked.push([name, ...args]);
      return Promise.resolve(name === "tellBin" ? new Uint8Array([7]) : "done");
    };
  const own = {
    tell: note("tell"),
    tellBin: note("tellBin"),
    actOnWindow: note("actOnWindow"),
  } as unknown as Dispatcher;
  const ask = (call: RemoteAppCall) => answerRemoteCall(own, "sums", call);
  expect(await ask({ operation: "tell", args: ["add", { a: 1 }, null] })).toEqual({
    value: "done",
  });
  expect((await ask({ operation: "tellBin", args: ["png", null, null] })).bytes).toEqual(
    new Uint8Array([7]),
  );
  await ask({ operation: "actOnWindow", args: ["w1", "close"] });
  expect(asked).toEqual([
    ["tell", "sums", "add", { a: 1 }, null],
    ["tellBin", "sums", "png", null, null, null],
    ["actOnWindow", { app: "sums", id: "w1" }, "close"],
  ]);
  for (const operation of ["listApps", "launch", "constructor", "toString"])
    expect(
      await ask({ operation, args: [] }).catch(
        (error: unknown) => (error as { code?: string }).code,
      ),
    ).toBe("UNKNOWN_VERB");
});
