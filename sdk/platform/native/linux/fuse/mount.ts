// Mounting a file system of our own without being root: `fusermount3` (fuse3)
// opens `/dev/fuse`, mounts it at the folder, and passes the open file back
// over a socket. It stays, and unmounts when this process is gone.
import { spawn } from "node:child_process";
import { closeSync, read, writeSync } from "node:fs";
import { readdir, readlink } from "node:fs/promises";
import { receive, socketPair } from "../open-files.ts";
import { createFuseServer, REQUEST_BYTES, type FuseVolume } from "./server.ts";

/** The open file waiting on `socket`; null while there is none. */
const receiveFile = (socket: number): number | null =>
  receive(socket, new Uint8Array(1))?.files[0] ?? null;

/** Whether a program of this user has the file at `path` open. Asked of what
 *  the kernel says they have open, so of no file. */
async function isOpen(path: string): Promise<boolean> {
  const processes = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const held = await Promise.all(
    processes.map(async (id) => {
      // Another user's cannot be read, nor one that ended.
      const files = await readdir(`/proc/${id}/fd`).catch(() => []);
      const links = await Promise.all(
        files.map((file) => readlink(`/proc/${id}/fd/${file}`).catch(() => "")),
      );
      return links.includes(path);
    }),
  );
  return held.includes(true);
}

export interface FuseMount {
  /** Resolves when it is no longer mounted, whoever unmounted it. */
  readonly ended: Promise<void>;
  /** Saves what is owed (`FuseServer.finish`). */
  finish(within: number): Promise<void>;
  unmount(): void;
}

/** Mounts `volume` at the empty folder `path`, called `name` in the system's
 *  list of mounts. Nobody but this user can look into it. */
export async function mountFuse(
  path: string,
  name: string,
  volume: FuseVolume,
  unsent: (path: string, bytes: Uint8Array, error: unknown) => Promise<void>,
): Promise<FuseMount> {
  const [ours, theirs] = socketPair();
  const mounter = spawn(
    "fusermount3",
    [
      "-o",
      `auto_unmount,default_permissions,nosuid,nodev,noexec,fsname=${name},subtype=${name}`,
      "--",
      path,
    ],
    { env: { ...process.env, _FUSE_COMMFD: "3" }, stdio: ["ignore", "ignore", "pipe", theirs] },
  );
  let said = "";
  mounter.stderr?.on("data", (bytes: Uint8Array) => {
    said += new TextDecoder().decode(bytes);
  });
  const failed = new Promise<never>((_, reject) => {
    mounter.once("error", (error) => {
      reject(new Error(`fusermount3 (fuse3) cannot run: ${error.message}`));
    });
    mounter.once("exit", (status) => {
      if (status) reject(new Error(said.trim() || `fusermount3 ended with ${String(status)}`));
    });
  });
  // Heard below; a mount that ends later is told by `ended`.
  failed.catch(() => {});
  closeSync(theirs);
  let file: number | null;
  try {
    for (let tries = 0; ; tries++) {
      file = receiveFile(ours);
      if (file !== null) break;
      if (tries > 500) throw new Error(said.trim() || "fusermount3 mounted nothing");
      await Promise.race([failed, new Promise((next) => setTimeout(next, 10))]);
    }
  } catch (error) {
    closeSync(ours);
    throw error;
  }
  const device = file;
  const server = createFuseServer(volume, {
    uid: process.getuid?.() ?? 0,
    gid: process.getgid?.() ?? 0,
    isOpen: (file) => isOpen(path + file),
    unsent,
    reply(answer) {
      try {
        writeSync(device, answer);
      } catch (error) {
        // ENOENT: whoever asked gave up.
        if ((error as { code?: string }).code !== "ENOENT") throw error;
      }
    },
  });
  let mounted = true;
  const ended = new Promise<void>((done) => {
    const next = () => {
      const request = new Uint8Array(REQUEST_BYTES);
      read(device, request, 0, request.length, null, (error, length) => {
        const code = error && (error as { code?: string }).code;
        if (error && code !== "EINTR" && code !== "EAGAIN" && code !== "ENOENT") {
          // ENODEV: it was unmounted.
          if (code !== "ENODEV") console.warn("[fuse] reading requests:", error);
          mounted = false;
          closeSync(device);
          done();
          return;
        }
        if (!error && length > 0)
          server.serve(request.subarray(0, length)).catch((failure: unknown) => {
            console.warn("[fuse] an answer was not taken:", failure);
          });
        next();
      });
    };
    next();
  });
  return {
    ended,
    finish: (within) => server.finish(within),
    unmount() {
      if (!mounted) return;
      mounted = false;
      // The one that mounted it unmounts it when our end closes.
      closeSync(ours);
    },
  };
}
