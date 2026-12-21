// A Wren VM's drawing attach crosses its host's worker boundary as the
// shared request, without CanvasKit (post-surface-wire.ts adds it only for
// CanvasKit workers). And a VM whose thread dies under the program — a host
// that refuses its canvas, as the packaged/iOS executables did (#2894) —
// says so through `onDeath`, so an idle program is not left looking alive.

import { afterEach, expect, spyOn, test } from "bun:test";
import { createVM } from "./index.ts";
import { wrenWorkers } from "./worker-factory.ts";
import type { Request } from "./worker-protocol.ts";
import { themePalette } from "../platform/theme-palette.ts";

const size = { width: 20, height: 10, density: 1 };
const appearance = { colorScheme: "light", palette: themePalette("light") } as const;
const events = { picture() {}, committed() {}, idle() {} };
const target = { type: "drawing-command-stream", displayPaced: true } as const;

const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

/** Wraps the real Bun worker: `onAttach` sees each attach as the shared
 *  client sent it, and may refuse it (throw) as a native host does. */
function interceptAttaches(onAttach: (fields: Record<string, unknown>) => void) {
  const create = wrenWorkers.create.bind(wrenWorkers);
  const spy = spyOn(wrenWorkers, "create").mockImplementation(() => {
    const owned = create();
    const worker = owned.worker;
    return {
      signal: owned.signal,
      dispose: () => owned.dispose(),
      worker: {
        postMessage(message: Request, transfer?: readonly ArrayBuffer[]) {
          if (message.type === "surface" && message.op === "attach")
            onAttach({ ...message } as Record<string, unknown>);
          worker.postMessage(message, transfer);
        },
        onMessage: (listener) => worker.onMessage(listener),
        onError: (listener) => worker.onError(listener),
        onExit: (listener) => worker.onExit(listener),
        terminate: () => worker.terminate(),
      },
    };
  });
  restores.push(() => {
    spy.mockRestore();
  });
}

test("a Wren VM's attaches reach its host without CanvasKit, however late", async () => {
  const module = await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  const compile = spyOn(WebAssembly, "compileStreaming").mockImplementation(() =>
    Promise.resolve(module),
  );
  restores.push(() => {
    compile.mockRestore();
  });
  const kits: boolean[] = [];
  interceptAttaches((fields) => {
    kits.push("kitModule" in fields);
    if ("kitModule" in fields) throw new Error("Native Wren workers take no CanvasKit");
  });
  const deaths: string[] = [];
  const vm = await createVM({
    thread: "worker",
    onDeath: (error) => deaths.push(error.message),
  });
  try {
    const drawing = vm.drawing;
    if (!drawing) throw new Error("a worker VM draws");
    drawing.attach(target, size, appearance, events);
    await new Promise((resolve) => setTimeout(resolve, 20));
    drawing.attach(target, size, appearance, events);
    expect(kits).toEqual([false, false]);
    expect(deaths).toEqual([]);
    expect(await vm.interpret('System.print("alive")')).toBe(0);
  } finally {
    await vm.dispose();
  }
  expect(deaths).toEqual([]);
}, 20_000);

test("a Wren VM whose host refuses its canvas reports its death; a disposed one does not", async () => {
  interceptAttaches(() => {
    throw new Error("this host refuses the surface");
  });
  const deaths: string[] = [];
  const vm = await createVM({
    thread: "worker",
    onDeath: (error) => deaths.push(error.message),
  });
  const drawing = vm.drawing;
  if (!drawing) throw new Error("a worker VM draws");
  drawing.attach(target, size, appearance, events);
  expect(deaths).toEqual(["this host refuses the surface"]);
  await vm.dispose();
  expect(deaths).toEqual(["this host refuses the surface"]);

  const calm: string[] = [];
  const other = await createVM({ thread: "worker", onDeath: (error) => calm.push(error.message) });
  await other.dispose();
  expect(calm).toEqual([]);
}, 20_000);
