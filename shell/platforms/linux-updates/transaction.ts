// One pacman, run for the user: its words read as they come, its questions
// waiting for an answer. It writes to a file and not to us, and it is not of
// our process group: should this process die, it still ends what it began.
import { spawn } from "node:child_process";
import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  followPacman,
  PACMAN_ENVIRONMENT,
  type PacmanReport,
} from "../../../sdk/platform/native/linux/pacman.ts";

const LOOK_MS = 100;

export type Stopped = "refused" | "interrupted";

export interface Transaction {
  read(): PacmanReport;
  /** Bytes of this download that are here. */
  downloaded(): number;
  /** All it has said. */
  text(): string;
  /** False when `question` is not what it waits for. */
  answer(question: number, answer: string): boolean;
  /** Stops it: its question is refused, or it is interrupted. Null once it may
   *  be changing the computer. */
  cancel(): Stopped | null;
  /** Its process; 0 when it could not be started. */
  readonly pid: number;
  /** Its exit status; null when it could not be started, or a signal ended it. */
  readonly ended: Promise<number | null>;
}

/** The size of `package`'s file in `cache`, whole or on its way there. */
function sizeIn(cache: string, name: string): number {
  let most = 0;
  const look = (folder: string) => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries)
      // pacman downloads into a folder of its own, there.
      if (entry.isDirectory() && entry.name.startsWith("download-")) look(join(folder, entry.name));
      else if (entry.name.startsWith(`${name}.pkg.tar`) && !entry.name.includes(".sig"))
        try {
          most = Math.max(most, statSync(join(folder, entry.name)).size);
        } catch {
          // Just moved to its place: the next look finds it.
        }
  };
  look(cache);
  return most;
}

export function startTransaction(options: {
  /** pacman and its arguments. */
  readonly command: readonly [string, ...string[]];
  /** The file it writes to; what was in it is dropped. */
  readonly output: string;
  readonly caches: readonly string[];
  /** The number of the last question there was: an answer to it is to no other. */
  readonly asked?: number;
  changed(): void;
}): Transaction {
  const [program, ...args] = options.command;
  const written = openSync(options.output, "w", 0o600);
  const output = openSync(options.output, "r");
  const child = spawn(program, args, {
    cwd: "/",
    env: { ...PACMAN_ENVIRONMENT },
    detached: true,
    stdio: ["pipe", written, written],
  });
  closeSync(written);
  const { stdin: input } = child;
  const pacman = followPacman(options.asked);
  const decoder = new TextDecoder();
  const chunk = new Uint8Array(65536);
  let text = "";
  let at = 0;
  const look = () => {
    let news = false;
    for (;;) {
      const read = readSync(output, chunk, 0, chunk.length, at);
      if (!read) break;
      at += read;
      const said = decoder.decode(chunk.subarray(0, read), { stream: true });
      text += said;
      pacman.feed(said);
      news = true;
    }
    // A download says nothing while it goes on.
    if (news || pacman.read().phase === "downloading") options.changed();
  };
  const timer = setInterval(look, LOOK_MS);
  // It ended while it was being answered: how it ended says enough.
  input?.on("error", () => {});
  let running = true;
  const ended = new Promise<number | null>((resolve) => {
    const end = (status: number | null) => {
      if (!running) return;
      running = false;
      clearInterval(timer);
      look();
      closeSync(output);
      resolve(status);
    };
    child.once("error", (error) => {
      text += `${String(error)}\n`;
      end(null);
    });
    child.once("close", end);
  });
  return {
    read: pacman.read,
    downloaded: () =>
      pacman
        .read()
        .downloads.reduce(
          (sum, name) => sum + Math.max(...options.caches.map((cache) => sizeIn(cache, name)), 0),
          0,
        ),
    text: () => text,
    answer(question, answer) {
      const asked = pacman.read().question;
      const fits = asked?.kind === "number" ? /^\d{1,4}$/ : /^[yn]$/;
      if (!running || asked?.id !== question || !fits.test(answer)) return false;
      input?.write(`${answer}\n`);
      // Not asked twice: its next words come a moment later.
      pacman.answered(answer);
      options.changed();
      return true;
    },
    cancel() {
      if (!running) return null;
      // What was read last may be old by now.
      look();
      const { question, phase } = pacman.read();
      if (question) {
        // With nobody to answer it says no to itself, puts back its lock, and ends.
        input?.end();
        return "refused";
      }
      if ((phase !== "preparing" && phase !== "downloading") || !child.pid) return null;
      try {
        // Its whole group, as Ctrl+C in a terminal does. It downloads in a
        // process of its own (`DownloadUser`), and hears nothing meanwhile.
        process.kill(-child.pid, "SIGINT");
      } catch {
        // It has just ended.
        return null;
      }
      return "interrupted";
    },
    pid: child.pid ?? 0,
    ended,
  };
}
