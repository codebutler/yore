// One process per app: the first owns `$XDG_RUNTIME_DIR/yore/apps/<id>.sock`,
// and a later launch hands it what to open and exits (yore-launch.c, before
// any runtime starts). SIGTERM (a session ending) is a quit that keeps drafts
// and notes, and asks only about what could not be saved.
import { chmodSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { quitForSessionEnd } from "../../../sdk/system/windows/internal/session-end.ts";
import type { NativeOpenRequest } from "../../../sdk/system/windows/internal/native-window-host.ts";

/** What a running app does for a launch. */
export interface RunningApp {
  open(request: NativeOpenRequest): void;
  quit(): Promise<boolean>;
  activate(): void;
}

export interface AppInstance {
  /** Gives the launches to a session, what came before it included; returns
   *  the stop. */
  attach(app: RunningApp): () => void;
  close(): void;
}

/** A command line's arguments as what to open: URLs, and files relative to
 *  the folder it was given in; or, after `-e`, a command to run in the app. */
export function openArguments(args: readonly string[], cwd: string): NativeOpenRequest[] {
  if (args[0] === "-e") {
    const [, program, ...rest] = args;
    return program ? [{ kind: "command", value: program, args: rest, cwd }] : [];
  }
  return args
    .filter((arg) => arg !== "" && !arg.startsWith("--"))
    .map((arg): NativeOpenRequest => {
      if (/^file:\/\//i.test(arg)) return { kind: "file", value: fileURLToPath(arg) };
      return /^[a-z][a-z0-9+.-]+:/i.test(arg)
        ? { kind: "url", value: arg }
        : { kind: "file", value: resolve(cwd, arg) };
    });
}

/** A launch as yore-launch.c sends it: the token to come forward with (often
 *  empty), the folder, then each argument, every one ended by a NUL, and one
 *  more NUL. Null until it is whole. */
export function parseLaunch(
  bytes: Uint8Array,
): { token: string; cwd: string; args: string[] } | null {
  const text = new TextDecoder().decode(bytes);
  if (!text.endsWith("\0\0")) return null;
  const [token = "", cwd = "/", ...args] = text.slice(0, -2).split("\0");
  return { token, cwd, args };
}

/** The most a launch may send. */
const LAUNCH_LIMIT = 1 << 20;

export async function openAppInstance(
  runtime: string | null,
  id: string,
  args: readonly string[],
  /** Brings the app forward with the token of who launched it again. */
  raise: (token: string) => void = () => {},
): Promise<AppInstance> {
  const waiting: NativeOpenRequest[] = openArguments(args, process.cwd());
  let app: RunningApp | null = null;
  const launch = (requests: readonly NativeOpenRequest[], token: string) => {
    raise(token);
    if (!app) {
      waiting.push(...requests);
      return;
    }
    for (const request of requests) app.open(request);
    if (!requests.length) app.activate();
  };
  let server: Server | null = null;
  const path = runtime === null ? null : join(runtime, "yore/apps", `${id}.sock`);
  if (path !== null) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    server = await alone(`${path}.lock`, () => listen(path, launch));
  }
  const terminate = () => {
    const running = app;
    if (running) void quitForSessionEnd(() => running.quit());
    else process.exit(0);
  };
  process.on("SIGTERM", terminate);
  return {
    attach(running) {
      app = running;
      for (const request of waiting.splice(0)) running.open(request);
      return () => {
        if (app === running) app = null;
      };
    },
    close() {
      process.off("SIGTERM", terminate);
      server?.close();
    },
  };
}

/** Whether a process answers at `path`. */
function answers(path: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => {
      done(false);
    });
  });
}

/** How long a launch may take to look for another before the next goes on. */
const LOCK_MS = 2000;
let locks = 0;

/** Whether process `pid` is there, another user's included. */
const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
};

/** Runs `work` while no other launch runs its own. The lock is a file that
 *  names its process, made whole by a link: one a killed launch left counts
 *  for nothing. */
async function alone<T>(lock: string, work: () => Promise<T>): Promise<T> {
  const mine = `${lock}.${String(process.pid)}.${String(++locks)}`;
  writeFileSync(mine, String(process.pid));
  try {
    const late = performance.now() + LOCK_MS;
    for (;;) {
      try {
        linkSync(mine, lock);
        break;
      } catch (error) {
        if ((error as { code?: unknown }).code !== "EEXIST") throw error;
      }
      let holder = 0;
      try {
        holder = Number(readFileSync(lock, "utf8"));
      } catch {
        // Just let go of.
        continue;
      }
      if (performance.now() > late || !isRunning(holder)) rmSync(lock, { force: true });
      else await new Promise((resolve) => setTimeout(resolve, 5));
    }
    try {
      return await work();
    } finally {
      rmSync(lock, { force: true });
    }
  } finally {
    rmSync(mine, { force: true });
  }
}

/** Listens at `path`, taking over the socket a killed process left. Null when
 *  another process answers there (two launches at once): this one then runs
 *  beside it. Only one launch at a time may do this: two would both find a
 *  dead socket, and the later remove the other's new one. */
async function listen(
  path: string,
  launch: (requests: readonly NativeOpenRequest[], token: string) => void,
): Promise<Server | null> {
  if (await answers(path)) return null;
  rmSync(path, { force: true });
  const server = createServer((socket) => {
    const chunks: Buffer[] = [];
    let size = 0;
    socket.on("error", () => {
      socket.destroy();
    });
    socket.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > LAUNCH_LIMIT) {
        socket.destroy();
        return;
      }
      chunks.push(chunk);
      const sent = parseLaunch(Buffer.concat(chunks));
      if (!sent) return;
      socket.end("ok");
      launch(openArguments(sent.args, sent.cwd), sent.token);
    });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(path, done);
  });
  chmodSync(path, 0o600);
  server.unref();
  return server;
}
