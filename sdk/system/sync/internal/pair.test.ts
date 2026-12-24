// Two desktops that keep one folder in step: two real engines, each in a
// process of its own over real files. The test is the network between them.
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { temporaryFor } from "../../../platform/native/real-file-move.ts";
import { EXCHANGED, isExchanged } from "../../../platform/real-files.ts";
import type { SyncEntry } from "./protocol.ts";
import { stopWords } from "./stop-words.ts";
import type { ShareRecord } from "./store.ts";
import type { statusProp } from "./status.ts";

const PEER = new URL("./pair-peer.fixture.mjs", import.meta.url).pathname;
/** Nothing under way for this long: both have come to rest. Only what a disk
 *  reports late is left to the clock. */
const QUIET_MS = 450;
/** The second look at a deletion: as the fixture has it, and not by itself. */
const SOON = { deletionConfirmMs: 250 };
const NOT_YET = { deletionConfirmMs: 60_000 };
const DAY_MS = 24 * 60 * 60_000;

interface Said {
  id?: number;
  value?: unknown;
  error?: string;
  ready?: boolean;
  room?: "joined" | "left";
  wire?: string;
  payload?: Record<string, unknown>;
  bytes?: Uint8Array;
}

class Desktop {
  readonly root: string;
  inRoom = false;
  /** What each wire message looks like to the other end; null: lost. */
  outgoing: (kind: string, payload: Record<string, unknown>) => Record<string, unknown> | null = (
    _kind,
    payload,
  ) => payload;
  readonly sent: { kind: string; payload: Record<string, unknown> }[] = [];
  readonly #child: Bun.Subprocess<"ignore", "pipe", "pipe">;
  readonly #waiting = new Map<number, (said: Said) => void>();
  #next = 1;
  readonly ready: Promise<void>;

  constructor(
    readonly name: string,
    readonly key: string,
    readonly home: string,
    private readonly pair: Pair,
    folds: boolean,
  ) {
    this.root = join(home, "Family");
    let isReady = () => {};
    this.ready = new Promise((resolve) => {
      isReady = resolve;
    });
    this.#child = Bun.spawn([process.execPath, PEER, home, name, key, folds ? "folds" : ""], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      serialization: "advanced",
      ipc: (said: Said) => {
        if (said.ready) isReady();
        if (said.room) this.inRoom = said.room === "joined";
        if (said.id) {
          this.#waiting.get(said.id)?.(said);
          this.#waiting.delete(said.id);
        }
        if (said.wire && said.payload) {
          this.sent.push({ kind: said.wire, payload: said.payload });
          this.pair.carry(this, said.wire, said.payload, said.bytes);
        }
      },
    });
  }

  async ask<T = unknown>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    const id = this.#next++;
    const answer = new Promise<Said>((resolve) => this.#waiting.set(id, resolve));
    this.#child.send({ id, command, args });
    const said = await answer;
    if (said.error) throw new Error(`${this.name}: ${said.error}`);
    return said.value as T;
  }

  /** Writes a file as its user does, and lets sync hear of it. */
  async write(path: string, text: string): Promise<void> {
    await mkdir(dirname(join(this.root, path)), { recursive: true });
    await writeFile(join(this.root, path), text);
    await this.ask("changed", { paths: [path] });
  }

  async remove(path: string): Promise<void> {
    await rm(join(this.root, path), { recursive: true });
    await this.ask("changed", { paths: [path] });
  }

  /** Takes files away, or tells of it, as one deletion however long it takes:
   *  sync looks the second time when `work` is done. */
  async asOneDeletion(work: () => Promise<void>): Promise<void> {
    await this.ask("times", { times: NOT_YET });
    await work();
    await this.ask("looked");
    await this.ask("times", { times: SOON });
    await this.ask("lookAgain");
  }

  /** Every file in the folder and its text, but the ones Yore hides there. */
  async files(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const names = await readdir(this.root, { recursive: true, withFileTypes: true });
    for (const each of names) {
      const path = join(each.parentPath, each.name);
      if (each.isFile() && !each.name.startsWith(".yore-write-"))
        out[path.slice(this.root.length + 1)] = await readFile(path, "utf8");
    }
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
  }

  share(): Promise<ShareRecord> {
    return this.ask<ShareRecord>("share");
  }

  status(): Promise<ReturnType<typeof statusProp.get>> {
    return this.ask("status");
  }

  async end(): Promise<void> {
    this.#child.kill();
    await this.#child.exited;
  }
}

class Pair {
  connected = false;
  /** What one said and the other has not done with yet. */
  readonly #onTheWay = new Set<Promise<void>>();
  #carried = 0;
  readonly a: Desktop;
  readonly b: Desktop;

  constructor(
    readonly folder: string,
    laptop = "Laptop",
    folds = false,
  ) {
    this.a = new Desktop("Desk", "a", join(folder, "desk"), this, folds);
    this.b = new Desktop(laptop, "b", join(folder, "laptop"), this, folds);
  }

  carry(from: Desktop, kind: string, payload: Record<string, unknown>, bytes?: Uint8Array): void {
    const to = from === this.a ? this.b : this.a;
    if (!this.connected || !to.inRoom) return;
    const shown = from.outgoing(kind, payload);
    if (!shown) return;
    this.#carried++;
    const done = to.ask("wire", { kind, payload: shown, bytes }).then(
      () => {},
      (error: unknown) => {
        console.error(error);
      },
    );
    this.#onTheWay.add(done);
    void done.then(() => this.#onTheWay.delete(done));
  }

  /** The two find each other. */
  async connect(): Promise<void> {
    if (!this.a.inRoom || !this.b.inRoom) return;
    this.connected = true;
    const [a, b] = await Promise.all([this.a.ask("hello"), this.b.ask("hello")]);
    await Promise.all([this.a.ask("meet", { hello: b }), this.b.ask("meet", { hello: a })]);
    await this.rest();
  }

  async part(): Promise<void> {
    this.connected = false;
    await Promise.all([this.a.ask("lost"), this.b.ask("lost")]);
  }

  /** Both have nothing more to do or to say. */
  async rest(): Promise<void> {
    let quietSince = Date.now();
    let carried = this.#carried;
    while (Date.now() - quietSince < QUIET_MS) {
      await Bun.sleep(20);
      while (this.#onTheWay.size) await Promise.all(this.#onTheWay);
      const idle = await Promise.all([this.a.ask("idle"), this.b.ask("idle")]);
      // What one says comes here before it says that it is idle.
      if (idle.every(Boolean) && !this.#onTheWay.size && carried === this.#carried) continue;
      carried = this.#carried;
      quietSince = Date.now();
    }
  }
}

const pairs: Pair[] = [];
afterEach(async () => {
  for (const pair of pairs.splice(0)) {
    const { a, b, folder } = pair;
    pair.connected = false;
    await Promise.all([a.end(), b.end()]);
    await rm(folder, { recursive: true, force: true });
  }
});

/** Two desktops with the same files, connected and at rest. */
async function together(
  files: Record<string, string>,
  { role, laptop, folds }: { role?: "read-only"; laptop?: string; folds?: boolean } = {},
): Promise<Pair> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "yore-sync-pair-")));
  const pair = new Pair(folder, laptop, folds);
  pairs.push(pair);
  const { a, b } = pair;
  await Promise.all([a.ready, b.ready]);
  await Promise.all([a.ask("create"), b.ask("create", { role })]);
  for (const [path, text] of Object.entries(files)) await a.write(path, text);
  await Promise.all([a.ask("start"), b.ask("start")]);
  await pair.connect();
  expect(await b.files()).toEqual(files);
  return pair;
}

const letter = { "Letter.txt": "Dear all" };
const LIMIT = 30_000;

/** `count` files in a folder, by path. */
function many(count: number): Record<string, string> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, n) => [
      `f${String(n).padStart(2, "0")}.txt`,
      `file ${String(n)}`,
    ]),
  );
}

/** What a Yore that does not count versions sends. */
function older(_kind: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(payload.entries)) return payload;
  const entries = payload.entries.map((entry: SyncEntry) => {
    const { rev: _, past: __, ...rest } = entry;
    return rest;
  });
  return { ...payload, entries };
}

/** A message of the other desktop's that says `entries`. */
function told(share: ShareRecord, entries: object[]): Record<string, unknown> {
  const vectorClock = { b: 9 };
  return { v: 2, shareId: share.roomId, pubkey: "b", sig: "", vectorClock, entries };
}

async function until(reached: () => boolean): Promise<void> {
  while (!reached()) await Bun.sleep(20);
}

async function stopOf(desktop: Desktop) {
  return (await desktop.status()).shares[0]?.stopped;
}

test(
  "a change, a new file and a deletion go to the other desktop",
  async () => {
    const pair = await together({ ...letter, "old.txt": "old" });
    const { a, b } = pair;
    await a.write("Letter.txt", "Dear all, hello");
    await a.write("Trip/plan.txt", "plan");
    await a.remove("old.txt");
    await pair.rest();
    const files = { "Letter.txt": "Dear all, hello", "Trip/plan.txt": "plan" };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
    // What came is not told again as if it had been made here.
    expect(b.sent.filter(({ kind }) => kind === "chg")).toEqual([]);
  },
  LIMIT,
);

test(
  "a desktop that was away does not bring back the older file",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    await pair.part();
    await a.write("Letter.txt", "Dear all, newer");
    await pair.rest();
    await pair.connect();
    const files = { "Letter.txt": "Dear all, newer" };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "a desktop that was away does not bring back a deleted file",
  async () => {
    const pair = await together({ ...letter, "old.txt": "old" });
    const { a, b } = pair;
    await pair.part();
    await a.remove("old.txt");
    await pair.rest();
    await pair.connect();
    expect([await a.files(), await b.files()]).toEqual([letter, letter]);
  },
  LIMIT,
);

test(
  "two changes made apart both stay, the same on both desktops, and only once",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    await pair.part();
    await a.write("Letter.txt", "from the desk");
    await Bun.sleep(20);
    await b.write("Letter.txt", "from the laptop");
    await pair.rest();
    await pair.connect();
    const files = {
      "Letter (from Desk).txt": "from the desk",
      "Letter.txt": "from the laptop",
    };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
    await pair.part();
    await pair.connect();
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "a link that has the name of the copy leaves the next name to it",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    await pair.part();
    const link = join(b.root, "Letter (from Desk).txt");
    await symlink("none.txt", link);
    await a.write("Letter.txt", "from the desk");
    await Bun.sleep(20);
    await b.write("Letter.txt", "from the laptop");
    await pair.rest();
    await pair.connect();
    expect(await b.files()).toEqual({
      "Letter (from Desk 2).txt": "from the desk",
      "Letter.txt": "from the laptop",
    });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await lstat(join(b.root, "none.txt")).catch(() => null)).toBeNull();
  },
  LIMIT,
);

test(
  "what a program saves while the other's version takes its place stays beside it",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    const others = { what: "write", end: "Family/Letter.txt", path: "Letter.txt" };
    await b.ask("meanwhile", { others: { ...others, text: "from the laptop" } });
    await a.write("Letter.txt", "from the desk");
    await pair.rest();
    const files = await b.files();
    expect(Object.values(files).sort()).toEqual(["from the desk", "from the laptop"]);
    expect(Object.keys(files)).toContain("Letter.txt");
    expect(await a.files()).toEqual(files);
    expect((await b.status()).shares[0]?.problems).toEqual([]);
  },
  LIMIT,
);

test(
  "what Yore was stopped with in that moment has a name again at the next start",
  async () => {
    for (const role of [undefined, "read-only"] as const) {
      const pair = await together({ ...letter, "Trip/plan.txt": "plan" }, { role });
      const { a, b } = pair;
      await b.ask("stop");
      await pair.part();
      const left = (path: string) => temporaryFor(join(b.root, path), EXCHANGED);
      // A save, and the version that was in step.
      await writeFile(left("Trip/plan.txt"), "saved here in that moment");
      await writeFile(left("Trip/plan.txt"), "plan");
      if (!role) {
        // One that is there already.
        await writeFile(join(b.root, "Letter.txt"), "Dear all, hello");
        await writeFile(left("Letter.txt"), "Dear all, hello");
      }
      // Of a long name only the end is kept.
      const long = `Trip/${"a very long name ".repeat(9)}.txt`;
      await writeFile(join(b.root, long), "long");
      await writeFile(left(long), "long");
      // One that was not whole yet is nobody's.
      await writeFile(temporaryFor(join(b.root, "Letter.txt")), "from the");
      await b.ask("start");
      await pair.connect();
      await pair.rest();
      const copy = "Trip/plan (from Laptop).txt";
      const files = await b.files();
      expect(files).toEqual({
        ...letter,
        ...(role ? {} : { "Letter.txt": "Dear all, hello" }),
        "Trip/plan.txt": "plan",
        [copy]: "saved here in that moment",
        [long]: "long",
      });
      const names = await readdir(b.root, { recursive: true });
      expect(names.filter((name) => isExchanged(basename(name)))).toEqual([]);
      expect((await b.status()).conflicts.map(({ path }) => path)).toEqual([copy]);
      if (!role) expect(await a.files()).toEqual(files);
    }
  },
  LIMIT,
);

test(
  "a file that is new here does not take the place of one that is saved then",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    const others = { what: "write", end: "Family/Trip/plan.txt", path: "Trip/plan.txt" };
    await b.ask("meanwhile", { others: { ...others, text: "from the laptop" } });
    await a.write("Trip/plan.txt", "from the desk");
    await pair.rest();
    const files = await b.files();
    expect(Object.values(files).sort()).toEqual([
      letter["Letter.txt"],
      "from the desk",
      "from the laptop",
    ]);
    expect(await a.files()).toEqual(files);
  },
  LIMIT,
);

test(
  "nothing that comes gets into a folder that a link leads to by then",
  async () => {
    const pair = await together({ ...letter, "Trip/plan.txt": "plan" });
    const { a, b } = pair;
    const elsewhere = join(b.home, "Elsewhere");
    await mkdir(elsewhere);
    await writeFile(join(elsewhere, "plan.txt"), "my own");
    const others = { what: "write", end: "Family/Trip/plan.txt", path: "Trip", to: "Elsewhere" };
    await b.ask("meanwhile", { others });
    await a.write("Trip/plan.txt", "plan, changed");
    await pair.rest();
    expect(await readdir(elsewhere)).toEqual(["plan.txt"]);
    expect(await readFile(join(elsewhere, "plan.txt"), "utf8")).toBe("my own");
    expect(await readFile(join(b.home, "Before", "plan.txt"), "utf8")).toBe("plan");
  },
  LIMIT,
);

test(
  "a file that is saved as it goes to the Trash stays",
  async () => {
    const pair = await together({ ...letter, "old.txt": "old" });
    const { a, b } = pair;
    const others = { what: "trash", end: "Family/old.txt", path: "old.txt", text: "old, and more" };
    await b.ask("meanwhile", { others });
    await a.remove("old.txt");
    await pair.rest();
    const files = { ...letter, "old.txt": "old, and more" };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
    expect((await b.status()).shares[0]?.problems).toEqual([]);
  },
  LIMIT,
);

test(
  "a folder does not take a file along that is saved in it as it goes to the Trash",
  async () => {
    const pair = await together({ ...letter, "Trip/plan.txt": "plan" });
    const { a, b } = pair;
    const others = { what: "trash", end: "Family/Trip", path: "Trip/new.txt", text: "new" };
    await b.ask("meanwhile", { others });
    await a.remove("Trip");
    await pair.rest();
    await b.ask("changed", { paths: ["Trip/new.txt"] });
    await pair.rest();
    const files = { ...letter, "Trip/new.txt": "new" };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "the same change on both is one, and the next one goes on from it",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    await pair.part();
    await a.write("Letter.txt", "the same");
    await b.write("Letter.txt", "the same");
    await pair.rest();
    await pair.connect();
    await b.write("Letter.txt", "the next");
    await pair.rest();
    const files = { "Letter.txt": "the next" };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "a second pair of changes does not take the place of the first copy",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    for (const round of ["one", "two"]) {
      await pair.part();
      await a.write("Letter.txt", `desk ${round}`);
      await Bun.sleep(20);
      await b.write("Letter.txt", `laptop ${round}`);
      await pair.rest();
      await pair.connect();
    }
    const files = {
      "Letter (from Desk 2).txt": "desk two",
      "Letter (from Desk).txt": "desk one",
      "Letter.txt": "laptop two",
    };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "a file changed while its new version is on the way stays",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    b.outgoing = (kind, payload) => {
      if (kind === "need") writeFileSync(join(b.root, "Letter.txt"), "changed meanwhile");
      return payload;
    };
    await a.write("Letter.txt", "from the desk");
    await pair.rest();
    const files = await b.files();
    expect(Object.values(files).sort()).toEqual(["changed meanwhile", "from the desk"]);
    expect(await a.files()).toEqual(files);
  },
  LIMIT,
);

test(
  "a change wins against a deletion",
  async () => {
    const pair = await together({ "Trip/plan.txt": "plan", "Trip/list.txt": "list" });
    const { a, b } = pair;
    await pair.part();
    await b.write("Trip/plan.txt", "a better plan");
    await a.write("other.txt", "other");
    await a.remove("Trip");
    await pair.rest();
    await pair.connect();
    const files = { "Trip/plan.txt": "a better plan", "other.txt": "other" };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "a folder deleted elsewhere stays while it holds a file nobody else knows",
  async () => {
    const pair = await together({ ".syncignore": "own.txt", "Trip/plan.txt": "plan" });
    const { a, b } = pair;
    await b.write("Trip/own.txt", "mine");
    await a.remove("Trip");
    await pair.rest();
    expect(await b.files()).toEqual({ ".syncignore": "own.txt", "Trip/own.txt": "mine" });
  },
  LIMIT,
);

test(
  "a file that is back at the second look was never deleted",
  async () => {
    const pair = await together({ ...letter, "keep.txt": "keep" });
    const { a, b } = pair;
    await a.asOneDeletion(async () => {
      await a.remove("Letter.txt");
      await a.ask("looked");
      // As a program does that saves by taking the old file away first.
      writeFileSync(join(a.root, "Letter.txt"), "Dear all");
    });
    await pair.rest();
    expect(b.sent.concat(a.sent).filter(({ kind }) => kind === "chg")).toEqual([]);
    expect(await b.files()).toEqual({ ...letter, "keep.txt": "keep" });
  },
  LIMIT,
);

test(
  "a file that cannot be read, or whose folder cannot, is named and not deleted",
  async () => {
    const files = { ...letter, "Trip/plan.txt": "plan" };
    const pair = await together(files);
    const { a, b } = pair;
    await a.ask("refuse", { end: "Letter.txt", what: "read" });
    await a.ask("refuse", { end: "/Trip", what: "list" });
    await a.ask("changed", { paths: ["Letter.txt"] });
    await a.ask("stop");
    await pair.part();
    await rm(join(a.root, "Trip/plan.txt"));
    await a.ask("start");
    await pair.connect();
    expect(await b.files()).toEqual(files);
    expect((await a.status()).shares[0]?.problems).toEqual([
      { path: "Trip", why: "unreadable" },
      { path: "Letter.txt", why: "unreadable" },
    ]);
  },
  LIMIT,
);

test(
  "a file the Trash does not take stays, and is not told as deleted",
  async () => {
    const pair = await together({ ...letter, "keep.txt": "keep" });
    const { a, b } = pair;
    await b.ask("refuse", { end: "Letter.txt", what: "trash" });
    await a.remove("Letter.txt");
    await pair.rest();
    expect(await b.files()).toEqual({ ...letter, "keep.txt": "keep" });
    expect((await b.share()).synced["Letter.txt"]?.deleted).toBeUndefined();
    expect((await b.status()).shares[0]?.problems).toEqual([{ path: "Letter.txt", why: "trash" }]);
    expect(await a.files()).toEqual({ "keep.txt": "keep" });
  },
  LIMIT,
);

test(
  "a file over the limit is named",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    await truncate(join(a.root, "Letter.txt"), 64 * 1024 * 1024 + 1);
    await a.ask("changed", { paths: ["Letter.txt"] });
    await pair.rest();
    expect((await a.status()).shares[0]?.problems).toEqual([{ path: "Letter.txt", why: "large" }]);
    expect(await b.files()).toEqual(letter);
  },
  LIMIT,
);

test(
  "a file that was only half written is no file of the folder",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    await a.write(".yore-write-1-1-Letter.txt", "Dea");
    await pair.rest();
    expect(await b.files()).toEqual(letter);
  },
  LIMIT,
);

test(
  "a new way to write a file's name does not delete it",
  async () => {
    const pair = await together({ "letter.txt": "Dear all", "keep.txt": "keep" });
    const { a, b } = pair;
    await rename(join(a.root, "letter.txt"), join(a.root, "Letter.txt"));
    await a.ask("changed", { paths: ["letter.txt", "Letter.txt"] });
    await a.ask("stop");
    await a.ask("start");
    await pair.connect();
    await pair.rest();
    const files = { "Letter.txt": "Dear all", "keep.txt": "keep" };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "an empty folder stops the share, and says nothing until it is answered",
  async () => {
    for (const answer of ["keep", "delete"] as const) {
      const files = { ...letter, "Trip/plan.txt": "plan" };
      const pair = await together(files);
      const { a, b } = pair;
      await a.ask("stop");
      await pair.part();
      for (const name of await readdir(a.root)) await rm(join(a.root, name), { recursive: true });
      await a.ask("start");
      await pair.connect();
      expect(a.inRoom).toBe(false);
      expect(await stopOf(a)).toMatchObject({ why: "empty", files: 2, known: 2 });
      await a.ask("answer", { answer, question: (await stopOf(a))?.question });
      await pair.connect();
      await pair.rest();
      const left = answer === "keep" ? files : {};
      expect([await a.files(), await b.files()]).toEqual([left, left]);
    }
  },
  LIMIT,
);

test(
  "a share goes on by itself when its folder is back",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    const away = join(a.home, "away");
    // Always as soon: how long this takes does not lengthen the next wait.
    await a.ask("times", { times: { stoppedRetryMs: 300, stoppedRetryMaxMs: 300 } });
    await rename(a.root, away);
    await a.ask("changed", { paths: ["Letter.txt"] });
    await until(() => !a.inRoom);
    expect((await stopOf(a))?.why).toBe("gone");
    await rename(away, a.root);
    await until(() => a.inRoom);
    expect(await stopOf(a)).toBeUndefined();
    await pair.part();
    await pair.connect();
    expect([await a.files(), await b.files()]).toEqual([letter, letter]);
  },
  LIMIT,
);

test(
  "files missing from another folder in the share's place are asked for",
  async () => {
    const files = { ...letter, "keep.txt": "keep", "more.txt": "more" };
    const pair = await together(files);
    const { a, b } = pair;
    await a.ask("stop");
    await pair.part();
    await rename(a.root, join(a.home, "away"));
    await mkdir(a.root);
    await writeFile(join(a.root, "keep.txt"), "keep");
    await writeFile(join(a.root, "more.txt"), "more");
    await a.ask("start");
    expect(await stopOf(a)).toMatchObject({ why: "other", files: 1, known: 3 });
    await a.ask("answer", { answer: "keep", question: (await stopOf(a))?.question });
    await pair.connect();
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "on another disk one of two equal files, or a folder, is missing like any other",
  async () => {
    const files = { "a.txt": "same", "b.txt": "same", "keep.txt": "keep" };
    const pair = await together({ ...files, "Trip/plan.txt": "plan" });
    const { a, b } = pair;
    await a.remove("Trip/plan.txt");
    await pair.rest();
    await a.ask("stop");
    await pair.part();
    const synced = (await a.share()).rootId;
    await rename(a.root, join(a.home, "away"));
    await mkdir(join(a.root, "Trip"), { recursive: true });
    await writeFile(join(a.root, "a.txt"), "same");
    await writeFile(join(a.root, "keep.txt"), "keep");
    await a.ask("start");
    const asked = await stopOf(a);
    expect(asked).toMatchObject({ why: "other", files: 1, folders: 0, known: 3 });
    // It is not this share's folder before that is answered.
    expect([(await a.share()).rootId, a.inRoom]).toEqual([synced, false]);
    // The file comes, and now the empty folder goes: a new question.
    await writeFile(join(a.root, "b.txt"), "same");
    await rm(join(a.root, "Trip"), { recursive: true });
    await a.ask("answer", { answer: "keep", question: asked?.question });
    const again = await stopOf(a);
    expect(again).toMatchObject({ why: "other", files: 0, folders: 1 });
    await rm(join(a.root, "b.txt"));
    await a.ask("answer", { answer: "again", question: again?.question });
    const last = await stopOf(a);
    expect(last).toMatchObject({ why: "other", files: 1, folders: 1 });
    await a.ask("answer", { answer: "keep", question: last?.question });
    await pair.connect();
    expect([await a.files(), await b.files()]).toEqual([files, files]);
    for (const { root } of [a, b])
      expect((await stat(join(root, "Trip"))).isDirectory()).toBe(true);
  },
  LIMIT,
);

test(
  "older texts on another disk are no changes, with every file there or not",
  async () => {
    for (const lacks of [false, true]) {
      const files = { "Letter.txt": "first", "keep.txt": "keep" };
      const pair = await together(files);
      const { a, b } = pair;
      await a.write("Letter.txt", "second");
      await pair.rest();
      await b.write("Letter.txt", "third");
      await pair.rest();
      await a.ask("stop");
      await pair.part();
      await rename(a.root, join(a.home, "away"));
      await mkdir(a.root);
      await Bun.sleep(20);
      await writeFile(join(a.root, "Letter.txt"), "first");
      if (!lacks) await writeFile(join(a.root, "keep.txt"), "keep");
      await a.ask("start");
      const asked = await stopOf(a);
      expect(asked?.why).toBe(lacks ? "other" : undefined);
      if (asked) {
        // What was found there is not noted before that is answered.
        expect((await a.share()).synced["Letter.txt"]?.past).toHaveLength(2);
        await a.ask("answer", { answer: "keep", question: asked.question });
      }
      await pair.connect();
      const last = { ...files, "Letter.txt": "third" };
      expect([await a.files(), await b.files()]).toEqual([last, last]);
    }
  },
  LIMIT,
);

test(
  "a file that is wanted back comes back, though another is like it",
  async () => {
    const files: Record<string, string> = { ...many(25), "one.txt": "same", "two.txt": "same" };
    const pair = await together(files);
    const { a, b } = pair;
    await a.ask("stop");
    await pair.part();
    for (const name of Object.keys(files)) if (name !== "two.txt") await rm(join(a.root, name));
    await a.ask("start");
    const asked = await stopOf(a);
    expect(asked).toMatchObject({ why: "many", files: 25, known: 27 });
    await a.ask("answer", { answer: "keep", question: asked?.question });
    await pair.connect();
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "half of the folder gone at once, and twenty files or more, is asked about",
  async () => {
    const files = many(40);
    const pair = await together(files);
    const { a, b } = pair;
    const names = Object.keys(files);
    await a.asOneDeletion(async () => {
      for (const name of names.slice(0, 19)) await rm(join(a.root, name));
      await a.ask("changed", { paths: names.slice(0, 19) });
    });
    await pair.rest();
    expect(await stopOf(a)).toBeUndefined();
    expect(Object.keys(await b.files())).toEqual(names.slice(19));
    await a.write("new.txt", "new");
    await a.asOneDeletion(async () => {
      for (const name of names.slice(19, 39)) await rm(join(a.root, name));
      await a.ask("changed", { paths: names.slice(19, 39) });
    });
    await pair.rest();
    expect(await stopOf(a)).toMatchObject({ why: "many", files: 20, known: 22 });
    expect(Object.keys(await b.files())).toEqual([...names.slice(19), "new.txt"]);
    await a.ask("answer", { answer: "delete", question: (await stopOf(a))?.question });
    await pair.part();
    await pair.connect();
    // The other one was asked already: here nobody asks again.
    expect(await stopOf(b)).toBeUndefined();
    expect(Object.keys(await b.files())).toEqual(["f39.txt", "new.txt"]);
  },
  LIMIT,
);

test(
  "an older Yore gets changes and its own are taken",
  async () => {
    const pair = await together({ ...letter, "old.txt": "old" });
    const { a, b } = pair;
    b.outgoing = older;
    await a.write("Letter.txt", "Dear all, one");
    await pair.rest();
    await b.write("Letter.txt", "Dear all, two");
    await b.remove("old.txt");
    await pair.rest();
    const files = { "Letter.txt": "Dear all, two" };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "an older Yore that was away does not bring back the older file",
  async () => {
    const pair = await together({ ...letter, "old.txt": "old" });
    const { a, b } = pair;
    b.outgoing = older;
    await pair.part();
    await a.write("Letter.txt", "Dear all, newer");
    await a.remove("old.txt");
    await pair.rest();
    await pair.connect();
    const files = { "Letter.txt": "Dear all, newer" };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
  },
  LIMIT,
);

test(
  "an older Yore with an empty folder deletes nothing before the user says so",
  async () => {
    for (const answer of ["keep", "delete"] as const) {
      const pair = await together({ ...letter, "keep.txt": "keep" });
      const { a } = pair;
      const { "Letter.txt": one, "keep.txt": two } = (await a.share()).synced;
      const entries = [one, two].map((entry) => ({
        ...entry,
        deleted: true,
        deletedAt: Date.now(),
        peer: "b",
        seq: 9,
      }));
      await a.ask("wire", {
        kind: "chg",
        payload: older("chg", told(await a.share(), entries)),
      });
      await pair.rest();
      expect(await a.files()).toEqual({ ...letter, "keep.txt": "keep" });
      expect(await stopOf(a)).toMatchObject({ why: "many", files: 2, known: 2, from: "Laptop" });
      await a.ask("answer", { answer, question: (await stopOf(a))?.question });
      expect(await stopOf(a)).toBeUndefined();
      expect(await a.files()).toEqual(answer === "keep" ? { ...letter, "keep.txt": "keep" } : {});
    }
  },
  LIMIT,
);

test(
  "a read-only desktop mirrors, and keeps what was changed there beside it",
  async () => {
    const pair = await together(letter, { role: "read-only" });
    const { a, b } = pair;
    await b.write("Letter.txt", "changed at the reader");
    await a.write("Letter.txt", "Dear all, newer");
    await pair.rest();
    expect(await a.files()).toEqual({ "Letter.txt": "Dear all, newer" });
    expect(await b.files()).toEqual({
      "Letter (from Laptop).txt": "changed at the reader",
      "Letter.txt": "Dear all, newer",
    });
  },
  LIMIT,
);

test(
  "a read-only desktop does not fill the empty place of its folder",
  async () => {
    const pair = await together(letter, { role: "read-only" });
    const { a, b } = pair;
    await b.ask("stop");
    await pair.part();
    await rename(b.root, join(b.home, "away"));
    await mkdir(b.root);
    await b.ask("start");
    expect(await stopOf(b)).toMatchObject({ why: "other", files: 1, known: 1 });
    expect(await b.files()).toEqual({});
    await b.ask("answer", { answer: "keep", question: (await stopOf(b))?.question });
    await pair.connect();
    expect([await a.files(), await b.files()]).toEqual([letter, letter]);
  },
  LIMIT,
);

test(
  "a deletion of a file does not take the folder that is there now",
  async () => {
    const pair = await together({ thing: "a file", "keep.txt": "keep" });
    const { a, b } = pair;
    await pair.part();
    await rm(join(b.root, "thing"));
    await b.write("thing/own.txt", "in a folder");
    await a.remove("thing");
    await pair.rest();
    await pair.connect();
    const files = { "keep.txt": "keep", "thing/own.txt": "in a folder" };
    expect([await a.files(), await b.files()]).toEqual([files, files]);
    expect(await readdir(join(b.home, ".Trash")).catch(() => [])).toEqual([]);
  },
  LIMIT,
);

test(
  "a deletion of another kind than what is here deletes nothing",
  async () => {
    const pair = await together({ "Trip/plan.txt": "plan", "keep.txt": "keep" });
    const { a } = pair;
    const { Trip: folder, "keep.txt": file } = (await a.share()).synced;
    // As if each had been the other once: both name what is here.
    const wrong = [
      { ...folder, type: "file", hash: "0", past: ["folder"] },
      { ...file, type: "folder", hash: "", past: [file?.hash] },
    ].map((entry) => ({ ...entry, deleted: true, rev: 9, peer: "b", seq: 9 }));
    await a.ask("wire", { kind: "chg", payload: told(await a.share(), wrong) });
    await pair.rest();
    expect(await a.files()).toEqual({ "Trip/plan.txt": "plan", "keep.txt": "keep" });
    expect(await readdir(join(a.home, ".Trash")).catch(() => [])).toEqual([]);
  },
  LIMIT,
);

test(
  "a copy finds a free name however long the computer's is",
  async () => {
    const pair = await together(letter, { laptop: "L".repeat(60) });
    const { a, b } = pair;
    for (const round of ["one", "two", "three"]) {
      await pair.part();
      await b.write("Letter.txt", `laptop ${round}`);
      await Bun.sleep(20);
      await a.write("Letter.txt", `desk ${round}`);
      await pair.rest();
      await pair.connect();
    }
    const files = await a.files();
    expect(Object.values(files).sort()).toEqual([
      "desk three",
      "laptop one",
      "laptop three",
      "laptop two",
    ]);
    expect(await b.files()).toEqual(files);
  },
  LIMIT,
);

test(
  "when the copy's place cannot be read, that file waits and the others go on",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    await pair.part();
    await a.write("Letter (from Desk).txt", "something else");
    await a.write("Letter.txt", "from the desk");
    await Bun.sleep(20);
    await b.write("Letter.txt", "from the laptop");
    await b.write("other.txt", "other");
    await pair.rest();
    await a.ask("refuse", { end: "Letter (from Desk).txt", what: "read" });
    // The laptop keeps the desk's version beside its own, and says so: not heard here.
    b.outgoing = (kind, payload) => (kind === "chg" ? null : payload);
    await pair.connect();
    const files = await a.files();
    expect(files["Letter.txt"]).toBe("from the desk");
    expect(files["other.txt"]).toBe("other");
    expect((await a.status()).shares[0]?.problems).toContainEqual({
      path: "Letter.txt",
      why: "write",
    });
  },
  LIMIT,
);

test(
  "an answer covers what was asked, and no file that went since",
  async () => {
    const files = many(40);
    const pair = await together(files);
    const { a, b } = pair;
    const names = Object.keys(files);
    await a.ask("stop");
    await pair.part();
    for (const name of names.slice(0, 20)) await rm(join(a.root, name));
    await a.ask("start");
    const asked = await stopOf(a);
    expect(asked).toMatchObject({ why: "many", files: 20 });
    await rm(join(a.root, "f20.txt"));
    await a.ask("answer", { answer: "delete", question: asked?.question });
    const again = await stopOf(a);
    expect(again).toMatchObject({ why: "many", files: 21 });
    expect(again?.question).not.toBe(asked?.question);
    // An answer to the first question is none to the second.
    await a.ask("answer", { answer: "delete", question: asked?.question });
    expect(await stopOf(a)).toEqual(again);
    expect(a.inRoom).toBe(false);
    // What is back in the meantime is not deleted.
    await writeFile(join(a.root, "f00.txt"), "file 0");
    await a.ask("answer", { answer: "delete", question: again?.question });
    await pair.connect();
    const left = ["f00.txt", ...names.slice(21)];
    expect([Object.keys(await a.files()), Object.keys(await b.files())]).toEqual([left, left]);
  },
  LIMIT,
);

test(
  "an answer does not reach another folder in the same place",
  async () => {
    const pair = await together({ ...letter, "keep.txt": "keep" });
    const { a, b } = pair;
    await a.ask("stop");
    await pair.part();
    await rm(join(a.root, "Letter.txt"));
    await rm(join(a.root, "keep.txt"));
    await a.ask("start");
    const asked = await stopOf(a);
    expect(asked?.why).toBe("empty");
    await rename(a.root, join(a.home, "away"));
    await mkdir(a.root);
    await a.ask("answer", { answer: "delete", question: asked?.question });
    const again = await stopOf(a);
    expect(again?.why).toBe("other");
    // Another folder is never a deletion, whatever is said.
    await a.ask("answer", { answer: "delete", question: again?.question });
    expect((await stopOf(a))?.why).toBe("other");
    expect(a.inRoom).toBe(false);
    expect(await b.files()).toEqual({ ...letter, "keep.txt": "keep" });
  },
  LIMIT,
);

test(
  "a folder that was only given another name is not asked about",
  async () => {
    const files = Object.fromEntries(
      Object.entries(many(24)).map(([name, text]) => [`Trip/${name}`, text]),
    );
    const pair = await together(files);
    const { a, b } = pair;
    await rename(join(a.root, "Trip"), join(a.root, "Journey"));
    await a.ask("changed", { paths: ["Trip", "Journey"] });
    await pair.rest();
    expect(await stopOf(a)).toBeUndefined();
    const renamed = await a.files();
    expect(Object.keys(renamed)).toHaveLength(24);
    expect(Object.keys(renamed)[0]).toBe("Journey/f00.txt");
    expect(await b.files()).toEqual(renamed);
  },
  LIMIT,
);

test(
  "an older Yore that tells its deletions little by little is asked about too",
  async () => {
    const files = many(30);
    const pair = await together(files);
    const { a } = pair;
    const share = await a.share();
    const entries = Object.values(share.synced).map((entry) => {
      const { rev: _, past: __, ...rest } = entry;
      return { ...rest, deleted: true, deletedAt: Date.now(), peer: "b", seq: 9 };
    });
    await a.asOneDeletion(async () => {
      for (let from = 0; from < 24; from += 8)
        await a.ask("wire", { kind: "chg", payload: told(share, entries.slice(from, from + 8)) });
    });
    await pair.rest();
    expect(await a.files()).toEqual(files);
    expect(await stopOf(a)).toMatchObject({ why: "many", files: 24, known: 30, from: "Laptop" });
  },
  LIMIT,
);

test.each([
  ["within an hour is counted together, over a restart too", {}, true, 0],
  ["and whose marks are cleared away since, is counted too", {}, true, 31 * DAY_MS],
  ["longer ago is not", { hastyCountMs: 0 }, false, 0],
] as const)(
  "what an older Yore had deleted: %s",
  async (_when, times, asks, ago) => {
    const files = many(30);
    const pair = await together(files);
    const { a, b } = pair;
    const hello = await b.ask("hello");
    // The test speaks for the other one.
    pair.connected = false;
    await a.ask("times", { times });
    const share = await a.share();
    const entries = Object.values(share.synced)
      .map(({ rev: _, past: __, ...rest }) => rest)
      .sort((x, y) => (x.path < y.path ? -1 : 1));
    const names = Object.keys(files);
    for (let part = 0; part < 3; part++) {
      const gone = entries
        .slice(part * 8, part * 8 + 8)
        .map((entry) => ({ ...entry, deletedAt: Date.now() - ago }))
        .map((entry) => ({ ...entry, deleted: true, peer: "b", seq: 9 }));
      if (part === 2) {
        await a.ask("stop");
        await a.ask("start");
        await a.ask("meet", { hello });
        await pair.rest();
        // A mark that is a month old goes by itself.
        if (ago) expect(Object.keys((await a.share()).synced).sort()).toEqual(names.slice(16));
      }
      await a.asOneDeletion(() => a.ask("wire", { kind: "chg", payload: told(share, gone) }));
      await pair.rest();
      const left = part === 2 && asks ? 16 : part * 8 + 8;
      expect(Object.keys(await a.files())).toEqual(names.slice(left));
    }
    const stop = await stopOf(a);
    if (!asks) {
      expect(stop).toBeUndefined();
      return;
    }
    expect(stop).toMatchObject({
      why: "many",
      files: 8,
      known: 14,
      from: "Laptop",
      trashed: 16,
    });
    expect(stop && stopWords(stop).text).toBe(
      "Laptop deleted 8 of 14 files. They are still here. 16 more are in the Trash already.",
    );
    await a.ask("answer", { answer: "keep", question: stop?.question });
    await pair.rest();
    expect(Object.keys(await a.files())).toEqual(names.slice(16));
    // It was asked: the count begins anew.
    expect((await a.share()).hastyTaken).toBeUndefined();
  },
  LIMIT,
);

test(
  "files an older Yore had only just got count, and the question follows what is taken back",
  async () => {
    const pair = await together(many(12));
    const { a, b } = pair;
    b.outgoing = older;
    // They are there for longer than a moment.
    await a.ask("times", { times: { shortLivedMs: 0 } });
    const photos = Array.from({ length: 24 }, (_, n) => `p${String(n).padStart(2, "0")}.jpg`);
    for (const name of photos) await b.write(name, `photo ${name}`);
    await pair.rest();
    for (let part = 0; part < 3; part++) {
      expect(await stopOf(a)).toBeUndefined();
      await b.asOneDeletion(async () => {
        for (const name of photos.slice(part * 8, part * 8 + 8)) await b.remove(name);
      });
      await pair.rest();
    }
    expect(await stopOf(a)).toMatchObject({ why: "many", files: 8, known: 20, trashed: 16 });
    for (const name of photos.slice(0, 2)) await a.write(name, `photo ${name}`);
    await pair.rest();
    expect(await stopOf(a)).toMatchObject({ files: 8, known: 22, trashed: 14 });
  },
  LIMIT,
);

test(
  "a file that is taken back and deleted again counts, and not twice",
  async () => {
    const files = many(30);
    const pair = await together(files);
    const { a, b } = pair;
    b.outgoing = older;
    const some = Object.entries(files).slice(0, 12);
    for (let n = 0; n < 2; n++) {
      await b.asOneDeletion(async () => {
        for (const [name] of some) await b.remove(name);
      });
      await pair.rest();
      expect(await stopOf(a)).toBeUndefined();
      expect(Object.keys(await a.files())).toHaveLength(18);
      expect(Object.keys((await a.share()).hastyTaken ?? {})).toHaveLength(12);
      if (n === 0) for (const [name, text] of some) await a.write(name, text);
      await pair.rest();
    }
    await b.asOneDeletion(async () => {
      for (const [name] of Object.entries(files).slice(12, 20)) await b.remove(name);
    });
    await pair.rest();
    expect(await stopOf(a)).toMatchObject({ why: "many", files: 8, trashed: 12 });
  },
  LIMIT,
);

test.each([
  ["a file that is taken back as old as it was", "Dear all"],
  ["an earlier text that is put back", "Dear all, two"],
])(
  "%s does not go by the deletion told before",
  async (_what, last) => {
    const pair = await together({ ...letter, "Other.txt": "x" });
    const { a, b } = pair;
    let deletion: Record<string, unknown> | undefined;
    b.outgoing = (kind, payload) => {
      const shown = older(kind, payload);
      if (kind === "chg") deletion = shown;
      return shown;
    };
    await a.write("Letter.txt", last);
    await pair.rest();
    await b.asOneDeletion(() => b.remove("Letter.txt"));
    await pair.rest();
    expect(await a.files()).toEqual({ "Other.txt": "x" });
    // It is told of again before Laptop hears that the file is back.
    a.outgoing = () => null;
    await writeFile(join(a.root, "Letter.txt"), "Dear all");
    await utimes(join(a.root, "Letter.txt"), new Date(2020, 0, 1), new Date(2020, 0, 1));
    await a.ask("changed", { paths: ["Letter.txt"] });
    await a.ask("looked");
    await a.ask("wire", { kind: "chg", payload: deletion });
    await pair.rest();
    expect(await a.files()).toEqual({ ...letter, "Other.txt": "x" });
  },
  LIMIT,
);

test(
  "files that an older Yore makes and deletes again at once are not counted together",
  async () => {
    const files = many(12);
    const pair = await together(files);
    const { a, b } = pair;
    b.outgoing = older;
    // Under other names, and under the same once more.
    for (const names of ["a", "b", "b"]) {
      const made = Array.from({ length: 8 }, (_, n) => `${names}${String(n)}.tmp`);
      for (const name of made) await b.write(name, `${name} ${String(Math.random())}`);
      await pair.rest();
      expect(Object.keys(await a.files())).toHaveLength(20);
      await b.asOneDeletion(async () => {
        for (const name of made) await b.remove(name);
      });
      await pair.rest();
      expect(await stopOf(a)).toBeUndefined();
      expect(await a.files()).toEqual(files);
    }
    expect((await a.share()).hastyTaken).toBeUndefined();
  },
  LIMIT,
);

test(
  "an older Yore that knows of a file is not taken to have had it",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    await pair.part();
    await a.write("Letter.txt", "from the desk");
    await b.write("Letter.txt", "from the laptop");
    await pair.rest();
    b.outgoing = older;
    // Its clock has our change: it heard of it, and could not fetch it.
    await b.ask("know", { clock: (await a.share()).vectorClock });
    await pair.connect();
    expect(Object.values(await a.files()).sort()).toEqual(["from the desk", "from the laptop"]);
  },
  LIMIT,
);

test(
  "a file that never comes is not waited for",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    a.outgoing = (kind, payload) => (kind === "chunk" ? null : payload);
    await b.ask("times", { times: { answerMs: 900 } });
    await a.write("Letter.txt", "newer");
    await pair.rest();
    expect((await b.status()).transfers).toEqual([]);
    a.outgoing = (_kind, payload) => payload;
    await b.ask("times", { times: { answerMs: 5_000 } });
    await pair.part();
    await pair.connect();
    expect(await b.files()).toEqual({ "Letter.txt": "newer" });
  },
  LIMIT,
);

/** What `desktop` said about anything called `name`. */
function saidOf(desktop: Desktop, name: string): unknown[] {
  return desktop.sent.filter(({ payload }) => JSON.stringify(payload).includes(name));
}

async function letOutOn(desktop: Desktop) {
  return (await desktop.status()).shares[0]?.letOut;
}

test(
  "what the list here kept back stays when another list takes its place, until the user agrees",
  async () => {
    const list = { ".syncignore": "Private/\n*.key\n" };
    const pair = await together({ ...letter, ...list });
    const { a, b } = pair;
    await b.write("Private/diary.txt", "mine");
    await a.write(".syncignore", "*.key\n");
    await pair.rest();
    expect(saidOf(b, "Private")).toEqual([]);
    expect(await letOutOn(b)).toEqual(["Private/"]);
    // Nor when it is made or changed later, or after a restart.
    await b.write("Private/diary.txt", "mine, longer");
    await pair.part();
    await b.ask("stop");
    await b.ask("start");
    await pair.connect();
    expect(saidOf(b, "Private")).toEqual([]);
    // Agreeing to something else than what stands there is no answer.
    await b.ask("agree", { rules: ["*.key"] });
    await pair.rest();
    expect(saidOf(b, "Private")).toEqual([]);
    await b.ask("agree", { rules: ["Private/"] });
    await pair.rest();
    expect(await letOutOn(b)).toBeUndefined();
    expect((await a.files())["Private/diary.txt"]).toBe("mine, longer");
  },
  LIMIT,
);

test(
  "two lists changed apart both keep back what they did, whichever gets the name",
  async () => {
    const pair = await together({ ...letter, ".syncignore": "*.tmp\n" });
    const { a, b } = pair;
    await pair.part();
    await b.write(".syncignore", "*.tmp\nLaptop/\n");
    await b.write("Laptop/diary.txt", "of the laptop");
    await Bun.sleep(20);
    await a.write(".syncignore", "*.tmp\nDesk/\n");
    await a.write("Desk/diary.txt", "of the desk");
    await pair.rest();
    await pair.connect();
    expect([saidOf(a, "Desk/"), saidOf(b, "Laptop/")]).toEqual([[], []]);
    const lists = (files: Record<string, string>) =>
      Object.entries(files).filter(([path]) => path.startsWith(".syncignore"));
    expect(lists(await a.files())).toEqual(lists(await b.files()));
    expect(await letOutOn(b)).toEqual(["Laptop/"]);
    expect(await letOutOn(a)).toBeUndefined();
  },
  LIMIT,
);

test(
  "a list deleted elsewhere lets nothing out here, and the user's own change does",
  async () => {
    const pair = await together({ ...letter, ".syncignore": "Private/\n" });
    const { a, b } = pair;
    await a.write("Private/desk.txt", "desk");
    await b.write("Private/laptop.txt", "laptop");
    await a.remove(".syncignore");
    await pair.rest();
    expect(await letOutOn(b)).toEqual(["Private/"]);
    expect(saidOf(b, "Private")).toEqual([]);
    // Who deleted it meant it. (It is refused where the list still holds.)
    expect(saidOf(a, "Private/desk.txt")).not.toEqual([]);
    expect((await b.files())["Private/desk.txt"]).toBeUndefined();
  },
  LIMIT,
);

// On a disk to which "Private" and "private" are one name, as a Mac's.
test(
  "a file here is not reached by another spelling of its name",
  async () => {
    const pair = await together({ ...letter, ".syncignore": "private/\n" }, { folds: true });
    const { a, b } = pair;
    await b.write("private/diary.txt", "mine");
    // Sync has not heard of this one yet: by itself the disk would tell it.
    await b.ask("unreported", { paths: ["extra.txt"] });
    await writeFile(join(b.root, "extra.txt"), "of the laptop");
    const entry = { type: "file", size: 4, mtime: 9, hash: "0".repeat(64), peer: "a", seq: 9 };
    const entries = ["Private/diary.txt", "Extra.txt"].map((path) => ({ ...entry, path }));
    const { roomId } = await b.share();
    const from = { v: 2, shareId: roomId, pubkey: "a", sig: "", vectorClock: { a: 9 } };
    await b.ask("wire", { kind: "chg", payload: { ...from, entries } });
    await pair.rest();
    expect([...saidOf(b, "rivate"), ...saidOf(b, "xtra")]).toEqual([]);
    expect((await b.status()).shares[0]?.problems).toEqual([
      { path: "Extra.txt", why: "spelling" },
    ]);
    await b.write("extra.txt", "of the laptop");
    await pair.rest();
    expect((await a.files())["extra.txt"]).toBe("of the laptop");
    expect((await b.status()).shares[0]?.problems).toEqual([]);
  },
  LIMIT,
);

test(
  "nothing behind a link in the folder is written, read or deleted",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    const outside = join(b.home, "Outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret.txt"), "mine");
    await symlink(outside, join(b.root, "linked"));
    await symlink(join(outside, "secret.txt"), join(b.root, "note.txt"));
    await b.ask("changed", { paths: ["linked", "note.txt", "linked/secret.txt"] });
    await pair.rest();
    const untouched = async () => {
      expect(await readdir(outside)).toEqual(["secret.txt"]);
      expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("mine");
      expect((await lstat(join(b.root, "linked"))).isSymbolicLink()).toBe(true);
      expect((await lstat(join(b.root, "note.txt"))).isSymbolicLink()).toBe(true);
      expect([...saidOf(b, "linked"), ...saidOf(b, "note.txt")]).toEqual([]);
    };
    await untouched();
    for (const path of ["linked/secret.txt", "linked/new.txt", "note.txt"])
      await a.write(path, "theirs");
    await pair.rest();
    await untouched();
    expect((await b.status()).shares[0]?.problems).toContainEqual({
      path: "note.txt",
      why: "link",
    });
    // Asked for by name, and by what is in it.
    const { roomId } = await b.share();
    const hash = new Bun.CryptoHasher("sha256").update("mine").digest("hex");
    for (const path of ["linked/secret.txt", "note.txt"])
      await b.ask("wire", {
        kind: "need",
        payload: { v: 2, shareId: roomId, reqId: path, path, hash },
      });
    await pair.rest();
    await untouched();
    await a.remove("linked");
    await a.remove("note.txt");
    await pair.rest();
    await untouched();
  },
  LIMIT,
);

test(
  "a link that leads nowhere is no deletion, and nothing is written where it leads",
  async () => {
    const files = { ...letter, "note.txt": "note", "Trip/plan.txt": "plan" };
    const pair = await together(files);
    const { a, b } = pair;
    await rm(join(b.root, "note.txt"));
    await rm(join(b.root, "Trip"), { recursive: true });
    // To names in the share itself, which nothing has.
    await symlink("none.txt", join(b.root, "note.txt"));
    await symlink("None", join(b.root, "Trip"));
    await b.ask("changed", { paths: ["note.txt", "Trip", "Trip/plan.txt"] });
    await b.ask("lookAgain");
    await pair.rest();
    expect(await a.files()).toEqual(files);
    await a.write("note.txt", "note, changed");
    await a.write("Trip/plan.txt", "plan, changed");
    await a.write("Trip/new.txt", "new");
    await pair.rest();
    expect(await b.files()).toEqual(letter);
    for (const name of ["note.txt", "Trip"])
      expect((await lstat(join(b.root, name))).isSymbolicLink()).toBe(true);
    for (const name of ["none.txt", "None"])
      expect(await lstat(join(b.root, name)).catch(() => null)).toBeNull();
    const { problems } = (await b.status()).shares[0] ?? { problems: [] };
    expect(problems).toContainEqual({ path: "note.txt", why: "link" });
  },
  LIMIT,
);

test(
  "a link that comes in the moment a file is replaced stays, and is not followed",
  async () => {
    const pair = await together({ ...letter, "note.txt": "note" });
    const { a, b } = pair;
    const others = { what: "write", end: "Family/note.txt", path: "note.txt", to: "Family/none" };
    await b.ask("meanwhile", { others });
    await a.write("note.txt", "note, changed");
    await pair.rest();
    expect((await lstat(join(b.root, "note.txt"))).isSymbolicLink()).toBe(true);
    expect(await b.files()).toEqual(letter);
    expect(await readFile(join(b.home, "Before"), "utf8")).toBe("note");
    expect((await a.files())["note.txt"]).toBe("note, changed");
  },
  LIMIT,
);

test(
  "the user's list is not replaced under another spelling of its name",
  async () => {
    const pair = await together({ ...letter, ".syncignore": "Private/\n" }, { folds: true });
    const { b } = pair;
    await b.write("Private/diary.txt", "mine");
    const entry = { type: "file", size: 6, mtime: 9, hash: "0".repeat(64), peer: "a", seq: 9 };
    const { roomId } = await b.share();
    const from = { v: 2, shareId: roomId, pubkey: "a", sig: "", vectorClock: { a: 9 } };
    const entries = [{ ...entry, path: ".SYNCIGNORE" }];
    await b.ask("wire", { kind: "chg", payload: { ...from, entries } });
    await pair.rest();
    // It is not even asked for.
    expect(saidOf(b, "SYNCIGNORE").filter(({ kind }) => kind === "need")).toEqual([]);
    expect((await b.status()).shares[0]?.problems).toEqual([
      { path: ".SYNCIGNORE", why: "spelling" },
    ]);
    expect((await b.files())[".syncignore"]).toBe("Private/\n");
    expect(saidOf(b, "Private")).toEqual([]);
  },
  LIMIT,
);

test(
  "nothing comes that would fill the disk, and it comes once there is room",
  async () => {
    const pair = await together(letter);
    const { a, b } = pair;
    await b.ask("space", { left: 1024 ** 3 });
    await a.write("Letter.txt", "Dear all, hello");
    await a.write("film.txt", "a film");
    await a.remove("Letter.txt");
    await pair.rest();
    // A deletion needs no room.
    expect(await b.files()).toEqual({});
    expect((await b.status()).shares[0]?.problems).toEqual([{ path: "film.txt", why: "full" }]);
    await b.ask("space", {});
    while ((await b.status()).shares[0]?.problems?.length) await Bun.sleep(20);
    await pair.rest();
    expect(await b.files()).toEqual({ "film.txt": "a film" });
    expect((await b.status()).shares[0]?.problems).toEqual([]);
  },
  LIMIT,
);
