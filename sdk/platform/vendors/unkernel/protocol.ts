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

export type FromWorker =
  | { t: "progress"; stage: string; detail?: string }
  | { t: "supported" }
  | { t: "booted"; ms: number }
  | {
      t: "error";
      code?: "unsupported-jspi";
      message: string;
      op?: "check-support" | "prefetch-all" | "boot" | "sync" | "exec-detached" | "shutdown";
    }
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
