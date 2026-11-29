export interface FolderQuery {
  op: "list" | "stat" | "read";
  path: string;
  offset?: number;
  length?: number;
}
export type SurfaceEvent = {
  id: string;
  title?: string;
  frame?: { width: number; height: number; data: Uint8ClampedArray };
  destroyed?: boolean;
};
export function openKernelConsole(
  endpoint: string | undefined,
  cols: number,
  rows: number,
  folder: (q: FolderQuery) => Promise<unknown>,
  surface: (event: SurfaceEvent) => void,
  output: (data: Uint8Array | string) => void,
) {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  type Output =
    | string
    | Uint8Array
    | { folder: FolderQuery; request: number }
    | { measure: unknown }
    | { surface: SurfaceEvent };
  worker.onmessage = async ({ data }: MessageEvent<Output>) => {
    if (typeof data === "string" || data instanceof Uint8Array) {
      output(data);
      return;
    }
    if ("folder" in data) {
      try {
        worker.postMessage({ reply: data.request, value: await folder(data.folder) });
      } catch (error) {
        worker.postMessage({ reply: data.request, error: String(error) });
      }
    } else if ("surface" in data) surface(data.surface);
    else console.info("[unkernel]", data.measure);
  };
  worker.onerror = (event) => {
    output("\r\nKernel worker error: " + event.message + "\r\n");
  };
  worker.postMessage({
    type: "boot",
    endpoint,
    cols,
    rows,
    benchmark: sessionStorage.getItem("unkernel.bench") === "1",
  });
  return {
    key(id: string, code: string, down: boolean) {
      worker.postMessage({ type: "key", id, code, down });
    },
    closeSurface(id: string) {
      worker.postMessage({ type: "close", id });
    },
    write(bytes: Uint8Array) {
      worker.postMessage({ type: "input", bytes });
    },
    resize(cols: number, rows: number) {
      worker.postMessage({ type: "resize", cols, rows });
    },
    close() {
      worker.terminate();
    },
  };
}
