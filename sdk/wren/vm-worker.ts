// One module instance per worker/VM: a suspended dialog cannot stall another
// VM, and even a tight wasm loop is killable by terminating this worker.
import { createMainVM } from "./main.ts";
import type * as Drawing from "../platform/drawing/canvaskit-surface.ts";
import { GENERATED_LOCAL_MODULES } from "./generated/local.ts";
import { localLoader, type LocalLoader } from "./local-loader.ts";
import { errorMessage, type WrenEngine } from "./types.ts";
import { wallMs } from "./watchdog-debug.ts";
import { transferableBytes, type Request, type Response } from "./worker-protocol.ts";

const scope = self as unknown as {
  postMessage(message: Response, transfer?: Transferable[]): void;
  onmessage: (event: MessageEvent<Request>) => void;
};
let vm: WrenEngine | null = null;

let nextCall = 0;
let traceRuns = false;
const pending = new Map<
  number,
  {
    resolve: (value: string | Uint8Array) => void;
    reject: (error: Error) => void;
  }
>();

function call(name: string, arg: string | Uint8Array): Promise<string | Uint8Array> {
  const id = nextCall++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    if (typeof arg === "string") scope.postMessage({ type: "call", id, name, arg });
    else {
      const bytes = transferableBytes(arg);
      scope.postMessage({ type: "callBin", id, name, arg: bytes }, [bytes.buffer]);
    }
  });
}

// Drawing surfaces (sdk/platform/drawing/canvaskit-surface.ts), loaded with
// the first one. Work waits for a surface still being attached, so a Paint
// that follows an attach always finds its surface.
let drawing: Promise<typeof Drawing> | null = null;
let surfacesReady: Promise<unknown> = Promise.resolve();

// The VM-thread bindings (set by init when the VM answers local calls).
let local: LocalLoader | null = null;

function surfaceMessage(data: Extract<Request, { type: "surface" }>): void {
  drawing ??= import("../platform/drawing/canvaskit-surface.ts");
  // A Paint follows an attach: have the Painter's bindings ready for it
  // rather than loading them on its first call.
  if (data.op === "attach") void local?.load("gui/drawing").catch(() => {});
  const d = drawing;
  const step = surfacesReady.then(async () => {
    const m = await d;
    if (data.op === "attach")
      await m.attachSurface(data.surface, data.canvas, data.size, data.appearance, {
        root: data.root,
        ...(data.trace
          ? { trace: (text: string) => scope.postMessage({ type: "drawTrace", text }) }
          : {}),
      });
    else if (data.op === "resize") m.resizeSurface(data.surface, data.size);
    else if (data.op === "appearance") m.setSurfaceAppearance(data.surface, data.appearance);
    else if (data.op === "picture") {
      if (m.drawPicture(data.surface, data.frame, data.picture))
        scope.postMessage({ type: "pictureDrawn", surface: data.surface });
    } else m.detachSurface(data.surface);
  });
  surfacesReady = step.catch((error: unknown) =>
    scope.postMessage({ type: "write", text: `[drawing] ${errorMessage(error)}\n` }),
  );
}

/** End the frames the request drew: the surfaces that showed a new one. */
async function committedSurfaces(): Promise<{ committed?: number[] }> {
  if (!drawing) return {};
  const ids = (await drawing).flushSurfaces();
  return ids.length ? { committed: ids } : {};
}

scope.onmessage = ({ data }) => {
  if (data.type === "surface") {
    surfaceMessage(data);
    return;
  }
  if (data.type === "reply") {
    const job = pending.get(data.id);
    pending.delete(data.id);
    if ("error" in data) job?.reject(new Error(data.error));
    else job?.resolve(data.result);
    return;
  }
  const started = wallMs();
  void (async () => {
    try {
      let result = 0;
      if (data.type === "replace") {
        if (!vm) throw new Error("wren: worker not initialized");
        const replaced = await vm.replaceMethods(data.target, data.source);
        scope.postMessage({
          type: "result",
          id: data.id,
          result: replaced.code,
          detail: replaced.detail,
        });
        return;
      }
      if (data.type === "init") {
        traceRuns = data.watchdogTrace === true;
        // `@wren-thread vm` modules are answered here, in the program's own
        // thread: no trip to the page. Each loads on its first call
        // (local-loader.ts), so a program that never uses one loads nothing.
        const loader = data.local
          ? localLoader(
              GENERATED_LOCAL_MODULES,
              [],
              data.localTrace
                ? (text) => scope.postMessage({ type: "localTrace", text })
                : undefined,
            )
          : null;
        local = loader;
        vm = await createMainVM(
          {
            ...(loader
              ? {
                  local: (args) => loader.call(args),
                  localBinary: (wire) => loader.binary(wire),
                  releaseLocal: (id) => loader.release(id),
                  loadLocal: (module) => loader.load(module),
                }
              : {}),
            write: (text) => scope.postMessage({ type: "write", text }),
            onError: (kind, module, line, message) =>
              scope.postMessage({ type: "error", kind, module, line, message }),
            call: async (name, arg) => (await call(name, arg)) as string,
            callBin: async (name, arg) => (await call(name, arg)) as Uint8Array,
          },
          data.bootstrap,
          data.debug &&
            data.control &&
            data.mailbox && {
              control: data.control,
              mailbox: data.mailbox,
              offset: data.debug.offset,
              send: (message) => scope.postMessage(message),
              stopOnErrors: data.debug.stopOnErrors === true,
              trace: data.debug.trace === true,
            },
          data.watchdog && data.control ? { control: data.control } : undefined,
          data.modules ?? {},
        );
      } else {
        if (!vm) throw new Error("wren: worker not initialized");
        await surfacesReady;
        result = await vm.interpret(data.source, {
          debug: data.debug,
          debugOffset: data.debugOffset,
          stepInto: data.stepInto,
          watchTag: data.id + 1,
        });
      }
      scope.postMessage({
        type: "result",
        id: data.id,
        result,
        ...(await committedSurfaces()),
        ...(traceRuns ? { ran: [started, wallMs()] as [number, number] } : {}),
      });
    } catch (error) {
      scope.postMessage({
        type: "result",
        id: data.id,
        error: errorMessage(error),
        ...(await committedSurfaces()),
      });
    }
  })();
};
