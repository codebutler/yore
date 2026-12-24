// Keeps the words of the user's files up to date: walks the folder, reads what
// is new or changed, the newest first, and forgets what is gone. It takes at
// most half of one processor, and waits while the computer runs on its battery
// or is busy with something else.
import type { TextIndexState } from "../../../sdk/platform/text-index.ts";
import type { Reader } from "./reader.ts";
import type { SeenFile } from "./walk.ts";
import type { WordsDb } from "./words-db.ts";

const TOLD_EACH_MS = 1000;
const WAITS_MS = 5000;
/** The same on battery, where asking often costs something, too. */
const WAITS_ON_BATTERY_MS = 60_000;
/** So much is written down at once. */
const TOGETHER = 100;
const TOGETHER_MS = 2000;

export interface IndexerOptions {
  readonly db: WordsDb;
  readonly reader: Pick<Reader, "read">;
  readonly walk: () => AsyncIterable<SeenFile>;
  /** Why it should not read now; "" when nothing speaks against it. */
  readonly waits: () => TextIndexState["waits"];
  /** `state` says something new. */
  readonly changed: () => void;
  readonly pause?: (ms: number) => Promise<void>;
}

export interface Indexer {
  state(): Pick<TextIndexState, "files" | "left" | "bytes" | "waits">;
  /** Looks for what changed and reads it; one that is under way does as well. */
  look(): Promise<void>;
  isWorking(): boolean;
  stop(): void;
}

export function createIndexer(options: IndexerOptions): Indexer {
  const { db, reader, walk, waits, changed } = options;
  const pause = options.pause ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  let working: Promise<void> | null = null;
  let isOver = false;
  /** It may have, whenever something was waited for. */
  const hasEnded = () => isOver;
  let left = 0;
  let why: TextIndexState["waits"] = "";
  let files = db.count();
  let told = 0;
  const tell = (now = false) => {
    if (!now && Date.now() - told < TOLD_EACH_MS) return;
    told = Date.now();
    files = db.count();
    changed();
  };
  const allowed = async () => {
    while (!hasEnded()) {
      const is = waits();
      if (is !== why) {
        why = is;
        tell(true);
      }
      if (!is) return;
      await pause(is === "battery" ? WAITS_ON_BATTERY_MS : WAITS_MS);
    }
  };

  async function lookNow(): Promise<void> {
    const known = db.files();
    const toRead: SeenFile[] = [];
    let seen = 0;
    for await (const file of walk()) {
      if (hasEnded()) return;
      const was = known.get(file.path);
      known.delete(file.path);
      if (was?.modified !== file.modified || was.changed !== file.changed || was.size !== file.size)
        toRead.push(file);
      if (++seen % 500 === 0) await pause(0);
    }
    if (hasEnded()) return;
    const gone = [...known.keys()];
    if (gone.length)
      db.together(() => {
        for (const path of gone) db.drop(path);
      });
    if (!toRead.length) {
      if (gone.length) tell(true);
      return;
    }
    toRead.sort((a, b) => b.modified - a.modified);
    left = toRead.length;
    tell(true);
    let ready: [SeenFile, string | null][] = [];
    let since = Date.now();
    const write = () => {
      const all = ready;
      ready = [];
      since = Date.now();
      db.together(() => {
        for (const [file, words] of all) db.put(file.path, file, words);
      });
      left -= all.length;
      tell();
    };
    for (const file of toRead) {
      await allowed();
      const began = Date.now();
      const words = await reader.read(file.path);
      // (Then it may have been the end that cut it short.)
      if (hasEnded()) return;
      ready.push([file, words]);
      if (ready.length >= TOGETHER || Date.now() - since > TOGETHER_MS) write();
      await pause(Math.min(Date.now() - began, 1000));
    }
    if (hasEnded()) return;
    if (ready.length) write();
    left = 0;
    tell(true);
  }
  /** In steps, so that Find still answers in between. */
  async function eraseNow(): Promise<void> {
    if (hasEnded() || !db.hasToErase()) return;
    for (let goesOn = true; goesOn; ) {
      // (Nobody waits for it: the next look goes on with it.)
      if (waits() === "battery") return;
      await allowed();
      if (hasEnded()) return;
      const began = Date.now();
      goesOn = db.erase();
      await pause(Date.now() - began);
      if (hasEnded()) return;
    }
  }
  return {
    state: () => ({ files, left, bytes: db.bytes(), waits: left ? why : "" }),
    look: () =>
      (working ??= lookNow()
        .then(() =>
          // (The files are read. The next look tries it again.)
          eraseNow().catch((error: unknown) => {
            console.error("[yore-search] what is gone is not erased:", String(error));
          }),
        )
        .finally(() => {
          working = null;
          left = 0;
        })),
    isWorking: () => working !== null,
    stop() {
      isOver = true;
    },
  };
}
