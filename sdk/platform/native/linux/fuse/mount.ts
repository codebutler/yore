// Mounting a file system of our own without being root: `fusermount3` (fuse3)
// opens `/dev/fuse`, mounts it at the folder, and passes the open file back
// over a socket. It stays, and unmounts when this process is gone.
import { execFile, spawn } from "node:child_process";
import { closeSync, read, writeSync } from "node:fs";
import { readdir, readFile, readlink, writeFile } from "node:fs/promises";
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import { REQUEST_BYTES, type FuseServer } from "./wire.ts";

interface LibC {
  socketpair(domain: number, type: number, protocol: number, out: Uint8Array): number;
  recvmsg(socket: number, message: Uint8Array, flags: number): number | bigint;
}

let libc: LibC | null = null;
const c = (): LibC =>
  (libc ??= (runtimeFFI.dlopen as unknown as (path: string, symbols: object) => { symbols: LibC })(
    "libc.so.6",
    {
      socketpair: { args: ["i32", "i32", "i32", "ptr"], returns: "i32" },
      recvmsg: { args: ["i32", "ptr", "i32"], returns: "i64" },
    },
  ).symbols);
const address = (bytes: Uint8Array): bigint =>
  BigInt((runtimeFFI.ptr as unknown as (bytes: Uint8Array) => number)(bytes));

const [AF_UNIX, SOCK_STREAM, SOCK_CLOEXEC] = [1, 1, 0o2000000];
const [MSG_DONTWAIT, MSG_CMSG_CLOEXEC] = [0x40, 0x40000000];

/** The open file waiting on `socket`; null while there is none. */
function receiveFile(socket: number): number | null {
  // One byte, and beside it a cmsghdr with one int (64-bit layout).
  const byte = new Uint8Array(1);
  const vector = new Uint8Array(16);
  const control = new Uint8Array(24);
  const message = new Uint8Array(56);
  const view = new DataView(vector.buffer);
  view.setBigUint64(0, address(byte), true);
  view.setBigUint64(8, 1n, true);
  const head = new DataView(message.buffer);
  head.setBigUint64(16, address(vector), true);
  head.setBigUint64(24, 1n, true);
  head.setBigUint64(32, address(control), true);
  head.setBigUint64(40, BigInt(control.length), true);
  if (Number(c().recvmsg(socket, message, MSG_DONTWAIT | MSG_CMSG_CLOEXEC)) <= 0) return null;
  const answer = new DataView(control.buffer);
  const [SOL_SOCKET, SCM_RIGHTS] = [1, 1];
  return head.getBigUint64(40, true) >= 20n &&
    answer.getInt32(8, true) === SOL_SOCKET &&
    answer.getInt32(12, true) === SCM_RIGHTS
    ? answer.getInt32(16, true)
    : null;
}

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
  /** Takes it away; refuses (EBUSY) while a program is in it. With `force` it
   *  goes all the same, and what is open in it fails from then on. */
  unmount(force?: boolean): Promise<void>;
}

/** The kernel's number for the file system mounted at `path`, which is what
 *  its connection to us is called; null when nothing is. */
export function connectionOf(mountinfo: string, path: string): string | null {
  const written = path.replace(
    /[ \t\n\\]/g,
    (letter) => `\\${letter.charCodeAt(0).toString(8).padStart(3, "0")}`,
  );
  let number: string | null = null;
  // The last one that is mounted at a folder covers the others.
  for (const line of mountinfo.split("\n")) {
    const fields = line.split(" ");
    if (fields[4] === written) number = fields[2]?.split(":")[1] ?? null;
  }
  return number;
}

const fusermount = (...args: string[]) =>
  new Promise<void>((done, reject) => {
    execFile("fusermount3", args, (error, _out, said) => {
      if (!error) done();
      else
        reject(
          Object.assign(new Error(said.trim() || error.message), {
            code: /busy/i.test(said) ? "EBUSY" : "EIO",
          }),
        );
    });
  });

/** What a server is given to answer with. */
export interface FuseHost {
  /** Writes one whole answer. */
  reply(answer: Uint8Array): void;
  /** Whether a program still has the file at `path` open, to read it even. */
  isOpen(path: string): Promise<boolean>;
  readonly uid: number;
  readonly gid: number;
}

/** Mounts what `serve` answers for at the empty folder `path`, called `name` in
 *  the system's list of mounts (a word of ours, never another computer's).
 *  Nobody but this user can look into it. */
export async function mountFuse(
  path: string,
  name: string,
  serve: (host: FuseHost) => FuseServer,
): Promise<FuseMount> {
  const pair = new Uint8Array(8);
  if (c().socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair) !== 0)
    throw new Error("no socket for fusermount3");
  const ends = new DataView(pair.buffer);
  const [ours, theirs] = [ends.getInt32(0, true), ends.getInt32(4, true)];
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
  const server = serve({
    uid: process.getuid?.() ?? 0,
    gid: process.getgid?.() ?? 0,
    isOpen: (file) => isOpen(path + file),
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
          closeSync(ours);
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
    async unmount(force = false) {
      if (!mounted) return;
      if (force) {
        const mounts = await readFile("/proc/self/mountinfo", "utf8").catch(() => "");
        const connection = connectionOf(mounts, path);
        await fusermount("-u", "-z", "-q", "--", path).catch(() => {});
        // Whoever is in it still would keep it, and us, for good.
        if (connection)
          await writeFile(`/sys/fs/fuse/connections/${connection}/abort`, "1").catch(() => {});
      } else await fusermount("-u", "--", path);
      await ended;
    },
  };
}
