export const portNames = ["net", "vsock", "wayland", "sound", "files", "gpu"] as const;
export type EnginePorts = Record<(typeof portNames)[number], MessagePort>;

export interface NinePRootBootConfig {
  readonly enabled: boolean;
  readonly arch?: string;
  readonly nixStoreAname?: string;
  /** Export / attach name for the coherent `/` 9P root served over vsock port 564 (default `"linuxroot"`). */
  readonly rootTag?: string;
  /** Export / attach name for the loose `/nix/store` 9P export served over vsock port 564 (default `"nixstore"`). */
  readonly nixStoreTag?: string;
  /** Legacy post-boot mount point override (unused when initramfs mounts `rootTag` at `/`). */
  readonly rootMountPoint?: string;
  /** Legacy post-boot mount point override (unused when initramfs mounts `nixStoreTag` at `/nix/store`). */
  readonly nixStoreMountPoint?: string;
  /** Dedicated worker-to-worker MessagePort to `ninep-root-worker.ts` for `/` & `/home` (`cache=none`). */
  readonly rootPort?: MessagePort;
  /** Dedicated worker-to-worker MessagePort to `ninep-root-worker.ts` for `/nix/store` (`cache=loose`). */
  readonly nixStorePort?: MessagePort;
}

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
  ninepRoot?: NinePRootBootConfig;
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

export function buildCmdline(o: {
  user: string;
  host: string;
  reset?: "system";
  ninepRoot?: {
    rootTag?: string;
    nixStoreTag?: string;
    nixStoreAname?: string;
    arch?: string;
    msize?: number;
  };
}): string {
  const parts = [`console=hvc0`, `rdinit=/init`, `kw.wayland=1`];
  if (o.ninepRoot) {
    const rootTag = o.ninepRoot.rootTag ?? "linuxroot";
    const nixStoreTag = o.ninepRoot.nixStoreTag ?? "nixstore";
    const nixStoreAname = o.ninepRoot.nixStoreAname ?? "/nix/store";
    const msize = o.ninepRoot.msize ?? 512 * 1024;
    parts.push(
      `root=${rootTag}`,
      `rootfstype=9p`,
      `rootflags=trans=vsock,version=9p2000.L,msize=${String(msize)},cache=none`,
      `rw`,
      `yore.root=9p`,
      `yore.switch_root=1`,
    );
    if (o.ninepRoot.arch) parts.push(`yore.arch=${o.ninepRoot.arch}`);
    parts.push(
      `yore.nixstore=${nixStoreTag}`,
      `yore.nixstore_aname=${nixStoreAname}`,
      `yore.nixstore_flags=trans=vsock,version=9p2000.L,msize=${String(msize)},cache=loose,ro`,
    );
  }
  parts.push(`yore.user=${o.user}`, `yore.host=${o.host}`);
  if (o.reset) parts.push(`yore.reset=system`);
  return parts.join(" ");
}

export function parseCmdline(cmdline: string): {
  user?: string;
  host?: string;
  reset?: "system";
  rootfstype?: string;
  switchRoot?: boolean;
  arch?: string;
  nixStoreAname?: string;
} {
  const result: {
    user?: string;
    host?: string;
    reset?: "system";
    rootfstype?: string;
    switchRoot?: boolean;
    arch?: string;
    nixStoreAname?: string;
  } = {};
  for (const token of cmdline.split(" ")) {
    if (token.startsWith("yore.user=")) {
      const value = token.slice("yore.user=".length);
      if (value) result.user = value;
    } else if (token.startsWith("yore.host=")) {
      const value = token.slice("yore.host=".length);
      if (value) result.host = value;
    } else if (token === "yore.reset=system") {
      result.reset = "system";
    } else if (token.startsWith("rootfstype=")) {
      const value = token.slice("rootfstype=".length);
      if (value) result.rootfstype = value;
    } else if (token === "yore.switch_root=1") {
      result.switchRoot = true;
    } else if (token.startsWith("yore.arch=")) {
      const value = token.slice("yore.arch=".length);
      if (value) result.arch = value;
    } else if (token.startsWith("yore.nixstore_aname=")) {
      const value = token.slice("yore.nixstore_aname=".length);
      if (value) result.nixStoreAname = value;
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
