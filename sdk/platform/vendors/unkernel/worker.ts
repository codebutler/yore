// The outer worker owns the 9p server and parsing. The SDK owns the vCPU worker.
import {
  createKernel,
  FsError,
  type Fs,
  type FsAttr,
} from "../../../../vendor/unkernel/dist/web.mjs";
import { attachDisplay } from "./display.ts";
const store = new URL("../../../../vendor/unkernel/store/", import.meta.url);
type Node = FsAttr & { start?: number; digest?: string; target?: string };
async function openStore(): Promise<Fs | undefined> {
  const index = await fetch(new URL("index.json", store));
  if (!index.ok || !index.headers.get("content-type")?.includes("json")) return;
  const nodes = (await index.json()) as Record<string, Node | undefined>;
  const dirs = new Map<string, { name: string; type: Node["type"] }[]>();
  for (const [path, node] of Object.entries(nodes)) {
    if (!node || path === "/") continue;
    if (node.type === "symlink") node.size = new TextEncoder().encode(node.target).length;
    const last = path.lastIndexOf("/");
    const parent = path.slice(0, last) || "/";
    if (!dirs.has(parent)) dirs.set(parent, []);
    dirs.get(parent)?.push({ name: path.slice(last + 1), type: node.type });
  }
  function entry(path: string) {
    const n = nodes[path];
    if (!n) throw new FsError("ENOENT");
    return n;
  }
  // Cache one promise per opened file to avoid a fetch on each 9p page read.
  return {
    getattr: entry,
    readdir: (path) => dirs.get(path) ?? [],
    readlink: (path) => entry(path).target ?? "",
    open(path) {
      const { size = 0, start = 0, digest } = entry(path);
      let content: Promise<Uint8Array> | undefined;
      async function load() {
        if (!size) return new Uint8Array();
        const response = await fetch(new URL(String(digest) + ".nar", store), {
          headers: { Range: `bytes=${String(start)}-${String(start + size - 1)}` },
        });
        if (response.status !== 206)
          throw new FsError("EIO", "store server must serve byte ranges");
        return new Uint8Array(await response.arrayBuffer());
      }
      return {
        async read(offset, length) {
          content ??= load();
          return (await content).subarray(offset, offset + length);
        },
      };
    },
  };
}
let sequence = 0;
const pending = new Map<
  number,
  { resolve: (value: never) => void; reject: (error: Error) => void }
>();
function query<T>(op: string, path: string, offset?: number, length?: number): Promise<T> {
  const request = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(request, { resolve, reject });
    self.postMessage({ request, folder: { op, path, offset, length } });
  });
}
const documents: Fs = {
  getattr: (path) => query("stat", path),
  readdir: (path) => query("list", path),
  open: (path) => ({ read: (offset, length) => query("read", path, offset, length) }),
};
let display: Awaited<ReturnType<typeof attachDisplay>> | undefined;
let scanoutHidden = false;
let vm: Awaited<ReturnType<typeof createKernel>> | undefined;
async function boot(endpoint: string | undefined, cols: number, rows: number, benchmark: boolean) {
  const start = performance.now();
  vm = await createKernel({
    worker: true,
    cpus: 1,
    memoryMiB: 384,
    shm: true,
    gl: true,
    gpu: true,
    display: { width: 480, height: 320 },
    net: endpoint ? { kind: "net", backend: { kind: "wisp", servers: endpoint } } : undefined,
  });
  const gpu = vm.gl?.gpu;
  if (gpu) {
    let last = 0;
    gpu.onFrame = () => {
      if (!gpu.scanout) {
        scanoutHidden = false;
        self.postMessage({ surface: { id: "scanout", destroyed: true } });
        return;
      }
      if (scanoutHidden || performance.now() - last < 80) return;
      last = performance.now();
      const frame = gpu.frame();
      if (frame) self.postMessage({ surface: { id: "scanout", title: "Linux GPU", frame } });
    };
  }
  vm.resize(cols, rows);
  void vm.output.pipeTo(
    new WritableStream({
      write(bytes) {
        self.postMessage(bytes);
      },
    }),
  );
  const ready = await vm.exec("sh", ["-c", "exit 0"]);
  const readyMs = Math.round(performance.now() - start);
  if (ready.exitCode) throw Error(ready.stderr);
  self.postMessage({ measure: "shell ready " + String(readyMs) + " ms" });
  await vm.mount("/mnt/yore", documents, { readOnly: true });
  const fs = await openStore();
  if (!fs)
    self.postMessage(
      "\r\nBase shell ready. Run bun vendor/unkernel/prepare-store.mjs on the host for Nix packages.\r\n",
    );
  if (fs) {
    await vm.mount("/nix/store", fs, { readOnly: true });
    const result = await vm.exec("sh", [
      "-c",
      'for p in /nix/store/*/bin/hello /nix/store/*/bin/python3 /nix/store/*/bin/foot /nix/store/*/bin/glxgears; do [ -x "$p" ] && ln -sf "$p" "/bin/${p##*/}"; done',
    ]);
    console.info("[unkernel] mounted ms", performance.now() - start, result);
    self.postMessage("\r\nNix store mounted at /nix/store.\r\n");
    if (benchmark) {
      for (const phase of ["first", "repeat"]) {
        for (const [name, args] of [
          ["hello", []],
          ["python3", ["-c", "print(1)"]],
        ] as const) {
          const before = performance.now();
          const r = await vm.exec(name, [...args]);
          self.postMessage({
            measure: {
              phase,
              name,
              ms: Math.round(performance.now() - before),
              sinceBootMs: Math.round(performance.now() - start),
              exit: r.exitCode,
              out: r.stdout.trim(),
              error: r.stderr,
            },
          });
        }
      }
    }
    display = await attachDisplay(vm);
    self.postMessage("Wayland socket: /tmp/wayland/wayland-0\r\n");
  }
}
type Input =
  | { type: "boot"; endpoint?: string; cols: number; rows: number; benchmark: boolean }
  | { type: "input"; bytes: Uint8Array }
  | { type: "resize"; cols: number; rows: number }
  | { type: "close"; id: string }
  | { type: "key"; id: string; code: string; down: boolean }
  | { reply: number; value?: unknown; error?: string };
self.onmessage = ({ data }: MessageEvent<Input>) => {
  if ("reply" in data) {
    const job = pending.get(data.reply);
    pending.delete(data.reply);
    if (data.error) job?.reject(new FsError(data.error.includes("ENOENT") ? "ENOENT" : "EIO"));
    else job?.resolve(data.value as never);
    return;
  }
  if ((data.type === "close" || data.type === "key") && data.id === "scanout") {
    if (data.type === "close") {
      scanoutHidden = true;
      self.postMessage({ surface: { id: "scanout", destroyed: true } });
    }
    return;
  }
  if (data.type === "key") display?.(data.id, data.code, data.down);
  if (data.type === "close") display?.(data.id);
  if (data.type === "input") vm?.write(data.bytes);
  if (data.type === "resize") vm?.resize(data.cols, data.rows);
  if (data.type === "boot")
    void boot(data.endpoint, data.cols, data.rows, data.benchmark).catch((error: unknown) => {
      self.postMessage("\r\n" + String(error) + "\r\n");
    });
};
