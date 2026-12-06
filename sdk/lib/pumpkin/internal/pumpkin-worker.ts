import {
  installSdlWorkerHost,
  loadPumpkinModule,
} from "../../../platform/vendors/pumpkin-worker-host.ts";
import type {
  PumpkinModule,
  SdlWorkerHost,
} from "../../../platform/vendors/pumpkin-worker-host.ts";
import { workerFramePublisher } from "../../worker-frame-publisher.ts";
import { SyncVfsClient } from "../../../system/kernel/futex.ts";
import { createVfsFs, wasiErrno } from "../../emscripten-vfs-fs.ts";
import { buildPumpkinLua, sanitizeInstallName } from "./config.ts";
import type { PumpkinBoot, PumpkinCommand, PumpkinEvent } from "./protocol.ts";

type VfsFileSystem = Parameters<typeof createVfsFs>[0];
type SyncFsClient = Parameters<typeof createVfsFs>[1];
interface PumpkinFileSystem extends VfsFileSystem {
  chdir(path: string): void;
  mkdirTree(path: string): void;
  mount(type: object, options: object, path: string): void;
  writeFile(path: string, data: string | Uint8Array): void;
}

function post(message: PumpkinEvent, options?: StructuredSerializeOptions): void {
  self.postMessage(message, options);
}

/** Scope a SyncVfsClient rooted at `appDataFolder("pumpkin")` under a subfolder
 *  (`/app_storage` or `/app_card`) and chunk large writes under SAB capacity. */
function scopedClient(client: SyncVfsClient, prefix: string): SyncFsClient {
  const qualify = (rel: string): string => {
    const clean = rel === "/" ? "" : rel.startsWith("/") ? rel : "/" + rel;
    return clean ? prefix + clean : prefix;
  };
  return {
    stat: (path) => client.stat(qualify(path)),
    list: (path) => client.list(qualify(path)),
    read: (path, offset, length) => client.read(qualify(path), offset, length),
    write: (path, offset, bytes) => {
      const target = qualify(path);
      const cap = client.capacity;
      if (bytes.length <= cap) {
        client.write(target, offset, bytes);
        return;
      }
      for (let pos = 0; pos < bytes.length; pos += cap) {
        const slice = bytes.subarray(pos, Math.min(bytes.length, pos + cap));
        client.write(target, offset + pos, slice);
      }
    },
    truncate: (path, size) => {
      client.truncate(qualify(path), size);
    },
    mkdir: (path) => {
      client.mkdir(qualify(path));
    },
    remove: (path) => {
      client.remove(qualify(path));
    },
    move: (src, dst) => {
      client.move(qualify(src), qualify(dst));
    },
  };
}

let host: SdlWorkerHost | undefined;
let module: PumpkinModule<PumpkinFileSystem> | undefined;
let stopped = false;
const isStopped = () => stopped;
let bootStage = "loading PumpkinOS module";

function formatWorkerError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string" || typeof error === "number" || typeof error === "boolean") {
    return String(error);
  }
  if (typeof error === "object" && error !== null) {
    try {
      return JSON.stringify(error);
    } catch {
      return "unknown error";
    }
  }
  return "unknown error";
}

const fail = (error: unknown) => {
  post({
    type: "fatal",
    text: `${bootStage}: ${formatWorkerError(error)}`,
  });
};

async function boot(message: PumpkinBoot): Promise<void> {
  if (isStopped()) return;
  host = installSdlWorkerHost({ keyboardTarget: "window", dropSilent: false });
  let publish: (() => void) | null = null;
  let commits = 0;
  let painted = false;
  const canvas = host.canvas(message.canvas, () => {
    if (isStopped()) return;
    commits++;
    publish?.();
    if (message.displayPaced) post({ type: "frame" });
    // Skip libsdl_video_setup()'s initial blank black clear frame so the
    // loading overlay stays up until EventLoop paints the first PumpkinOS frame.
    if (!painted && commits >= 2) {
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

  module = await loadPumpkinModule<PumpkinFileSystem>(message.base, {
    canvas,
    preRun({ FS }) {
      bootStage = "preparing Palm filesystem";
      FS.mkdirTree("/vfs/app_install");
      FS.mkdirTree("/vfs/app_storage");
      FS.mkdirTree("/vfs/app_card");
      bootStage = "mounting persistent storage";
      FS.mount(
        createVfsFs(FS, scopedClient(client, "/app_storage"), { errno: wasiErrno }),
        {},
        "/vfs/app_storage",
      );
      FS.mount(
        createVfsFs(FS, scopedClient(client, "/app_card"), { errno: wasiErrno }),
        {},
        "/vfs/app_card",
      );
      bootStage = "writing pumpkin.lua and PRCs";
      FS.chdir("/");
      FS.writeFile("/vfs/pumpkin.lua", buildPumpkinLua(message.mode));
      for (const file of message.installFiles) {
        FS.writeFile("/vfs/app_install/" + sanitizeInstallName(file.name), file.bytes);
      }
      bootStage = "booting PumpkinOS";
    },
    print: (text: string) => {
      post({ type: "log", text });
    },
    printErr: (text: string) => {
      post({ type: "err", text });
    },
    onAbort: (what: unknown) => {
      fail(what);
    },
    onExit: (code: number) => {
      post({ type: "exit", code });
    },
  });

  if (isStopped()) {
    module._pumpkin_request_finish?.();
    module.PThread?.terminateAllThreads?.();
  }
}

self.onmessage = ({ data }: MessageEvent<PumpkinCommand>) => {
  switch (data.type) {
    case "boot":
      void boot(data).catch(fail);
      break;
    case "input":
      host?.dispatchInput(data);
      break;
    case "install": {
      if (!module || isStopped()) return;
      try {
        const safeName = sanitizeInstallName(data.name);
        module.FS.writeFile("/vfs/app_install/" + safeName, data.bytes);
        module._pumpkin_send_deploy?.();
        post({ type: "deployed", name: safeName });
      } catch (error) {
        fail(error);
      }
      break;
    }
    case "quit":
      stopped = true;
      host?.stopAudio();
      try {
        module?._pumpkin_request_finish?.();
      } catch {
        /* ignore shutdown fault */
      }
      try {
        module?.PThread?.terminateAllThreads?.();
      } catch {
        /* ignore shutdown fault */
      }
      post({ type: "quit-done" });
      break;
  }
};
