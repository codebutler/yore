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

const { tell } = await import("./apps.ts");
const { tellApp } = await import("../scripting.ts");
const { Mail } = await import("./clients.ts");

let releaseRuntime: (() => void) | null = null;

function mountStubRuntime() {
  const received: unknown[] = [];
  const composed: unknown[] = [];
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
    mail: {
      label: "Mail",
      kind: "app",
      category: "internet",
      module: () => Promise.resolve({}),
      scripting: () => import("../../../apps/mail/scripting.ts"),
      verbs: {
        compose: {
          description: "Open a compose window.",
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
    loadAppModule: (id: string) => {
      if (id === "mail") {
        return Promise.resolve({
          openCompose: (args: unknown) => {
            composed.push(args);
            return Promise.resolve();
          },
        });
      }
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
  await Mail.compose({ to: "alice", subject: "Hello", kind: "atlas-directions" });
  expect(composed).toEqual([{ to: "alice", subject: "Hello", kind: "atlas-directions" }]);
  expect(gateCalls).toEqual([]);
});
