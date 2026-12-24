// One process per app: the first owns `$XDG_RUNTIME_DIR/yore/apps/<id>.sock`,
// and a later launch hands it what to open and exits (yore-launch.c, before
// any runtime starts). The launch waits until the app has taken what it named:
// one that ends first never says so, and the launch, which then finds it gone,
// starts the app anew. SIGTERM (a session ending) is a quit that keeps drafts
// and notes, and asks only about what could not be saved.
import { chmodSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { quitForSessionEnd } from "../../../sdk/system/windows/internal/session-end.ts";
import type { NativeOpenRequest } from "../../../sdk/system/windows/internal/native-window-host.ts";

/** What a running app does for a launch. */
export interface RunningApp {
  /** Settles once the app has taken it; never, when the app ends first. */
  open(request: NativeOpenRequest): Promise<void>;
  /** Settles once it is sure that the app goes on; never, when it ends. */
  stays(): Promise<void>;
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
      if (/^file:\/\//i.test(arg))
        try {
          return { kind: "file", value: fileURLToPath(arg) };
        } catch {
          // Another computer's file, or no path at all: it fails as an address
          // nothing opens, and the user is told.
          return { kind: "url", value: arg };
        }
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

/** What a launch that only wants the app to run (a script asks it something)
 *  sends in place of arguments. */
const ONLY_RUN = "--only-run";

/** What one launch asks of the app. */
interface Launch {
  readonly requests: readonly NativeOpenRequest[];
  readonly token: string;
  readonly onlyRun: boolean;
  /** Tells the launch that the app has it. */
  taken(): void;
}

/** The most a launch may send. */
const LAUNCH_LIMIT = 1 << 20;

/** Makes this process app `id`. Null when another has become it meanwhile (two
 *  launches at once), and has taken what this one was to open. */
export async function openAppInstance(
  runtime: string | null,
  id: string,
  args: readonly string[],
  {
    raise = () => {},
    onlyRun = false,
    beside = false,
  }: {
    /** Brings the app forward with the token of who launched it again. */
    readonly raise?: (token: string) => void;
    /** Started only to run (a script asks it something). */
    readonly onlyRun?: boolean;
    /** It runs though another does (a wallpaper, whose last one still ends). */
    readonly beside?: boolean;
  } = {},
): Promise<AppInstance | null> {
  const waiting: Launch[] = [
    { requests: openArguments(args, process.cwd()), token: "", onlyRun: true, taken() {} },
  ];
  let app: RunningApp | null = null;
  const hand = async (to: RunningApp, launch: Launch) => {
    const opened = launch.requests.map((request) => to.open(request));
    await to.stays();
    try {
      raise(launch.token);
      if (!launch.requests.length && !launch.onlyRun) to.activate();
    } finally {
      await Promise.all(opened);
      launch.taken();
    }
  };
  const launch = (sent: Launch) => {
    if (app) void hand(app, sent);
    else waiting.push(sent);
  };
  let server: Server | null = null;
  const path = runtime === null ? null : join(runtime, "yore/apps", `${id}.sock`);
  if (path !== null) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // One that ends before it has taken it leaves its place to the next.
    for (let tries = 0; !server && tries < 5; tries++) {
      server = await alone(`${path}.lock`, () => listen(path, launch));
      if (server || beside) break;
      if (await handOver(path, onlyRun ? [ONLY_RUN] : args)) return null;
    }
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
      for (const sent of waiting.splice(0)) void hand(running, sent);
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

/** How long an app may take to hear a launch: one that hangs has it by then. */
const HEAR_MS = 5000;

/** Gives the app at `path` a launch, as yore-launch.c does; whether it took it. */
function handOver(path: string, args: readonly string[]): Promise<boolean> {
  return new Promise((done) => {
    const token = process.env["XDG_ACTIVATION_TOKEN"] ?? "";
    const socket = connect(path);
    let said = "";
    const end = (taken: boolean) => {
      clearTimeout(limit);
      socket.destroy();
      done(taken);
    };
    const limit = setTimeout(() => {
      end(true);
    }, HEAR_MS);
    socket.on("data", (chunk: Buffer) => {
      clearTimeout(limit);
      said += chunk.toString();
      if (said.endsWith("ok")) end(true);
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      end(false);
    });
    const words = [token, process.cwd(), ...args.filter((arg) => arg !== "")];
    socket.write(`${words.map((word) => `${word}\0`).join("")}\0`);
  });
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
 *  another process answers there (two launches at once). Only one launch at a time may do this: two would both find a
 *  dead socket, and the later remove the other's new one. */
async function listen(path: string, launch: (sent: Launch) => void): Promise<Server | null> {
  if (await answers(path)) return null;
  rmSync(path, { force: true });
  const server = createServer((socket) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let isHeard = false;
    socket.on("error", () => {
      socket.destroy();
    });
    socket.on("data", (chunk: Buffer) => {
      if (isHeard) return;
      size += chunk.length;
      if (size > LAUNCH_LIMIT) {
        socket.destroy();
        return;
      }
      chunks.push(chunk);
      const sent = parseLaunch(Buffer.concat(chunks));
      if (!sent) return;
      isHeard = true;
      // Heard; "ok" once the app has it (yore-launch.c).
      socket.write(".");
      const onlyRun = sent.args[0] === ONLY_RUN;
      launch({
        requests: onlyRun ? [] : openArguments(sent.args, sent.cwd),
        token: sent.token,
        onlyRun,
        taken: () => {
          socket.end("ok");
        },
      });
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
