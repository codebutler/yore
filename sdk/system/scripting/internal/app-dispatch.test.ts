import { propertyAt } from "../../../std/record.ts";
import type {
  DispatchWindowBounds,
  DispatchAppEntry,
  DispatchWm,
  DispatcherDependencies,
} from "./app-dispatch.ts";

type StubWindow = ReturnType<typeof stubWin>;
interface FixtureOptions {
  apps?: Record<string, DispatchAppEntry>;
  instances?: Record<string, Record<string, unknown> | undefined>;
  running?: string[];
  windows?: Record<string, StubWindow[] | undefined>;
  wm?: Partial<DispatchWm<StubWindow>>;
  dictionary?: DispatcherDependencies["dictionary"];
}
import { fixturePromise } from "../../../std/testing/promise.ts";

import { test, expect } from "bun:test";
import { createAppDispatcher, DispatchError, isStandardVerb } from "./app-dispatch.ts";
import { YoreError } from "../../../std/errors.ts";

// Build a minimal stub registry/wm. Each test customises as needed.
function makeFixture({
  apps = {},
  instances = {},
  running = [],
  windows = {},
  wm: wmExtra = {},
  dictionary = null,
}: FixtureOptions = {}) {
  const calls: unknown[][] = [];
  const trackedActivations: StubWindow[] = [];
  const registry = {
    APPS: apps,
    listRunningProcesses: () =>
      running.map((id) => ({ id, label: propertyAt(apps, id)?.label || id })),
    isAppActive: (id: string) => running.includes(id),
    appWindows: (id: string) => windows[id] || [],
    loadAppModule: (id: string) => {
      return fixturePromise(() => {
        calls.push(["load", id]);
        const inst = instances[id];
        if (!inst) throw new Error("test: no instance for " + id);
        return inst;
      });
    },
    openApp: (id: string, ...args: unknown[]) => {
      return fixturePromise(() => {
        calls.push(["open", id, ...args]);
      });
    },
    quitApp: (id: string) => {
      return fixturePromise(() => {
        calls.push(["quit", id]);
      });
    },
    killApp: (id: string) => {
      calls.push(["kill", id]);
    },
  };
  const wm = {
    activateWindow: (w: StubWindow) => {
      trackedActivations.push(w);
    },
    ...wmExtra,
  };
  return {
    dispatch: createAppDispatcher({
      registry,
      wm,
      dictionary,
      projectWindowSystem: (win) => win,
    }),
    calls,
    activations: trackedActivations,
  };
}

// A semantic Window-shaped stub. `id` is instanceKey (the stable id
// ensureWindowId prefers); `label` is the title resolveNamedWindow matches
// second.
function stubWin({
  id,
  label = "",
  app = null,
  group = null,
  minimized = false,
  active = false,
  closed = false,
  bounds = { left: 0, top: 0, width: 100, height: 100 },
}: {
  id?: string | number | null;
  label?: string;
  app?: string | null;
  group?: string | null;
  minimized?: boolean;
  active?: boolean;
  closed?: boolean;
  bounds?: DispatchWindowBounds;
} = {}) {
  const flags = { minimized, active, closed, collapsed: false };
  const frame = { ...bounds };
  const win = {
    instanceKey: () => id,
    label: () => label || "",
    name: () => label || "",
    app: () => app,
    group: () => group,
    frameState: () => ({ ...flags, visible: !flags.closed }),
    title: (_value: string): void => {},
    setGeometry: (geom: Partial<DispatchWindowBounds>) => Object.assign(frame, geom),
    frame: () => frame,
    _flags: flags,
    _frame: frame,
  };
  return win;
}

test("isStandardVerb covers every Standard Suite verb", () => {
  for (const v of [
    "launch",
    "activate",
    "quit",
    "kill",
    "show",
    "hide",
    "isVisible",
    "isRunning",
    "windows",
    "windowCount",
  ]) {
    expect(isStandardVerb(v)).toBe(true);
  }
  expect(isStandardVerb("openCompose")).toBe(false);
  expect(isStandardVerb("nonsense")).toBe(false);
});

test("list returns one row per app with running flag set", () => {
  const { dispatch } = makeFixture({
    apps: {
      mail: { label: "Mail", kind: "app" },
      snake: { label: "Snake", kind: "wallpaper" },
    },
    running: ["mail"],
  });
  const rows = dispatch.listApps();
  expect(rows).toHaveLength(2);
  const mail = rows.find((r) => r.id === "mail");
  expect(mail).toMatchObject({ id: "mail", label: "Mail", kind: "app", isRunning: true });
  const snake = rows.find((r) => r.id === "snake");
  expect(snake).toMatchObject({ id: "snake", kind: "wallpaper", isRunning: false });
});

test("exists / isRunning", () => {
  const { dispatch } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    running: ["mail"],
  });
  expect(dispatch.exists("mail")).toBe(true);
  expect(dispatch.exists("nope")).toBe(false);
  expect(dispatch.isRunning("mail")).toBe(true);
  expect(dispatch.isRunning("nope")).toBe(false);
});

test("launch loads instance and awaits mod.show for windowed apps", async () => {
  const inst: { show: () => Promise<void>; _shown?: boolean } = {
    show: () => {
      return fixturePromise(() => {
        inst._shown = true;
      });
    },
  };
  const { dispatch } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: { mail: inst },
  });
  await dispatch.launch("mail");
  expect(inst._shown).toBe(true);
});

test("launch routes visual kinds through openApp", async () => {
  const { dispatch, calls } = makeFixture({
    apps: { snake: { label: "Snake", kind: "wallpaper" } },
  });
  await dispatch.launch("snake");
  expect(calls).toEqual([["open", "snake"]]);
});

test("launch throws VERB_NOT_IMPLEMENTED if windowed instance has no show", async () => {
  const { dispatch } = makeFixture({
    apps: { broken: { label: "Broken", kind: "app" } },
    instances: {
      broken: {
        /* no show */
      },
    },
  });
  try {
    await dispatch.launch("broken");
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("VERB_NOT_IMPLEMENTED");
  }
});

test("launch on unknown app throws UNKNOWN_APP", async () => {
  const { dispatch } = makeFixture({});
  try {
    await dispatch.launch("ghost");
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e).toBeInstanceOf(DispatchError);
    expect(e.code).toBe("UNKNOWN_APP");
  }
});

test("activate launches then focuses front window for windowed apps", async () => {
  const w1 = stubWin({ id: "w1", active: true });
  const w2 = stubWin({ id: "w2" });
  const inst = { show: async () => {} };
  const { dispatch, activations } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: { mail: inst },
    windows: { mail: [w1, w2] },
  });
  await dispatch.activate("mail");
  // Skips minimized windows; w1 doesn't have `minimized` set so it's picked.
  expect(activations).toEqual([w1]);
});

test("activate on a visual doesn't try to focus a window", async () => {
  const { dispatch, calls, activations } = makeFixture({
    apps: { snake: { label: "Snake", kind: "wallpaper" } },
  });
  await dispatch.activate("snake");
  expect(calls).toEqual([["open", "snake"]]);
  expect(activations).toEqual([]);
});

test("activate picks first non-minimized window", async () => {
  const minimized = stubWin({ minimized: true });
  const visible = stubWin({});
  const { dispatch, activations } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    instances: { text: { show: async () => {} } },
    windows: { text: [minimized, visible] },
  });
  await dispatch.activate("text");
  expect(activations).toEqual([visible]);
});

test("activate falls back to first window if all are minimized", async () => {
  const m1 = stubWin({ minimized: true });
  const m2 = stubWin({ minimized: true });
  const { dispatch, activations } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    instances: { text: { show: async () => {} } },
    windows: { text: [m1, m2] },
  });
  await dispatch.activate("text");
  expect(activations).toEqual([m1]);
});

test("quit and kill route to the registry", async () => {
  const { dispatch, calls } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
  });
  await dispatch.quit("mail");
  await dispatch.kill("mail");
  expect(calls).toEqual([
    ["quit", "mail"],
    ["kill", "mail"],
  ]);
});

test("show calls mod.show on windowed apps", async () => {
  const mailInstance: { show: () => Promise<void>; _shown?: boolean } = {
    show: () => {
      return fixturePromise(() => {
        mailInstance._shown = true;
      });
    },
  };
  const { dispatch } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: { mail: mailInstance },
  });
  await dispatch.show("mail");
  expect(mailInstance._shown).toBe(true);
});

test("show on a wallpaper throws KIND_MISMATCH", async () => {
  const { dispatch } = makeFixture({
    apps: { snake: { label: "Snake", kind: "wallpaper" } },
  });
  try {
    await dispatch.show("snake");
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("KIND_MISMATCH");
  }
});

test("hide on a wallpaper throws KIND_MISMATCH naming launch/quit", async () => {
  const { dispatch } = makeFixture({
    apps: { snake: { label: "Snake", kind: "wallpaper" } },
  });
  try {
    await dispatch.hide("snake");
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("KIND_MISMATCH");
    expect(e.message).toContain("use launch or quit");
  }
});

test("window queries answer for a wallpaper: no windows, visible while running", () => {
  const idle = makeFixture({ apps: { snake: { label: "Snake", kind: "wallpaper" } } });
  expect(idle.dispatch.windows("snake")).toEqual([]);
  expect(idle.dispatch.windowCount("snake")).toBe(0);
  expect(idle.dispatch.isVisible("snake")).toBe(false);
  const running = makeFixture({
    apps: { snake: { label: "Snake", kind: "wallpaper" } },
    running: ["snake"],
  });
  expect(running.dispatch.isVisible("snake")).toBe(true);
  expect(running.dispatch.windows("snake")).toEqual([]);
});

test("show on instance without show() throws VERB_NOT_IMPLEMENTED", async () => {
  const { dispatch } = makeFixture({
    apps: { broken: { label: "Broken", kind: "app" } },
    instances: {
      broken: {
        /* no show */
      },
    },
  });
  try {
    await dispatch.show("broken");
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("VERB_NOT_IMPLEMENTED");
  }
});

test("isVisible delegates to registry.isAppActive", () => {
  const { dispatch } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    running: ["mail"],
  });
  expect(dispatch.isVisible("mail")).toBe(true);
});

test("windows snapshots have the expected shape", () => {
  const win = stubWin({
    id: "42",
    app: "text",
    label: "Hello.txt",
    active: true,
    bounds: { left: 100, top: 50, width: 800, height: 600 },
  });
  const { dispatch } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    windows: { text: [win] },
  });
  const snaps = dispatch.windows("text");
  expect(snaps).toEqual([
    {
      id: "42",
      app: "text",
      label: "Hello.txt",
      group: null,
      minimized: false,
      collapsed: false,
      focused: true,
      bounds: [100, 50, 800, 600],
    },
  ]);
  expect(dispatch.windowCount("text")).toBe(1);
});

test("tell dispatches Standard Suite verbs directly", async () => {
  const inst: { show: () => Promise<void>; _shown?: boolean } = {
    show: () => {
      return fixturePromise(() => {
        inst._shown = true;
      });
    },
  };
  const { dispatch } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: { mail: inst },
  });
  await dispatch.tell("mail", "launch", null);
  expect(inst._shown).toBe(true);
});

test("tell calls the named method on the app's instance", async () => {
  let received: unknown;
  const inst = {
    openCompose: (args: unknown) => {
      return fixturePromise(() => {
        received = args;
        return "draft-123";
      });
    },
  };
  const { dispatch } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: { mail: inst },
  });
  const result = await dispatch.tell("mail", "openCompose", { to: "alice" });
  expect(received).toEqual({ to: "alice" });
  expect(result).toBe("draft-123");
});

test("tell resolves a verb from the manifest's scripting module, loaded once", async () => {
  const calls: unknown[] = [];
  const handlers = {
    press: (args: unknown) => {
      calls.push(args);
      return "pressed";
    },
  };
  let loaded = 0;
  const { dispatch } = makeFixture({
    apps: {
      calc: {
        label: "Calc",
        kind: "app",
        scripting: () => {
          loaded++;
          return Promise.resolve(handlers);
        },
      },
    },
    instances: { calc: {} }, // lifecycle-only instance, no press()
  });
  expect(await dispatch.tell("calc", "press", { key: "2" })).toBe("pressed");
  await dispatch.tell("calc", "press", { key: "3" });
  expect(calls).toEqual([{ key: "2" }, { key: "3" }]);
  expect(loaded).toBe(1); // lazily loaded once, then cached
});

test("tell validates args against the scripting module's Zod schema", async () => {
  // Duck-typed schema (a real zod schema exposes the same safeParse shape).
  const pressSchema = {
    safeParse: (a: unknown) =>
      a !== null &&
      typeof a === "object" &&
      "key" in a &&
      typeof a.key === "string" &&
      a.key.length > 0
        ? { success: true, data: { key: a.key } }
        : {
            success: false,
            error: { issues: [{ path: ["key"], message: "expected a non-empty string" }] },
          },
  };
  let received: unknown = null;
  const { dispatch } = makeFixture({
    apps: {
      calc: {
        label: "Calc",
        kind: "app",
        scripting: () =>
          Promise.resolve({
            schemas: { press: pressSchema },
            press: (a: unknown) => (received = a),
          }),
      },
    },
    instances: { calc: {} },
  });
  await dispatch.tell("calc", "press", { key: "2", extra: "dropped" });
  expect(received).toEqual({ key: "2" }); // handler gets the PARSED args
  {
    expect(dispatch.tell("calc", "press", { key: "" })).rejects.toMatchObject({
      code: "BAD_ARGS",
    });
    await Promise.resolve();
  }
});

test("tell validates input and output on verb() records in scripting.verbs", async () => {
  const { z } = await import("../../../../vendor/zod/zod.mjs");
  const { verb } = await import("../verb.ts");
  const seen: Array<{ key: string; repeat: number }> = [];
  let badReturn = false;
  const { dispatch } = makeFixture({
    apps: {
      calc: {
        label: "Calc",
        kind: "app",
        scripting: () =>
          Promise.resolve({
            verbs: {
              press: verb(
                z.object({ key: z.string().min(1), repeat: z.number().int().default(1) }),
                z.object({ display: z.string() }),
                (args) => {
                  seen.push(args);
                  if (badReturn) return { display: 123 } as unknown as { display: string };
                  return { display: args.key.repeat(args.repeat), extra: "dropped" } as {
                    display: string;
                  };
                },
              ),
            },
          }),
      },
    },
    instances: {
      calc: {
        // Instance method must be shadowed by scripting.verbs.press.
        press: () => {
          throw new Error("instance press() should not be called");
        },
      },
    },
  });

  // Valid input applies defaults and output schema strips undeclared fields.
  const ok = await dispatch.tell("calc", "press", { key: "7" });
  expect(ok).toEqual({ display: "7" });
  expect(seen).toEqual([{ key: "7", repeat: 1 }]);

  // Invalid input fails with BAD_ARGS before run() executes.
  let badArgsErr: unknown = null;
  try {
    await dispatch.tell("calc", "press", { key: "" });
  } catch (err) {
    badArgsErr = err;
  }
  expect(badArgsErr).toMatchObject({ code: "BAD_ARGS" });
  expect(seen).toHaveLength(1);

  // Invalid output fails with BAD_RESULT.
  badReturn = true;
  let badResultErr: unknown = null;
  try {
    await dispatch.tell("calc", "press", { key: "9" });
  } catch (err) {
    badResultErr = err;
  }
  expect(badResultErr).toMatchObject({ code: "BAD_RESULT" });
});

test("a verb hears who calls it, when that is known", async () => {
  const { z } = await import("../../../../vendor/zod/zod.mjs");
  const { verb } = await import("../verb.ts");
  const callers: unknown[] = [];
  const run = verb(z.object({}), z.void(), (_args, caller) => {
    callers.push(caller);
  });
  const { dispatch } = makeFixture({
    apps: {
      calc: { label: "Calc", kind: "app", scripting: () => Promise.resolve({ verbs: { run } }) },
    },
    instances: { calc: {} },
  });
  await dispatch.tell("calc", "run", null, null, "Tidy");
  await dispatch.tell("calc", "run", null);
  expect(callers).toEqual(["Tidy", undefined]);
});

test("tell falls back to the instance when the scripting module lacks the verb", async () => {
  const { dispatch } = makeFixture({
    apps: {
      mail: {
        label: "Mail",
        kind: "app",
        scripting: () => Promise.resolve({ somethingElse() {} }),
      },
    },
    instances: {
      mail: { openCompose: (args: { to?: string } | null | undefined) => `to:${String(args?.to)}` },
    },
  });
  expect(await dispatch.tell("mail", "openCompose", { to: "bob" })).toBe("to:bob");
});

test("tell with unknown verb throws UNKNOWN_VERB", async () => {
  const { dispatch } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: {
      mail: {
        /* no openCompose */
      },
    },
  });
  try {
    await dispatch.tell("mail", "openCompose", null);
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("UNKNOWN_VERB");
  }
});

test("tell on unknown app throws UNKNOWN_APP", async () => {
  const { dispatch } = makeFixture({});
  try {
    await dispatch.tell("ghost", "doSomething", null);
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("UNKNOWN_APP");
  }
});

// ── tell timeout (issue #64) ────────────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("tell with a timeout throws TIMEOUT when the verb hangs", async () => {
  const inst = { doStuff: () => sleep(5000).then(() => "too late") };
  const { dispatch } = makeFixture({
    apps: { slow: { label: "Slow", kind: "app" } },
    instances: { slow: inst },
  });
  try {
    await dispatch.tell("slow", "doStuff", null, { timeout: 20 });
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e).toBeInstanceOf(DispatchError);
    expect(e.code).toBe("TIMEOUT");
    expect(e.message).toBe("slow.doStuff exceeded 20ms");
  }
});

test("tell with a timeout resolves normally when the verb beats the timer", async () => {
  const inst = { doStuff: (args: { x: number }) => fixturePromise(() => `done:${String(args.x)}`) };
  const { dispatch } = makeFixture({
    apps: { fast: { label: "Fast", kind: "app" } },
    instances: { fast: inst },
  });
  const result = await dispatch.tell("fast", "doStuff", { x: 1 }, { timeout: 1000 });
  expect(result).toBe("done:1");
});

test("tell timeout applies to Standard Suite verbs too", async () => {
  const inst = { show: () => sleep(5000) };
  const { dispatch } = makeFixture({
    apps: { slow: { label: "Slow", kind: "app" } },
    instances: { slow: inst },
  });
  {
    expect(dispatch.tell("slow", "show", null, { timeout: 20 })).rejects.toMatchObject({
      code: "TIMEOUT",
    });
    await Promise.resolve();
  }
});

test("tell timeout does not surface a late rejection from the abandoned call", async () => {
  let rejectLate: ((reason: unknown) => void) | undefined;
  const readRejectLate = () => rejectLate;
  const inst = {
    doStuff: () =>
      new Promise<unknown>((_, reject) => {
        rejectLate = reject;
      }),
  };
  const { dispatch } = makeFixture({
    apps: { slow: { label: "Slow", kind: "app" } },
    instances: { slow: inst },
  });
  {
    expect(dispatch.tell("slow", "doStuff", null, { timeout: 10 })).rejects.toMatchObject({
      code: "TIMEOUT",
    });
    await Promise.resolve();
  }
  // Settle the abandoned call after the timeout already won the race —
  // must not produce an unhandled rejection (bun fails the test if so).
  const reject = readRejectLate();
  if (!reject) throw new Error("Late rejection fixture was not admitted");
  reject(new Error("late failure"));
  await sleep(5);
});

test("tell rejects a non-positive or non-numeric timeout with BAD_ARGS", async () => {
  const { dispatch } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: { mail: { ping: () => fixturePromise(() => "pong") } },
  });
  for (const bad of [0, -5, "soon", NaN, Infinity]) {
    {
      expect(dispatch.tell("mail", "ping", null, { timeout: bad })).rejects.toMatchObject({
        code: "BAD_ARGS",
      });
      await Promise.resolve();
    }
  }
});

test("tell without opts (or without timeout) does not start a timer race", async () => {
  const inst = { doStuff: () => fixturePromise(() => "ok") };
  const { dispatch } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: { mail: inst },
  });
  expect(await dispatch.tell("mail", "doStuff", null)).toBe("ok");
  expect(await dispatch.tell("mail", "doStuff", null, {})).toBe("ok");
});

// ── AppWindow proxy operations ──────────────────────────────────────────────

test("windows snapshots stamp a scriptId on uncached windows", () => {
  const win = stubWin({ app: "filer", label: "Documents" });
  const { dispatch } = makeFixture({
    apps: { filer: { label: "Yore Computer", kind: "app" } },
    windows: { filer: [win] },
  });
  const snaps = dispatch.windows("filer");
  expect(snaps[0].id).toBeTruthy();
  expect(String(snaps[0].id).startsWith("w_")).toBe(true);
  // The minted id sticks for subsequent snapshots
  const snaps2 = dispatch.windows("filer");
  expect(snaps2[0].id).toBe(snaps[0].id);
});

test("windows snapshots prefer existing instanceKey over a fresh scriptId", () => {
  const win = stubWin({ id: "42" });
  const { dispatch } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    windows: { text: [win] },
  });
  expect(dispatch.windows("text")[0].id).toBe("42");
});

test("windowSnapshot names an app's window, and no other", () => {
  const win = stubWin({ id: "42", label: "Hello.txt", app: "text" });
  const loose = stubWin({ id: "7", label: "A dialog" });
  const { dispatch } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    windows: { text: [win] },
  });
  expect(dispatch.windowSnapshot(win as never)).toMatchObject({ id: "42", app: "text" });
  expect(dispatch.windowSnapshot(loose as never)).toBeNull();
  win._flags.collapsed = true;
  expect(dispatch.getWindow({ app: "text", id: "42" }).collapsed).toBe(true);
});

test("getWindow returns a fresh snapshot via the ref", () => {
  const win = stubWin({ id: "42", app: "text", label: "Hello" });
  const { dispatch } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    windows: { text: [win] },
  });
  const before = dispatch.getWindow({ app: "text", id: "42" });
  expect(before.minimized).toBe(false);
  win._flags.minimized = true;
  const after = dispatch.getWindow({ app: "text", id: "42" });
  expect(after.minimized).toBe(true);
});

test("getWindow throws UNKNOWN_WINDOW when the ref no longer resolves", () => {
  const { dispatch } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    windows: { text: [] },
  });
  try {
    dispatch.getWindow({ app: "text", id: "ghost" });
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("UNKNOWN_WINDOW");
  }
});

test("getWindow throws UNKNOWN_WINDOW when ref is malformed", () => {
  const { dispatch } = makeFixture({});
  try {
    dispatch.getWindow({ id: "no-app" });
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("UNKNOWN_WINDOW");
  }
});

test("tell uses the serialize hook on return values", async () => {
  const inst = { gimmeStuff: () => fixturePromise(() => ({ x: 1, fn: () => {} })) };
  // makeFixture's default-serialize dispatcher isn't exercised here; we
  // build a fresh dispatcher with a non-identity `serialize` to prove
  // the hook actually filters return values.
  const filtering = createAppDispatcher({
    registry: {
      APPS: { foo: { label: "Foo", kind: "app" } },
      listRunningProcesses: () => [],
      isAppActive: () => false,
      appWindows: () => [],
      loadAppModule: () => fixturePromise(() => inst),
      openApp: async () => {},
      quitApp: async () => {},
      killApp: () => {},
    },
    wm: { activateWindow: () => {} },
    serialize: (v) => {
      // Drop function-valued props.
      if (v && typeof v === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, val] of Object.entries(v)) {
          if (typeof val !== "function") out[k] = val;
        }
        return out;
      }
      return v;
    },
  });
  const result = await filtering.tell("foo", "gimmeStuff", null);
  expect(result).toEqual({ x: 1 });
});

// ── Permission gate (issue #66) ───────────────────────────────────────

function makeGatedFixture(check: (id: string, verb: string) => void | Promise<void>) {
  const checked: [string, string, unknown][] = [];
  const fixture = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: {
      mail: {
        show: async () => {},
        hide: async () => {},
        openCompose: () => fixturePromise(() => "composed"),
      },
    },
  });
  // Rebuild the dispatcher with the gate wired in.
  return {
    ...fixture,
    checked,
    dispatch: createAppDispatcher({
      registry: {
        APPS: { mail: { label: "Mail", kind: "app" } },
        listRunningProcesses: () => [],
        isAppActive: () => true,
        appWindows: () => [],
        loadAppModule: () =>
          fixturePromise(() => ({
            show: async () => {},
            hide: async () => {},
            openCompose: () => fixturePromise(() => "composed"),
          })),
        openApp: async () => {},
        quitApp: async () => {},
        killApp: () => {},
      },
      wm: { activateWindow: () => {} },
      checkPermission: async (id, verb, label) => {
        checked.push([id, verb, label]);
        await check(id, verb);
      },
    }),
  };
}

test("checkPermission gates control verbs and passes the app label", async () => {
  const { dispatch, checked } = makeGatedFixture(async () => {});
  await dispatch.launch("mail");
  await dispatch.quit("mail");
  await dispatch.kill("mail");
  await dispatch.show("mail");
  await dispatch.hide("mail");
  await dispatch.tell("mail", "openCompose", {});
  const verbs = checked.map(([, v]) => v);
  expect(verbs).toEqual(["launch", "quit", "kill", "show", "hide", "openCompose"]);
  for (const [id, , label] of checked) {
    expect(id).toBe("mail");
    expect(label).toBe("Mail");
  }
});

test("checkPermission denial blocks the verb before the module loads", async () => {
  const err = new YoreError("Permission denied", "PERMISSION_DENIED");
  const { dispatch } = makeGatedFixture(() => {
    return fixturePromise(() => {
      throw err;
    });
  });
  {
    expect(dispatch.tell("mail", "openCompose", {})).rejects.toBe(err);
    await Promise.resolve();
  }
  {
    expect(dispatch.launch("mail")).rejects.toBe(err);
    await Promise.resolve();
  }
});

test("read-only verbs bypass the permission gate", async () => {
  const { dispatch, checked } = makeGatedFixture(() => {
    return fixturePromise(() => {
      throw new Error("should not be asked");
    });
  });
  dispatch.listApps();
  dispatch.exists("mail");
  dispatch.isRunning("mail");
  dispatch.isVisible("mail");
  dispatch.windows("mail");
  await dispatch.tell("mail", "isRunning", null);
  await dispatch.tell("mail", "windows", null);
  expect(checked).toEqual([]);
});

// ── window.set (issue #63) ─────────────────────────────────────────────

function makeSetFixture({ clamp }: { clamp?: DispatchWm<StubWindow>["clampToViewport"] } = {}) {
  const setTitles: string[] = [];
  const win = stubWin({
    id: "42",
    app: "text",
    label: "Hello",
    bounds: { left: 10, top: 20, width: 300, height: 200 },
  });
  win.title = (t) => {
    setTitles.push(t);
  };
  const registry = {
    APPS: { text: { label: "Text", kind: "app" } },
    listRunningProcesses: () => [],
    isAppActive: () => true,
    appWindows: (id: string) => (id === "text" ? [win] : []),
    loadAppModule: () => fixturePromise(() => ({})),
    openApp: async () => {},
    quitApp: async () => {},
    killApp: () => {},
  };
  const wm = { activateWindow: () => {}, ...(clamp ? { clampToViewport: clamp } : {}) };
  return {
    dispatch: createAppDispatcher({ registry, wm, projectWindowSystem: (win) => win }),
    win,
    setTitles,
  };
}

test("setWindowProp title routes through win.title", async () => {
  const { dispatch, setTitles } = makeSetFixture();
  const snap = await dispatch.setWindowProp({ app: "text", id: "42" }, "title", "renamed.txt");
  expect(setTitles).toEqual(["renamed.txt"]);
  expect(snap.id).toBe("42");
});

test("setWindowProp bounds writes the frame and clamps position", async () => {
  const clamped: [number, number][] = [];
  const { dispatch, win } = makeSetFixture({
    clamp: (w, x, y) => {
      clamped.push([x, y]);
      return { left: x + 5, top: y + 5 };
    },
  });
  await dispatch.setWindowProp({ app: "text", id: "42" }, "bounds", [50, 50, 900, 700]);
  expect(clamped).toEqual([[50, 50]]);
  expect(win._frame).toEqual({ left: 55, top: 55, width: 900, height: 700 });
});

test("setWindowProp bounds works without a clamp helper (test/headless)", async () => {
  const { dispatch, win } = makeSetFixture();
  await dispatch.setWindowProp({ app: "text", id: "42" }, "bounds", [0, 0, 800, 600]);
  expect(win._frame.left).toBe(0);
  expect(win._frame.top).toBe(0);
  expect(win._frame.width).toBe(800);
  expect(win._frame.height).toBe(600);
});

test("setWindowProp rejects group and other snapshot props as read-only", async () => {
  const { dispatch } = makeSetFixture();
  for (const prop of ["group", "app", "id", "label", "minimized", "focused"]) {
    try {
      await dispatch.setWindowProp({ app: "text", id: "42" }, prop, "x");
      throw new Error("should have thrown for " + prop);
    } catch (e) {
      if (!(e instanceof Error) || !("code" in e)) throw e;

      expect(e.code).toBe("WINDOW_PROP_READ_ONLY");
    }
  }
});

test("setWindowProp rejects unknown props", async () => {
  const { dispatch } = makeSetFixture();
  try {
    await dispatch.setWindowProp({ app: "text", id: "42" }, "opacity", 0.5);
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("UNKNOWN_WINDOW_PROP");
  }
});

test("setWindowProp validates value shapes", async () => {
  const { dispatch } = makeSetFixture();
  const cases: [string, unknown][] = [
    ["title", 42],
    ["bounds", [1, 2, 3]],
    ["bounds", "0,0,800,600"],
    ["bounds", [0, 0, -800, 600]],
    ["bounds", [0, 0, 800, 0]],
    ["bounds", [0, 0, NaN, 600]],
  ];
  for (const [prop, value] of cases) {
    try {
      await dispatch.setWindowProp({ app: "text", id: "42" }, prop, value);
      throw new Error("should have thrown for " + JSON.stringify([prop, value]));
    } catch (e) {
      if (!(e instanceof Error) || !("code" in e)) throw e;

      expect(e.code).toBe("BAD_ARGS");
    }
  }
});

test("setWindowProp validates before resolving, throws UNKNOWN_WINDOW after", async () => {
  const { dispatch } = makeSetFixture();
  // Bad prop on a dead ref → prop error wins (validation is first).
  try {
    await dispatch.setWindowProp({ app: "text", id: "ghost" }, "group", "x");
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("WINDOW_PROP_READ_ONLY");
  }
  try {
    await dispatch.setWindowProp({ app: "text", id: "ghost" }, "title", "x");
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("UNKNOWN_WINDOW");
  }
});

// ── Window targeting + raise-after-verb (issue #440) ───────────────────

test("a successful intent verb raises the app's frontmost window", async () => {
  const w = stubWin({ id: "w1" });
  const { dispatch, activations } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: { mail: { openCompose: () => fixturePromise(() => "draft-1") } },
    windows: { mail: [w] },
  });
  await dispatch.tell("mail", "openCompose", { to: "alice" });
  expect(activations).toEqual([w]);
});

test("the raise restores a MINIMIZED frontmost window instead of activating in place", async () => {
  const w = stubWin({ id: "w1", minimized: true });
  const restored: StubWindow[] = [];
  const { dispatch, activations } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    instances: { text: { appendLine: () => fixturePromise(() => null) } },
    windows: { text: [w] },
    wm: { restoreWindow: (win) => restored.push(win) },
  });
  await dispatch.tell("text", "appendLine", { text: "hi" });
  expect(restored).toEqual([w]); // restore un-minimizes AND brings to front
  expect(activations).toEqual([]);
});

test("a FAILED intent verb does not raise anything", async () => {
  const w = stubWin({ id: "w1" });
  const { dispatch, activations } = makeFixture({
    apps: { mail: { label: "Mail", kind: "app" } },
    instances: {
      mail: {
        openCompose: () => {
          return fixturePromise(() => {
            throw new Error("boom");
          });
        },
      },
    },
    windows: { mail: [w] },
  });
  {
    expect(dispatch.tell("mail", "openCompose", {})).rejects.toThrow("boom");
    await Promise.resolve();
  }
  expect(activations).toEqual([]);
});

test("verbs declared raises:false skip the raise (read-only queries, showDesktop)", async () => {
  const w = stubWin({ id: "w1" });
  const { dispatch, activations } = makeFixture({
    apps: {
      calc: {
        label: "Calc",
        kind: "app",
        verbs: { display: { description: "", raises: false } },
      },
    },
    instances: { calc: { display: () => fixturePromise(() => "42") } },
    windows: { calc: [w] },
    dictionary: {
      getVerbDecl: (apps, id, verb) => {
        const raw = propertyAt(apps, id)?.verbs?.[verb];
        if (raw === null || typeof raw !== "object") return null;
        return { ...raw, raises: !("raises" in raw) || raw.raises !== false };
      },
      validateArgs: (_decl, args) => args ?? {},
    },
  });
  expect(await dispatch.tell("calc", "display", null)).toBe("42");
  expect(activations).toEqual([]);
});

test("the raise prefers the injected wm.frontmostWindow (focus order)", async () => {
  const w1 = stubWin({ id: "a" });
  const w2 = stubWin({ id: "b" });
  const { dispatch, activations } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    instances: { text: { appendLine: () => fixturePromise(() => null) } },
    windows: { text: [w1, w2] },
    wm: { frontmostWindow: (app) => (app === "text" ? w2 : null) },
  });
  await dispatch.tell("text", "appendLine", { text: "x" });
  expect(activations).toEqual([w2]);
});

test("without wm.frontmostWindow the raise falls back to .active, then last window", async () => {
  const w1 = stubWin({ id: "a" });
  const w2 = stubWin({ id: "b", active: true });
  const { dispatch, activations } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    instances: { text: { appendLine: () => fixturePromise(() => null) } },
    windows: { text: [w1, w2] },
  });
  await dispatch.tell("text", "appendLine", { text: "x" });
  expect(activations).toEqual([w2]);
});

test("opts.window targets the named window BY ID and raises it before the verb runs", async () => {
  const order: unknown[] = [];
  const w1 = stubWin({ id: "a", label: "Draft 1" });
  const w2 = stubWin({ id: "b", label: "Draft 3" });
  const { dispatch } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    instances: {
      text: {
        appendLine: () => {
          return fixturePromise(() => {
            order.push("verb");
          });
        },
      },
    },
    windows: { text: [w1, w2] },
    wm: {
      activateWindow: (w) => order.push(["raise", w.instanceKey()]),
    },
  });
  await dispatch.tell("text", "appendLine", { text: "x" }, { window: "b" });
  // Raised BEFORE the verb (that's what routes the app's frontmost targeting
  // at the named window), and only once — no duplicate raise after success.
  expect(order).toEqual([["raise", "b"], "verb"]);
});

test("opts.window also matches by window title", async () => {
  const raised: StubWindow[] = [];
  const w1 = stubWin({ id: "a", label: "Draft 1" });
  const w2 = stubWin({ id: "b", label: "Draft 3", minimized: true });
  const { dispatch } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    instances: { text: { appendLine: () => fixturePromise(() => null) } },
    windows: { text: [w1, w2] },
    wm: { restoreWindow: (w) => raised.push(w) },
  });
  await dispatch.tell("text", "appendLine", { text: "x" }, { window: "Draft 3" });
  expect(raised).toEqual([w2]); // minimized target → restored (not activated in place)
});

test("opts.window with no match throws UNKNOWN_WINDOW listing what IS open", async () => {
  const w1 = stubWin({ id: "a", label: "Draft 1" });
  const { dispatch } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    instances: { text: { appendLine: () => fixturePromise(() => null) } },
    windows: { text: [w1] },
  });
  try {
    await dispatch.tell("text", "appendLine", { text: "x" }, { window: "Nope.txt" });
    throw new Error("should have thrown");
  } catch (e) {
    if (!(e instanceof Error) || !("code" in e)) throw e;

    expect(e.code).toBe("UNKNOWN_WINDOW");
    expect(e.message).toContain("Draft 1");
  }
});

test("opts.window on a Standard Suite verb throws BAD_ARGS", async () => {
  const { dispatch } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    instances: { text: { show: async () => {} } },
  });
  {
    expect(dispatch.tell("text", "launch", null, { window: "a" })).rejects.toMatchObject({
      code: "BAD_ARGS",
    });
    await Promise.resolve();
  }
});

test("a non-string opts.window throws BAD_ARGS", async () => {
  const { dispatch } = makeFixture({
    apps: { text: { label: "Text", kind: "app" } },
    instances: { text: { appendLine: () => fixturePromise(() => null) } },
  });
  for (const bad of [42, {}, []]) {
    {
      expect(
        dispatch.tell("text", "appendLine", { text: "x" }, { window: bad }),
      ).rejects.toMatchObject({ code: "BAD_ARGS" });
      await Promise.resolve();
    }
  }
});

test("raise is a no-op when the app has no windows (headless verbs keep working)", async () => {
  const { dispatch, activations } = makeFixture({
    apps: { tasks: { label: "Tasks", kind: "app" } },
    instances: { tasks: { add: () => fixturePromise(() => "task-1") } },
  });
  expect(await dispatch.tell("tasks", "add", { title: "x" })).toBe("task-1");
  expect(activations).toEqual([]);
});

test("tellBin returns raw Uint8Array bytes without JSON serialization and maps binary args", async () => {
  const sample = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0a, 0xfe]);
  const seen: unknown[] = [];
  const { getVerbDecl, validateArgs } = await import("../dictionary.ts");
  const { dispatch } = makeFixture({
    apps: {
      paint: {
        label: "Paint",
        kind: "app",
        verbs: {
          exportPng: {
            description: "Export canvas as PNG bytes.",
            args: { scale: { type: "num", optional: true } },
            returns: "bytes",
            raises: false,
          },
          transform: {
            description: "Invert PNG bytes.",
            args: { png: "bytes", mode: "string" },
            returns: "bytes",
            raises: false,
          },
          importPng: {
            description: "Import PNG bytes.",
            args: { png: "bytes", name: "string" },
            returns: "record",
            raises: false,
          },
          badReturn: {
            description: "Returns a non-binary string.",
            returns: "bytes",
            raises: false,
          },
        },
      },
    },
    instances: {
      paint: {
        exportPng: (args: { scale?: number }) => {
          seen.push(args);
          return sample;
        },
        transform: (args: { png: Uint8Array; mode: string }) => {
          seen.push(args);
          return args.png.map((b) => b ^ 0xff);
        },
        importPng: (args: { png: Uint8Array; name: string }) => {
          seen.push(args);
          return { name: args.name, size: args.png.byteLength, first: args.png[0] };
        },
        badReturn: () => "not-bytes",
      },
    },
    dictionary: { getVerbDecl, validateArgs },
  });

  const exported = await dispatch.tellBin("paint", "exportPng", { scale: 2 });
  expect(exported).toBeInstanceOf(Uint8Array);
  expect(Array.from(exported)).toEqual(Array.from(sample));

  const transformed = await dispatch.tellBin("paint", "transform", { mode: "invert" }, sample);
  expect(transformed).toBeInstanceOf(Uint8Array);
  expect(Array.from(transformed)).toEqual(Array.from(sample, (b) => b ^ 0xff));

  const imported = await dispatch.tellBytes("paint", "importPng", sample, { name: "dot.png" });
  expect(imported).toEqual({ name: "dot.png", size: sample.byteLength, first: 0x89 });

  const expectCode = async (p: Promise<unknown>, code: string) => {
    try {
      await p;
      throw new Error(`expected rejection with ${code}`);
    } catch (err) {
      expect(err).toMatchObject({ code });
    }
  };
  await expectCode(dispatch.tellBin("paint", "badReturn"), "BAD_RESULT");
  await expectCode(dispatch.tellBin("paint", "launch"), "BAD_ARGS");
  await expectCode(dispatch.tellBytes("paint", "launch", sample), "BAD_ARGS");
});
