// Files are read in a process of its own (`yore-search read`): a file is a
// stranger's, and one that makes a parser hang or fall costs only that process,
// and one that takes it over finds nothing there. It is shut in (yore-keep): it
// can open no file of the user's, write none and call nobody. So it is given a
// file's name and bytes, not its path, and answers with a line. Both have the
// number of the question, so that no file is ever given the words of another.
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, createReadStream, readSync } from "node:fs";
import { basename } from "node:path";
import type { Writable } from "node:stream";
import { engineWasmHost } from "../../../sdk/platform/engine-wasm.ts";
import { documentWords } from "../../../sdk/platform/pdfium/document-words.ts";
import { loadPdfium, type Pdfium } from "../../../sdk/platform/pdfium/wasm.ts";
import { openToRead, type OpenFile } from "./open-file.ts";
import { MOST_TEXT, wordsOf } from "./words-of.ts";

/** No file takes longer; one that does has no words. */
const LONGEST_MS = 20_000;
/** What a parser takes and never gives back goes with its process. */
const FILES_EACH = 2000;
/** Where the reader is given the files. (Its input tells yore-keep whether the
 *  one that started it lives.) */
const FILES = 3;
/** The most of one piece of what it is given: its length before it, and an empty
 *  one ends a file. */
const PIECE = 256 * 1024;
/** No answer is longer: JSON writes a character in six bytes at most. */
const MOST_ANSWER = MOST_TEXT * 6 + 100;
/** What an answer ends with. (JSON has none in it.) */
const NEW_LINE = 10;

async function* pieces(input: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
  let held = Buffer.alloc(0);
  for await (const some of input) {
    held = Buffer.concat([held, some]);
    while (held.length >= 4) {
      const end = 4 + held.readUInt32LE(0);
      if (held.length < end) break;
      yield held.subarray(4, end);
      held = held.subarray(end);
    }
  }
}

const lineOf = (said: readonly [number, string | null]): string => `${JSON.stringify(said)}\n`;

/** The other side of `createReader`. */
export async function runReader(): Promise<void> {
  const load = () => loadPdfium(engineWasmHost, () => {});
  let pdfium: Pdfium | null = null;
  try {
    pdfium = await load();
  } catch (error) {
    // (Said now: once it has begun, nobody hears it.)
    console.error("[yore-search] no PDF is read:", String(error));
  }
  const pdf = async (bytes: Uint8Array, most: number) =>
    documentWords((pdfium ??= await load()), bytes, most);
  const given = pieces(createReadStream("", { fd: FILES }) as AsyncIterable<Uint8Array>);
  // It runs: whatever goes wrong now is a file's doing.
  process.stdout.write(lineOf([0, null]));
  for (;;) {
    const asked = await given.next();
    if (asked.done) return;
    const [number, name] = JSON.parse(asked.value.toString()) as [number, string];
    const parts: Buffer[] = [];
    for (;;) {
      const part = await given.next();
      if (part.done) return;
      if (!part.value.length) break;
      parts.push(part.value);
    }
    let words: string | null = null;
    try {
      words = await wordsOf(name, Buffer.concat(parts), pdf);
    } catch {
      // (Nobody hears why.) PDFium may be in any state now.
      pdfium = null;
    }
    process.stdout.write(lineOf([number, words]));
  }
}

export interface Reader {
  /** The words of a file, one after the other; null when it has none. Rejects
   *  when nothing can be read here at all. */
  read(path: string): Promise<string | null>;
  /** Rejects when nothing can be read here at all. */
  begin(): Promise<void>;
  close(): void;
}

/** What a reader answers to the question `number`; undefined when it is no
 *  answer to that. (One that a file has broken may say anything.) */
function answerTo(number: number, line: string): string | null | undefined {
  let said: unknown;
  try {
    said = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!Array.isArray(said) || said[0] !== number) return undefined;
  const words: unknown = said[1];
  if (words === null) return null;
  return typeof words === "string" && words.length <= MOST_TEXT ? words : undefined;
}

/** One process that reads. */
interface Process {
  /** Whether it ever ran, or was too slow for it. */
  readonly began: Promise<"yes" | "no" | "late">;
  /** Gives it a file; null, too, when it ended over it. */
  ask(path: string, held: OpenFile): Promise<string | null>;
  /** How many it was given. */
  count(): number;
  hasEnded(): boolean;
  end(): void;
}

function startReader([program = "", ...args]: readonly string[]): Process {
  const child: ChildProcess = spawn(program, args, {
    cwd: "/",
    // Neither where the session's bus is, nor any password a program was given.
    env: {},
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  // (None when there is no such program.)
  const files = child.stdio[FILES] as Writable | null | undefined;
  let waits: { number: number; answer(words: string | null | undefined): void } | null = null;
  let hasBegun = false;
  let isOver = false;
  let isLate = false;
  let count = 0;
  const end = () => {
    if (isOver) return;
    isOver = true;
    child.kill("SIGKILL");
    waits?.answer(undefined);
  };
  /** Undefined when it ends instead. */
  const answer = (number: number) =>
    new Promise<string | null | undefined>((resolve) => {
      if (isOver) {
        resolve(undefined);
        return;
      }
      const late = setTimeout(() => {
        isLate = true;
        end();
      }, LONGEST_MS);
      waits = {
        number,
        answer(words) {
          waits = null;
          clearTimeout(late);
          resolve(words);
        },
      };
    });
  const give = (piece: Uint8Array) =>
    new Promise<void>((done) => {
      if (!files) {
        done();
        return;
      }
      const length = Buffer.alloc(4);
      length.writeUInt32LE(piece.length);
      files.write(Buffer.concat([length, piece]), () => {
        done();
      });
    });
  child.once("error", end);
  child.once("close", end);
  child.stdin?.on("error", () => {});
  files?.on("error", () => {});
  // Why it does not start is worth a line. Later it may say what is in a file.
  child.stderr?.on("data", (said: Buffer) => {
    if (!hasBegun) process.stderr.write(said);
  });
  let heard: Buffer[] = [];
  let length = 0;
  child.stdout?.on("data", (said: Buffer) => {
    for (let from = 0; from < said.length && !isOver; ) {
      const until = said.indexOf(NEW_LINE, from);
      const part = said.subarray(from, until < 0 ? said.length : until);
      heard.push(part);
      length += part.length;
      if (length > MOST_ANSWER) end();
      if (until < 0) return;
      from = until + 1;
      const line = Buffer.concat(heard).toString();
      heard = [];
      length = 0;
      const words = waits ? answerTo(waits.number, line) : undefined;
      // Whatever it says after a wrong one is no answer either.
      if (words === undefined) end();
      else {
        hasBegun = true;
        waits?.answer(words);
      }
    }
  });
  return {
    began: answer(0).then((said) => (said !== undefined ? "yes" : isLate ? "late" : "no")),
    async ask(path, { file, most }) {
      const number = ++count;
      const answered = answer(number);
      /** (One that has ended takes nothing any more.) */
      const send = (piece: Uint8Array) => Promise.race([give(piece), answered]);
      const piece = new Uint8Array(PIECE);
      try {
        await send(Buffer.from(JSON.stringify([number, basename(path)])));
        for (let have = 0; have < most && waits?.number === number; ) {
          const some = readSync(file, piece, 0, Math.min(PIECE, most - have), have);
          if (!some) break;
          have += some;
          await send(piece.subarray(0, some));
        }
        await send(new Uint8Array(0));
      } catch {
        // (A disk's error is the file's alone; but half of it is no file.)
        end();
      }
      return (await answered) ?? null;
    },
    count: () => count,
    hasEnded: () => isOver,
    end,
  };
}

/** Reads the files in `home` with what `command` runs. */
export function createReader(command: readonly string[], home: string): Reader {
  let running: Process | null = null;
  let isClosed = false;
  let last: Promise<unknown> = Promise.resolve();
  /** It may have been, whenever something was waited for. */
  const hasClosed = () => isClosed;
  const ready = async (): Promise<Process | null> => {
    if (running && running.count() >= FILES_EACH) running.end();
    if (!running || running.hasEnded()) running = startReader(command);
    const is = running;
    const began = await is.began;
    if (began === "yes") return is;
    if (hasClosed()) return null;
    throw new Error(
      began === "late"
        ? "The program that reads the files did not start in time. Try again when the computer has less to do."
        : "Yore cannot shut in the program that reads the files here, so it reads none.",
    );
  };
  const readNow = async (path: string): Promise<string | null> => {
    if (hasClosed()) return null;
    const is = await ready();
    const held = is && !hasClosed() ? openToRead(path, home) : null;
    if (!is || !held) return null;
    try {
      return await is.ask(path, held);
    } finally {
      closeSync(held.file);
    }
  };
  return {
    read(path) {
      const reading = last.then(() => readNow(path));
      last = reading.catch(() => {});
      return reading;
    },
    begin() {
      const beginning = last.then(ready).then(() => {});
      last = beginning.catch(() => {});
      return beginning;
    },
    close() {
      isClosed = true;
      running?.end();
    },
  };
}
