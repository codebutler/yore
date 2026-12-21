import { afterEach, expect, mock, test } from "bun:test";
import { bindAppRuntime, type AppManifest } from "../apps.ts";
import type { AppRuntime } from "../apps/internal/app-runtime.ts";
import { makeProgram } from "../program/internal/program.ts";
import { PermissionError } from "./internal/permissions.ts";

const gateCalls: Array<{
  signal: AbortSignal | undefined;
  id: string;
  verb: string;
  label: unknown;
}> = [];
let allowGate = true;

await mock.module("./internal/app-control.ts", () => ({
  appControlGate: (signal: AbortSignal | undefined) => ({
    check: (id: string, verb: string, label: unknown) => {
      gateCalls.push({ signal, id, verb, label });
      if (!allowGate) {
        return Promise.reject(
          new PermissionError(`scripts are not allowed to control ${id} ("${verb}" denied)`),
        );
      }
      return Promise.resolve();
    },
    allowed: () => Promise.resolve(allowGate),
  }),
}));

const { tell, tellBin, tellBytes } = await import("./apps.ts");
const { tellApp } = await import("../scripting.ts");
const { Mail } = await import("./clients.ts");
const { createTestVM } = await import("../../wren/test-vm.ts");
const { bindHost } = await import("../../wren/bindings/dispatch.ts");
const { bindings: appBindings } =
  await import("../../wren/generated/system/scripting/apps/host.ts");
const { synthesizeAppClasses } = await import("./dictionary.ts");

let releaseRuntime: (() => void) | null = null;

// The dispatcher keeps an app's scripting module once loaded, so what
// Mail's stub composes is kept here, across runtimes.
const composed: unknown[] = [];

function mountStubRuntime() {
  const received: unknown[] = [];
  composed.length = 0;
  const APPS: Record<string, AppManifest> = {
    ping: {
      label: "Ping",
      kind: "app",
      category: "accessories",
      module: () => Promise.resolve({}),
      verbs: {
        echo: {
          description: "Echo a value back.",
          args: { value: { type: "string" } },
          raises: false,
        },
      },
    } as unknown as AppManifest,
    // Mail as a made app declares it.
    mail: {
      label: "Mail",
      kind: "app",
      category: "internet",
      module: () => Promise.resolve({}),
      // A made app's scripting module: one function per verb (madeAppVerbs).
      scripting: () =>
        Promise.resolve({
          compose: (args: unknown) => {
            composed.push(args);
            return Promise.resolve(null);
          },
        }),
      verbs: {
        compose: {
          description: "Open a compose window.",
          args: {
            to: { type: "string", optional: true },
            subject: { type: "string", optional: true },
            draftId: { type: "string", optional: true },
          },
          raises: false,
        },
      },
    } as unknown as AppManifest,
  };
  const runtime = {
    APPS,
    openApp: () => Promise.resolve(),
    quitApp: () => Promise.resolve(),
    killApp: () => {},
    loadAppModule: (_id: string) => {
      return Promise.resolve({
        echo: (args: { value: string }) => {
          received.push(args);
          return { echoed: args.value };
        },
      });
    },
    appWindows: () => [],
    listRunningProcesses: () => [],
    isAppActive: () => false,
  } as unknown as AppRuntime;
  releaseRuntime = bindAppRuntime(runtime);
  return { received, composed };
}

afterEach(() => {
  releaseRuntime?.();
  releaseRuntime = null;
  gateCalls.length = 0;
  allowGate = true;
});

test("tellApp re-exports tell from sdk/system/scripting/apps.ts", () => {
  expect(tellApp).toBe(tell);
});

test("desktop TypeScript callers (no program) bypass the script permission gate", async () => {
  const { received } = mountStubRuntime();
  const result = await tellApp("ping", "echo", { value: "hello" });
  expect(result).toEqual({ echoed: "hello" });
  expect(received).toEqual([{ value: "hello" }]);
  expect(gateCalls).toEqual([]);
});

test("a trusted app-factory Program bypasses the script permission gate", async () => {
  mountStubRuntime();
  const program = makeProgram({ title: "Cards", path: "", app: "cards", trusted: true, end() {} });
  const result = await tell("ping", "echo", { value: "from-app" }, { program });
  expect(result).toEqual({ echoed: "from-app" });
  expect(gateCalls).toEqual([]);
});

test("an untrusted script Program is gated via appControlGate", async () => {
  mountStubRuntime();
  const controller = new AbortController();
  const program = makeProgram({ title: "UserScript", path: "/Home/s.wren", end() {} });
  const result = await tell(
    "ping",
    "echo",
    { value: "from-wren" },
    {
      program,
      signal: controller.signal,
    },
  );
  expect(result).toEqual({ echoed: "from-wren" });
  expect(gateCalls).toEqual([
    { signal: controller.signal, id: "ping", verb: "echo", label: "Ping" },
  ]);
});

test("an untrusted script Program denied by appControlGate fails with PermissionError", async () => {
  mountStubRuntime();
  allowGate = false;
  const controller = new AbortController();
  const program = makeProgram({ title: "UserScript", path: "/Home/s.wren", end() {} });
  let caught: unknown = null;
  try {
    await tell("ping", "echo", { value: "blocked" }, { program, signal: controller.signal });
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(PermissionError);
});

test("generated typed clients dispatch through tell() with schema validation", async () => {
  const { composed } = mountStubRuntime();
  await Mail.compose({ to: "alice", subject: "Hello" });
  expect(composed).toEqual([{ to: "alice", subject: "Hello" }]);
  expect(gateCalls).toEqual([]);
});

test("tellBin and tellBytes round-trip arbitrary binary payloads through Wren Apps and synthesized classes", async () => {
  const rawBytes = new Uint8Array([0x00, 0x89, 0x50, 0x4e, 0x47, 0x0a, 0xfe, 0xff]);
  const APPS: Record<string, AppManifest> = {
    canvas: {
      label: "Canvas",
      kind: "app",
      category: "graphics",
      module: () => Promise.resolve({}),
      verbs: {
        snapshot: {
          description: "Snapshot canvas as raw bytes.",
          args: { scale: { type: "num", optional: true } },
          returns: "bytes",
          raises: false,
        },
        invert: {
          description: "Invert raw bytes.",
          args: { data: "bytes", tag: { type: "string", optional: true } },
          returns: "bytes",
          raises: false,
        },
        measure: {
          description: "Measure a binary payload.",
          args: { data: "bytes", label: "string" },
          returns: "record",
          raises: false,
        },
      },
    } as unknown as AppManifest,
  };
  const runtime = {
    APPS,
    openApp: () => Promise.resolve(),
    quitApp: () => Promise.resolve(),
    killApp: () => {},
    loadAppModule: () =>
      Promise.resolve({
        snapshot: () => rawBytes,
        invert: (args: { data: Uint8Array }) => args.data.map((b) => b ^ 0xff),
        measure: (args: { data: Uint8Array; label: string }) => ({
          label: args.label,
          count: args.data.byteLength,
          sum: Array.from(args.data).reduce((a, b) => a + b, 0),
        }),
      }),
    appWindows: () => [],
    listRunningProcesses: () => [],
    isAppActive: () => false,
  } as unknown as AppRuntime;
  releaseRuntime = bindAppRuntime(runtime);

  // Direct TS API
  expect(Array.from(await tellBin("canvas", "snapshot"))).toEqual(Array.from(rawBytes));
  expect(await tellBytes("canvas", "measure", rawBytes, { label: "ts" })).toEqual({
    label: "ts",
    count: rawBytes.byteLength,
    sum: Array.from(rawBytes).reduce((a, b) => a + b, 0),
  });

  // End-to-end Wren VM through Host.callBin + synthesized Canvas class
  const host = bindHost(appBindings);
  const canvasModule = `import "system/scripting/apps" for Apps\n\n` + synthesizeAppClasses(APPS);
  const vm = await createTestVM({
    stdlib: true,
    methods: host.methods,
    binMethods: host.binMethods,
    modules: { apps: canvasModule },
  });
  try {
    const rc = await vm.interpret(`
import "system/scripting/apps" for Apps
import "apps" for Canvas

var snap = Canvas.snapshot()
System.print(snap.bytes.toList)
var inv = Canvas.invert({"data": snap, "tag": "x"})
System.print(inv.bytes.toList)
var info = Canvas.measure({"data": inv, "label": "wren"})
System.print("%(info["label"]):%(info["count"])")
var direct = Apps.tellBin("canvas", "snapshot", {"scale": 2})
System.print(direct.bytes.count)
`);
    expect(rc).toBe(0);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe(
      `[0, 137, 80, 78, 71, 10, 254, 255]\n` +
        `[255, 118, 175, 177, 184, 245, 1, 0]\n` +
        `wren:8\n` +
        `8\n`,
    );
  } finally {
    await vm.dispose();
  }
});
