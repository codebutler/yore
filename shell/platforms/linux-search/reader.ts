// Files are read in a process of its own (`yore-search read`): a file is a
// stranger's, and one that makes a parser hang or fall costs only that process.
// It gets a path in each line and answers each with a line.
import { spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createInterface } from "node:readline";
import { engineWasmHost } from "../../../sdk/platform/engine-wasm.ts";
import { keepsSecrets } from "../../../sdk/system/files/internal/kept-paths.ts";
import { documentWords } from "../../../sdk/platform/pdfium/document-words.ts";
import { loadPdfium, type Pdfium } from "../../../sdk/platform/pdfium/wasm.ts";
import { fileKind, MOST_DOCUMENT, MOST_PLAIN, wordsOf } from "./words-of.ts";

/** No file takes longer; one that does has no words. */
const LONGEST_MS = 20_000;
/** What a parser takes and never gives back goes with its process. */
const FILES_EACH = 2000;

/** Whether the open `file` is the one at `path`, in the user's folder `home`: a
 *  folder above it may be a link by now, to where nothing is to be read. */
function isAt(file: number, path: string, home: string): boolean {
  let is: string;
  try {
    is = readlinkSync(`/proc/self/fd/${String(file)}`);
  } catch {
    // (No Linux.)
    is = realpathSync(path);
  }
  return path.startsWith(`${home}/`) && is === realpathSync(home) + path.slice(home.length);
}

/** A file's bytes; null for one that is not to be read. It is not waited for
 *  (a pipe), and not another one than was seen (a link). */
export function bytesOf(path: string, home: string): Uint8Array | null {
  const kind = fileKind(path);
  if (kind === "none" || keepsSecrets(path, home)) return null;
  let file: number;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    // Gone, or not ours to read.
    return null;
  }
  try {
    const about = fstatSync(file);
    if (!isAt(file, path, home) || about.dev !== statSync(home).dev) return null;
    if (!about.isFile() || (kind === "document" && about.size > MOST_DOCUMENT)) return null;
    const bytes = new Uint8Array(
      Math.min(about.size, kind === "plain" ? MOST_PLAIN : MOST_DOCUMENT),
    );
    let have = 0;
    while (have < bytes.length) {
      const some = readSync(file, bytes, have, bytes.length - have, have);
      if (!some) break;
      have += some;
    }
    return bytes.subarray(0, have);
  } catch {
    // (A disk's error is the file's alone.)
    return null;
  } finally {
    closeSync(file);
  }
}

/** The other side of `createReader`. */
export async function runReader(home: string): Promise<void> {
  try {
    // When a file takes all the memory, this process goes and not the other.
    writeFileSync("/proc/self/oom_score_adj", "1000");
  } catch {
    // (No Linux.)
  }
  let pdfium: Promise<Pdfium> | null = null;
  const pdf = async (bytes: Uint8Array, most: number) =>
    documentWords(await (pdfium ??= loadPdfium(engineWasmHost, () => {})), bytes, most);
  for await (const line of createInterface({ input: process.stdin })) {
    const path = JSON.parse(line) as string;
    const bytes = bytesOf(path, home);
    let words: string | null = null;
    if (bytes)
      try {
        words = await wordsOf(path, bytes, pdf);
      } catch (error) {
        console.warn(`[yore-search] ${path}:`, String(error));
        // PDFium may be in any state now.
        pdfium = null;
      }
    process.stdout.write(`${JSON.stringify(words)}\n`);
  }
}

export interface Reader {
  /** The words of a file, one after the other; null when it has none. */
  read(path: string): Promise<string | null>;
  close(): void;
}

/** What a reader said; one that a file has broken may say anything. */
function wordsSaid(line: string): string | null {
  try {
    const words: unknown = JSON.parse(line);
    return typeof words === "string" ? words : null;
  } catch {
    return null;
  }
}

export function createReader(program: string, home: string): Reader {
  let child: ChildProcess | null = null;
  let answer: ((words: string | null) => void) | null = null;
  let count = 0;
  let isClosed = false;
  let last: Promise<unknown> = Promise.resolve();
  const stop = () => {
    const was = child;
    child = null;
    was?.kill("SIGKILL");
  };
  const start = (): ChildProcess => {
    const made = spawn(program, ["read"], {
      stdio: ["pipe", "pipe", "inherit"],
      // (Not where the session's bus is, or any password a program was given.)
      env: { HOME: home, PATH: process.env["PATH"], LANG: process.env["LANG"] },
    });
    count = 0;
    const gone = () => {
      if (child !== made) return;
      child = null;
      answer?.(null);
    };
    made.once("error", gone);
    made.once("close", gone);
    made.stdin.on("error", () => {});
    createInterface({ input: made.stdout }).on("line", (line) => {
      if (child === made) answer?.(wordsSaid(line));
    });
    return made;
  };
  const readNow = (path: string) =>
    new Promise<string | null>((resolve) => {
      if (count >= FILES_EACH) stop();
      child ??= start();
      count++;
      const late = setTimeout(() => {
        stop();
        answer?.(null);
      }, LONGEST_MS);
      answer = (words) => {
        answer = null;
        clearTimeout(late);
        resolve(words);
      };
      child.stdin?.write(`${JSON.stringify(path)}\n`);
    });
  return {
    read(path) {
      const reading = last.then(() => (isClosed ? null : readNow(path)));
      last = reading;
      return reading;
    },
    close() {
      isClosed = true;
      stop();
      answer?.(null);
    },
  };
}
