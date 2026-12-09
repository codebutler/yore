export const portNames = ["net", "vsock", "wayland", "sound", "files", "gpu"] as const;
export type EnginePorts = Record<(typeof portNames)[number], MessagePort>;

export interface Boot {
  t: "boot";
  glScanout?: boolean;
  networkEnabled?: boolean;
  imageCache?: string;
  imageUrl: string;
  imageBytes: number;
  imageSha256: string;
  dataDisk: { name: string; backend: "opfs" | "idb" };
  cmdline: string;
  memoryMiB: number;
  cpus?: number;
}

export type ToWorker =
  | Boot
  | { t: "check-support" }
  | { t: "pty-open"; id: number; cols: number; rows: number; user: string }
  | { t: "pty-input"; id: number; bytes: Uint8Array }
  | { t: "pty-resize"; id: number; cols: number; rows: number }
  | { t: "pty-kill"; id: number }
  | { t: "exec-detached"; cmd: string }
  | { t: "prefetch-all"; image?: { url: string; bytes: number; cache: string } }
  | { t: "sync" }
  | { t: "shutdown" };

export type WorkerRequest = Exclude<ToWorker, Boot> | (Boot & EnginePorts & { debug: boolean });

export class UnsupportedJspiError extends Error {
  constructor() {
    super("This browser lacks JSPI support");
  }
}

export class ImageUnavailableError extends Error {}

export type FromWorker =
  | { t: "progress"; stage: string; detail?: string }
  | { t: "supported" }
  | { t: "booted"; ms: number }
  | {
      t: "error";
      code?: "unsupported-jspi" | "image-unavailable";
      message: string;
      op?: "check-support" | "prefetch-all" | "boot" | "sync" | "exec-detached" | "shutdown";
    }
  | { t: "image-fetch-error"; message: string }
  | { t: "pty-data"; id: number; bytes: Uint8Array }
  | { t: "pty-exit"; id: number; code: number }
  | { t: "prefetch-progress"; loaded: number; total: number }
  | { t: "launched" }
  | { t: "exec-exit"; cmd: string; code: number; stderrTail: string }
  | { t: "prefetched" }
  | { t: "synced" }
  | { t: "exited" };

export function buildCmdline(o: { user: string; host: string; reset?: "system" }): string {
  return `console=hvc0 rdinit=/init kw.wayland=1 yore.user=${o.user} yore.host=${o.host}${o.reset ? " yore.reset=system" : ""}`;
}

export function parseCmdline(cmdline: string): {
  user?: string;
  host?: string;
  reset?: "system";
} {
  const result: { user?: string; host?: string; reset?: "system" } = {};
  for (const token of cmdline.split(" ")) {
    if (token.startsWith("yore.user=")) {
      const value = token.slice("yore.user=".length);
      if (value) result.user = value;
    } else if (token.startsWith("yore.host=")) {
      const value = token.slice("yore.host=".length);
      if (value) result.host = value;
    } else if (token === "yore.reset=system") {
      result.reset = "system";
    }
  }
  return result;
}

// 37-byte Wasm probe matching vendor/unkernel's checkJspi(): imports `m.f`
// returning i32 and exports `g` calling it. Runs without spawning a worker
// or importing the full unkernel bundle.
const JSPI_TEST_WASM = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 2, 7, 1, 1, 109, 1, 102, 0, 0, 3, 2, 1, 0, 7,
  5, 1, 1, 103, 0, 1, 10, 6, 1, 4, 0, 16, 0, 11,
]);

type WasmWithJspi = typeof WebAssembly & {
  Suspending?: new (fn: () => Promise<number>) => unknown;
  promising?: (fn: unknown) => () => Promise<unknown>;
};

export async function checkJspiSupported(timeoutMs = 5000): Promise<boolean> {
  const wasm = WebAssembly as WasmWithJspi;
  if (typeof wasm.Suspending !== "function" || typeof wasm.promising !== "function") return false;
  try {
    const f = new wasm.Suspending(
      () =>
        new Promise<number>((resolve) => {
          setTimeout(() => {
            resolve(42);
          }, 0);
        }),
    );
    const { instance } = await WebAssembly.instantiate(JSPI_TEST_WASM, {
      m: { f: f as WebAssembly.ImportValue },
    });
    const g = wasm.promising(instance.exports.g);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        g().then(
          (v) => v === 42,
          () => false,
        ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => {
            resolve(false);
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}
