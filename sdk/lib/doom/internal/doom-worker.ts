import type { Boot, DoomCommand, DoomEvent } from "./protocol.ts";
import type { DoomModule } from "../../../platform/vendors/doom-worker-host.ts";
import type { SdlWorkerHost } from "../../../platform/vendors/sdl2-software-worker-host.ts";
import type * as HostModule from "../../../platform/vendors/doom-worker-host.ts";
import type * as PublisherModule from "../../worker-frame-publisher.ts";
import type * as FutexModule from "../../../system/kernel/futex.ts";
import type * as VfsModule from "../../emscripten-vfs-fs.ts";
import type * as SocketsModule from "../../../platform/vendors/worker-websocket-client.ts";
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

function post(message: DoomEvent, options?: StructuredSerializeOptions): void {
  self.postMessage(message, options);
}

let host: SdlWorkerHost | undefined;
let module: DoomModule<DoomFileSystem> | undefined;
let stopped = false;
const isStopped = () => stopped;
let bootStage = "loading host";
const fail = (error: unknown) => {
  post({
    type: "fatal",
    // A host failure may be an arbitrary primitive or callable; preserve its diagnostic spelling.
    // eslint-disable-next-line typescript/no-base-to-string
    text: `${bootStage}: ${error instanceof Error ? error.message : typeof error === "object" ? JSON.stringify(error) : String(error)}`,
  });
};
async function boot(message: Boot): Promise<void> {
  const [
    { installSdlWorkerHost, loadDoomModule },
    { workerFramePublisher },
    { SyncVfsClient },
    { createVfsFs, wasiErrno },
    { installWorkerWebSockets },
  ] = (await Promise.all([
    import(new URL("sdk/platform/vendors/doom-worker-host.ts", message.base).href),
    import(new URL("sdk/lib/worker-frame-publisher.ts", message.base).href),
    import(new URL("sdk/system/kernel/futex.ts", message.base).href),
    import(new URL("sdk/lib/emscripten-vfs-fs.ts", message.base).href),
    import(new URL("sdk/platform/vendors/worker-websocket-client.ts", message.base).href),
  ])) as [
    typeof HostModule,
    typeof PublisherModule,
    typeof FutexModule,
    typeof VfsModule,
    typeof SocketsModule,
  ];
  if (isStopped()) return;
  host = installSdlWorkerHost({ keyboardTarget: "window", dropSilent: false });
  installWorkerWebSockets(message.sockets);
  let publish: (() => void) | null = null;
  let painted = false;
  const canvas = host.canvas(message.canvas, () => {
    if (isStopped()) return;
    publish?.();
    if (message.displayPaced) post({ type: "frame" });
    if (!painted) {
      painted = true;
      post({ type: "ready" });
    }
  });
  publish = workerFramePublisher(message, "canvas", canvas);
  const client = new SyncVfsClient(message.sab, {
    onGo: () => {
      post({ type: "go" });
    },
  });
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
    print: (text: string) => {
      post({ type: "log", text });
    },
    printErr: (text: string) => {
      post({ type: "err", text });
    },
    onAbort: fail,
    onExit: (code: number) => {
      post({ type: "exit", code });
    },
  });
  if (isStopped()) module.PThread.terminateAllThreads();
}
self.onmessage = ({ data }: MessageEvent<DoomCommand>) => {
  switch (data.type) {
    case "boot":
      void boot(data).catch(fail);
      break;
    case "input":
      host?.dispatchInput(data);
      break;
    case "quit":
      stopped = true;
      host?.stopAudio();
      module?.PThread.terminateAllThreads();
      post({ type: "quit-done" });
      break;
  }
};
