// The small pictures of this computer's files that neighbors ask for. Anybody
// who may put a file here can ask for its picture, with nobody at this computer
// doing anything, so none is drawn in this process, which has the user's key:
// each has a process of its own (drawer.ts), in a sandbox with no file, no
// network and no other process in it. What a file does to it ends with it, and
// one that takes too long is ended.
//
// The next process is started ahead, and waits a while: starting one takes
// longer than most pictures.
import { spawn, type ChildProcess } from "node:child_process";
import { openBareSandbox } from "../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import {
  DRAWING_LIMIT_MS,
  DrawingOverrun,
  NoRoomToDraw,
} from "../../../sdk/platform/thumbnails.ts";
import { readAskedFile } from "../../../sdk/system/icons/internal/asked-file.ts";
import type {
  ThumbnailMaker,
  ThumbnailSource,
} from "../../../sdk/system/neighbors/internal/host-thumbnails.ts";
import { MAX_THUMBNAIL_BYTES } from "../../../sdk/system/neighbors/internal/protocol.ts";
import { isShortOfMemory } from "./memory-room.ts";
import { BEGUN, READY, type DrawingQuestion } from "./drawing-question.ts";

/** How long it may take until it draws: it loads its libraries. */
const START_LIMIT_MS = 60_000;
/** How long one waits for a next file. */
const IDLE_MS = 15_000;
/** Where none could be started, it is tried again after this long. */
const RETRY_MS = 5 * 60_000;
/** How long the memory of one that was ended may take to come back. */
const MEMORY_MS = 1000;
/** How long its end itself may take: one that is in the swap takes a while. */
const END_MS = 10_000;
/** How much is kept of what one says before it draws. */
const MAX_COMPLAINT = 2000;

interface Drawer {
  /** Settles when it can be asked; fails when it ended before. */
  readonly ready: Promise<unknown>;
  /** Asked once. Null: that file has no picture. */
  draw(question: DrawingQuestion, bytes: Uint8Array): Promise<Uint8Array | null>;
  end(): void;
}

const isJpeg = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

function settled<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Value>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  // It may end while nobody waits for it.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

/** Whether there is too little memory still, once what drew has given its own
 *  back: then something else has it, and no file is to blame. */
async function wasShort(isShort: () => boolean, gone: Promise<unknown>): Promise<boolean> {
  let limit: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise((resolve) => {
    limit = setTimeout(resolve, END_MS);
  });
  await Promise.race([gone, late]);
  clearTimeout(limit);
  for (let waited = 0; isShort(); waited += 100) {
    if (waited >= MEMORY_MS) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/** Starts one. `ended` is called once it is gone. */
function startDrawer(
  command: readonly string[],
  open: typeof openBareSandbox,
  isShort: () => boolean,
  ended: () => void,
): Drawer {
  const ready = settled<true>();
  const picture = settled<Uint8Array | null>();
  const gone = settled<true>();
  const sandbox = open(command);
  const [program = "", ...args] = sandbox.command;
  let child: ChildProcess;
  try {
    child = spawn(program, args, {
      stdio: ["pipe", "pipe", "pipe", ...sandbox.files],
      env: { PATH: "/usr/bin" },
    });
  } finally {
    sandbox.close();
  }
  let limit: ReturnType<typeof setTimeout> | undefined;
  let failed = false;
  const fail = (error: Error) => {
    clearTimeout(limit);
    if (failed) return;
    failed = true;
    child.kill("SIGKILL");
    ready.reject(error);
    if (!(error instanceof DrawingOverrun)) {
      picture.reject(error);
      return;
    }
    void wasShort(isShort, gone.promise).then((short) => {
      picture.reject(short ? new NoRoomToDraw() : error);
    });
  };
  const allow = (ms: number, error: () => Error) => {
    clearTimeout(limit);
    limit = setTimeout(() => {
      fail(error());
    }, ms);
  };
  child.once("error", (error) => {
    gone.resolve(true);
    fail(error);
    ended();
  });
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout || !stderr)
    throw new Error("The process that draws has no input or output");
  const late = () => new Error("The process that draws did not start in time");
  allow(START_LIMIT_MS, late);

  // One that a file has broken may say anything: two signs and one short
  // picture are heard, and no more.
  const signs = [READY, BEGUN];
  /** Once it draws, how it ends is the file's doing. */
  const broken = (how: string) => {
    const says = `The process that draws ${how}`;
    return signs.length ? new Error(says) : new DrawingOverrun(says);
  };
  const parts: Uint8Array[] = [];
  let length = 0;
  const hear = (bytes: Uint8Array) => {
    let at = 0;
    for (; at < bytes.length && signs.length; at++) {
      const sign = signs.shift();
      if (bytes[at] !== sign) {
        fail(new Error("The process that draws makes no sense"));
        return;
      }
      if (sign === READY) {
        clearTimeout(limit);
        ready.resolve(true);
      } else allow(DRAWING_LIMIT_MS, () => new DrawingOverrun());
    }
    length += bytes.length - at;
    if (length > MAX_THUMBNAIL_BYTES) fail(broken("says too much"));
    else parts.push(bytes.subarray(at));
  };
  stdout.on("data", hear);
  // Why it does not get as far as drawing is worth telling. After that a file
  // may have it say anything, which is read and forgotten.
  let complaint = "";
  stderr.on("data", (bytes: Uint8Array) => {
    if (signs.length)
      complaint = (complaint + new TextDecoder().decode(bytes)).slice(0, MAX_COMPLAINT);
  });
  // It may end before it has read everything.
  stdin.on("error", () => {});
  child.once("close", (code) => {
    gone.resolve(true);
    const drawn = new Uint8Array(Buffer.concat(parts));
    if (code !== 0 || signs.length) fail(broken(`ended (${String(code)}) ${complaint}`.trim()));
    else if (length && !isJpeg(drawn)) fail(broken("gives no picture"));
    else {
      clearTimeout(limit);
      picture.resolve(length ? drawn : null);
    }
    ended();
  });
  return {
    ready: ready.promise,
    draw(question, bytes) {
      allow(START_LIMIT_MS, late);
      stdin.write(`${JSON.stringify(question)}\n`);
      stdin.end(bytes);
      return picture.promise;
    },
    end() {
      fail(new Error("The process that draws was ended"));
    },
  };
}

/** Draws with the program `command` starts (`yore-netd draw`). `source` is for
 *  useThumbnailMaker: it says that nobody draws while it is known that no such
 *  process can be started here. */
export function createPictureMaker(
  command: readonly string[],
  open: typeof openBareSandbox = openBareSandbox,
  now = () => performance.now(),
  isShort: () => boolean = isShortOfMemory,
): { readonly source: () => ThumbnailSource; dispose(): void } {
  const drawers = new Set<Drawer>();
  let next: Drawer | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let isOver = false;
  let works = false;
  let failedAt = -Infinity;

  const start = (): Drawer => {
    if (isOver) throw new Error("yore-netd is ending");
    let drawer: Drawer | null = null;
    const started = startDrawer(command, open, isShort, () => {
      // (None, when it could not even be started.)
      if (!drawer) return;
      drawers.delete(drawer);
      if (next === drawer) next = null;
    });
    drawer = started;
    drawers.add(started);
    return started;
  };
  const startAhead = () => {
    clearTimeout(idle);
    if (isOver) return;
    try {
      next ??= start();
      idle = setTimeout(() => {
        const unused = next;
        next = null;
        unused?.end();
      }, IDLE_MS);
    } catch (error) {
      console.warn("[yore-netd] no next process that draws:", String(error));
    }
  };

  const make: ThumbnailMaker = async (file, px) => {
    const asked = await readAskedFile(file, file.path);
    // A film of somebody else's is not decoded for an icon.
    if (!asked || asked.kind === "video") return null;
    const { kind } = asked;
    const bytes = new Uint8Array(await asked.bytes.arrayBuffer());
    let drawer: Drawer;
    try {
      drawer = next ?? start();
      next = null;
      await drawer.ready;
      works = true;
    } catch (error) {
      if (!works && !isOver) {
        failedAt = now();
        console.warn("[yore-netd] neighbors get no pictures of files:", String(error));
      }
      throw error;
    }
    const page = kind === "text" && asked.page === true;
    const picture = drawer.draw({ kind, page, px }, bytes);
    startAhead();
    return picture;
  };
  return {
    source: () => (!works && now() - failedAt < RETRY_MS ? "none" : make),
    dispose() {
      isOver = true;
      clearTimeout(idle);
      for (const drawer of drawers) drawer.end();
    },
  };
}
