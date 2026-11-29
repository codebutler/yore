import { required as requirePresent } from "../../sdk/std/testing/required.ts";
// Opt-in diagnostic only. Do not compare timings from an instrumented run with
// uninstrumented runs: wrappers and stack capture add main-thread work.
const queries = new Set([
  "getError",
  "getParameter",
  "checkFramebufferStatus",
  "readPixels",
  "finish",
  "getShaderParameter",
  "getProgramParameter",
  "clientWaitSync",
  "getBufferSubData",
  "getContextAttributes",
  "getProgramInfoLog",
  "getUniformLocation",
  "getAttribLocation",
  "getSyncParameter",
  "getQueryParameter",
  "getExtension",
]);
const uploads = new Set([
  "bufferData",
  "bufferSubData",
  "texImage2D",
  "texSubImage2D",
  "texImage3D",
  "texSubImage3D",
  "compressedTexImage2D",
  "compressedTexSubImage2D",
  "compressedTexImage3D",
  "compressedTexSubImage3D",
]);
let capturing = false;

/** Main-thread GL census across an async operation. Workers are not observed.
 * Supplied view bytes are an upper bound, not transfer bytes: offset/length
 * overloads may use only part of a view, and DOM-source uploads are not sized. */
export async function captureWebGLCalls<T>(
  run: () => Promise<T>,
  prototypes: object[] = [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype],
  now: () => number = () => performance.now(),
) {
  if (capturing) throw new Error("A WebGL census is already active");
  capturing = true;
  const contexts = new Map<
    object,
    {
      width: number | null;
      height: number | null;
      attached: boolean | null;
      viewports: Record<string, number>;
      clearsByLastViewport: Record<string, number>;
      methods: Record<
        string,
        {
          calls: number;
          suppliedViewBytes: number;
          bufferUploadBytes: number;
          queryIssueMs: number;
          firstStack?: string;
        }
      >;
    }
  >();
  const restore: (() => void)[] = [];
  const state = new WeakMap<
    object,
    { viewport: string; scissor: string; scissorEnabled: boolean | null }
  >();
  try {
    for (const prototype of new Set(prototypes)) {
      for (const name of Object.getOwnPropertyNames(prototype)) {
        if (name === "constructor") continue;
        const descriptor = requirePresent(
          Object.getOwnPropertyDescriptor(prototype, name),
          "Object.getOwnPropertyDescriptor(prototype, name)",
        );
        const original: unknown = descriptor.value;
        if (typeof original !== "function" || !descriptor.configurable) continue;
        const wrapped = function (
          this: { canvas?: { width: number; height: number; isConnected?: boolean } },
          ...args: unknown[]
        ) {
          let context = contexts.get(this);
          if (!context) {
            context = {
              width: this.canvas?.width ?? null,
              height: this.canvas?.height ?? null,
              attached: this.canvas?.isConnected ?? null,
              viewports: {},
              clearsByLastViewport: {},
              methods: {},
            };
            contexts.set(this, context);
            state.set(this, { viewport: "unknown", scissor: "unknown", scissorEnabled: null });
          }
          const method = (context.methods[name] ??= {
            calls: 0,
            suppliedViewBytes: 0,
            bufferUploadBytes: 0,
            queryIssueMs: 0,
          });
          method.calls++;
          const current = requirePresent(state.get(this), "state.get(this)");
          if (name === "viewport") {
            const dimensions = `${String(args[2])}x${String(args[3])}`;
            context.viewports[dimensions] = (context.viewports[dimensions] ?? 0) + 1;
            current.viewport = dimensions;
          } else if (name === "scissor") current.scissor = `${String(args[2])}x${String(args[3])}`;
          else if ((name === "enable" || name === "disable") && args[0] === 0x0c11)
            current.scissorEnabled = name === "enable";
          else if (name === "clear") {
            const scissor =
              current.scissorEnabled === null
                ? "unknown"
                : current.scissorEnabled
                  ? current.scissor
                  : "off";
            const footprint = `${current.viewport} scissor=${scissor} mask=${String(args[0])}`;
            // clear ignores the viewport. This labels command order; it does
            // not establish framebuffer attachment size or pixels cleared.
            context.clearsByLastViewport[footprint] =
              (context.clearsByLastViewport[footprint] ?? 0) + 1;
          }
          if (name === "bufferData" || name === "bufferSubData") {
            const data = args[name === "bufferData" ? 1 : 2];
            if (ArrayBuffer.isView(data)) {
              const elementBytes = "BYTES_PER_ELEMENT" in data ? Number(data.BYTES_PER_ELEMENT) : 1;
              const offset = typeof args[3] === "number" ? args[3] : 0;
              const available = Math.max(0, data.byteLength / elementBytes - offset);
              const length = typeof args[4] === "number" && args[4] > 0 ? args[4] : available;
              method.bufferUploadBytes += Math.min(length, available) * elementBytes;
            } else if (data instanceof ArrayBuffer) method.bufferUploadBytes += data.byteLength;
          }
          if (uploads.has(name))
            for (const arg of args) {
              if (ArrayBuffer.isView(arg)) method.suppliedViewBytes += arg.byteLength;
            }
          const query = queries.has(name);
          const started = query ? now() : 0;
          if (query && method.firstStack === undefined) method.firstStack = new Error().stack;
          try {
            const result: unknown = Reflect.apply(original, this, args);
            return result;
          } finally {
            if (query) method.queryIssueMs += now() - started;
          }
        };
        Object.defineProperty(prototype, name, { ...descriptor, value: wrapped });
        restore.push(() => {
          if (Object.getOwnPropertyDescriptor(prototype, name)?.value === wrapped)
            Object.defineProperty(prototype, name, descriptor);
        });
      }
    }
    const result = await run();
    return {
      result,
      webgl: {
        scope: "main-thread contexts; includes the entire operation and its warmup",
        limitations: [
          "Worker contexts and previously cached method references are not observed",
          "Viewport dimensions are not verified framebuffer attachment dimensions",
          "Supplied view bytes can include the entire wasm heap; use bufferUploadBytes for buffer transfers",
          "Instrumentation changes timing; compare operation counts only",
        ],
        contexts: [...contexts.values()],
      },
    };
  } finally {
    for (const undo of restore.reverse()) undo();
    capturing = false;
  }
}
