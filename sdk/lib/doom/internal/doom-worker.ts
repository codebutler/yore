import type { DoomModule } from "../../../platform/vendors/doom-worker-host.ts";
import type {
  SdlCanvasTransfer,
  SdlWorkerHost,
} from "../../../platform/vendors/sdl2-software-worker-host.ts";
import type { createVfsFs } from "../../emscripten-vfs-fs.ts";

// The Emscripten FS calls this worker makes: seeding WADs and mounting saves.
type VfsFileSystem = Parameters<typeof createVfsFs>[0];
interface DoomFileSystem extends VfsFileSystem {
  mkdirTree(path: string): void;
  mount(type: object, options: object, path: string): void;
  analyzePath(path: string): { exists: boolean };
  writeFile(path: string, data: string | Uint8Array): void;
}

// Classic worker entrypoint: the Emscripten pthread bundle uses importScripts.
interface Boot {
  type: "boot";
  base: string;
  canvas: SdlCanvasTransfer;
  displayPaced?: boolean;
  sab: SharedArrayBuffer;
  sockets: MessagePort;
  files: { name: string; bytes: Uint8Array }[];
  arguments: string[];
}
let host: SdlWorkerHost | undefined;
let module: DoomModule<DoomFileSystem> | undefined;
let stopped = false;
let bootStage = "loading host";
const fail = (error: unknown) =>
  self.postMessage({
    type: "fatal",
    text: `${bootStage}: ${error instanceof Error ? error.message : typeof error === "object" ? JSON.stringify(error) : String(error)}`,
  });
async function boot(message: Boot): Promise<void> {
  const [
    { installSdlWorkerHost, loadDoomModule },
    { workerFramePublisher },
    { SyncVfsClient },
    { createVfsFs, wasiErrno },
    { installWorkerWebSockets },
  ] = await Promise.all([
    import(new URL("sdk/platform/vendors/doom-worker-host.ts", message.base).href),
    import(new URL("sdk/lib/worker-frame-publisher.ts", message.base).href),
    import(new URL("sdk/system/kernel/futex.ts", message.base).href),
    import(new URL("sdk/lib/emscripten-vfs-fs.ts", message.base).href),
    import(new URL("sdk/platform/vendors/worker-websocket-client.ts", message.base).href),
  ]);
  if (stopped) return;
  host = installSdlWorkerHost({ keyboardTarget: "window", dropSilent: false });
  installWorkerWebSockets(message.sockets);
  let publish: (() => void) | null = null;
  let painted = false;
  const canvas = host!.canvas(message.canvas, () => {
    if (stopped) return;
    publish?.();
    if (message.displayPaced) self.postMessage({ type: "frame" });
    if (!painted) {
      painted = true;
      self.postMessage({ type: "ready" });
    }
  });
  publish = workerFramePublisher(message, "canvas", canvas);
  const client = new SyncVfsClient(message.sab, { onGo: () => self.postMessage({ type: "go" }) });
  module = await loadDoomModule(message.base, {
    canvas,
    arguments: message.arguments,
    preRun({ FS }: DoomModule<DoomFileSystem>) {
      bootStage = "writing WADs";
      for (const file of message.files) FS.writeFile("/" + file.name, file.bytes);
      const dir = "/libsdl/doom-ws-wasm";
      bootStage = "creating save directory";
      FS.mkdirTree(dir);
      bootStage = "mounting saves";
      FS.mount(createVfsFs(FS, client, { errno: wasiErrno }), {}, dir);
      bootStage = "initializing config";
      if (!FS.analyzePath(dir + "/default.cfg").exists)
        FS.writeFile(
          dir + "/default.cfg",
          "aspect_ratio_correct 1\nforce_software_renderer 1\nscreen_width 640\nscreen_height 480\n",
        );
    },
    print: (text: string) => self.postMessage({ type: "log", text }),
    printErr: (text: string) => self.postMessage({ type: "err", text }),
    onAbort: fail,
    onExit: (code: number) => self.postMessage({ type: "exit", code }),
  });
  if (stopped) module?.PThread.terminateAllThreads();
}
self.onmessage = ({ data }) => {
  if (data.type === "boot") void boot(data).catch(fail);
  else if (data.type === "input") host?.dispatchInput(data);
  else if (data.type === "quit") {
    stopped = true;
    host?.stopAudio();
    module?.PThread.terminateAllThreads();
    self.postMessage({ type: "quit-done" });
  }
};
