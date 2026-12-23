// Two desktops that keep one folder in step: two real engines, each in a
// process of its own over real files. The test is the network between them.
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SyncEntry } from "./protocol.ts";
import type { ShareRecord } from "./store.ts";
import type { statusProp } from "./status.ts";

const PEER = new URL("./pair-peer.fixture.mjs", import.meta.url).pathname;
/** Nothing sent for this long: both have come to rest. */
const QUIET_MS = 450;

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
  ) {
    this.root = join(home, "Family");
    let isReady = () => {};
    this.ready = new Promise((resolve) => {
      isReady = resolve;
    });
    this.#child = Bun.spawn([process.execPath, PEER, home, name, key], {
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

  tell(command: string, args: Record<string, unknown>): void {
    this.#child.send({ command, args });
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
  #last = 0;
  readonly a: Desktop;
  readonly b: Desktop;

  constructor(readonly folder: string) {
    this.a = new Desktop("Desk", "a", join(folder, "desk"), this);
    this.b = new Desktop("Laptop", "b", join(folder, "laptop"), this);
  }

  carry(from: Desktop, kind: string, payload: Record<string, unknown>, bytes?: Uint8Array): void {
    const to = from === this.a ? this.b : this.a;
    if (!this.connected || !to.inRoom) return;
    const shown = from.outgoing(kind, payload);
    if (!shown) return;
    this.#last = Date.now();
    to.tell("wire", { kind, payload: shown, bytes });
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

  /** Both have nothing more to say. */
  async rest(ms = QUIET_MS): Promise<void> {
    this.#last = Date.now();
    while (Date.now() - this.#last < ms) {
      await Bun.sleep(20);
      const idle = await Promise.all([this.a.ask("idle"), this.b.ask("idle")]);
      if (!idle.every(Boolean)) this.#last = Date.now();
    }
  }
}

const pairs: Pair[] = [];
afterEach(async () => {
  for (const { a, b, folder } of pairs.splice(0)) {
    await Promise.all([a.end(), b.end()]);
    await rm(folder, { recursive: true, force: true });
  }
});

/** Two desktops with the same files, connected and at rest. */
async function together(files: Record<string, string>, role?: "read-only"): Promise<Pair> {
  const pair = new Pair(await realpath(await mkdtemp(join(tmpdir(), "yore-sync-pair-"))));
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
    await a.remove("Letter.txt");
    // As a program does that saves by taking the old file away first.
    writeFileSync(join(a.root, "Letter.txt"), "Dear all");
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
      expect(await stopOf(a)).toEqual({ why: "empty", files: 2, known: 2 });
      await a.ask("answer", { answer });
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
    await rename(a.root, away);
    await a.ask("changed", { paths: ["Letter.txt"] });
    await pair.rest();
    expect((await stopOf(a))?.why).toBe("gone");
    expect(a.inRoom).toBe(false);
    await rename(away, a.root);
    await pair.rest(1500);
    expect(await stopOf(a)).toBeUndefined();
    expect(a.inRoom).toBe(true);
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
    expect(await stopOf(a)).toEqual({ why: "other", files: 1, known: 3 });
    await a.ask("answer", { answer: "keep" });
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
    for (const name of names.slice(0, 19)) await rm(join(a.root, name));
    await a.ask("changed", { paths: names.slice(0, 19) });
    await pair.rest();
    expect(await stopOf(a)).toBeUndefined();
    expect(Object.keys(await b.files())).toEqual(names.slice(19));
    await a.write("new.txt", "new");
    for (const name of names.slice(19, 39)) await rm(join(a.root, name));
    await a.ask("changed", { paths: names.slice(19, 39) });
    await pair.rest();
    expect(await stopOf(a)).toEqual({ why: "many", files: 20, known: 22 });
    expect(Object.keys(await b.files())).toEqual([...names.slice(19), "new.txt"]);
    await a.ask("answer", { answer: "delete" });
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
      const payload = {
        v: 2,
        shareId: (await a.share()).roomId,
        pubkey: "b",
        sig: "",
        vectorClock: { b: 9 },
      };
      await a.ask("wire", {
        kind: "chg",
        payload: older("chg", { ...payload, entries }),
      });
      expect(await a.files()).toEqual({ ...letter, "keep.txt": "keep" });
      expect(await stopOf(a)).toEqual({ why: "many", files: 2, known: 2, from: "Laptop" });
      await a.ask("answer", { answer });
      expect(await stopOf(a)).toBeUndefined();
      expect(await a.files()).toEqual(answer === "keep" ? { ...letter, "keep.txt": "keep" } : {});
    }
  },
  LIMIT,
);

test(
  "a read-only desktop mirrors, and keeps what was changed there beside it",
  async () => {
    const pair = await together(letter, "read-only");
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
    const pair = await together(letter, "read-only");
    const { a, b } = pair;
    await b.ask("stop");
    await pair.part();
    await rename(b.root, join(b.home, "away"));
    await mkdir(b.root);
    await b.ask("start");
    expect(await stopOf(b)).toEqual({ why: "other", files: 1, known: 1 });
    expect(await b.files()).toEqual({});
    await b.ask("answer", { answer: "keep" });
    await pair.connect();
    expect([await a.files(), await b.files()]).toEqual([letter, letter]);
  },
  LIMIT,
);
