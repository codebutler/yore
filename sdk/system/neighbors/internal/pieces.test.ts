// Large files to and from a YoreNet neighbor, end to end and headless: this
// computer's file system over the real source and client, and the neighbor's
// real host over a file system of its own; only the network between them is a
// pair of functions.

import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { property } from "../../bus.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { createNativeSqliteUserFs } from "../../files/internal/backends/native-sqlite-user-fs.ts";
import { createVfsInstance, type BackendFs } from "../../files/internal/vfs-instance.ts";
import { MAX_PART_BYTES } from "./protocol.ts";
import { PIECE_BYTES } from "../../files/internal/piece-writer.ts";

type Json = Record<string, unknown>;
type Hear = (payload: unknown, peer: string) => void;
const ME = "a".repeat(64);
const BOB = "b".repeat(64);

let hostHears: Hear = () => {};
let clientHears: Hear = () => {};
/** What went to the neighbor, and what may be done to it on the way. */
let requests: Json[] = [];
let onRequest: ((request: Json) => Json | null | Promise<Json | null>) | null = null;
const wire = (payload: unknown) => JSON.parse(JSON.stringify(payload)) as Json;
const actions = {
  async sendReq(payload: unknown) {
    const request = wire(payload);
    requests.push(request);
    const answer = await onRequest?.(request);
    if (answer) clientHears({ v: 2, reqId: request["reqId"], ...answer }, "p-bob");
    else hostHears(request, "p-me");
  },
  recvReq: (fn: Hear) => (hostHears = fn),
  sendResp(payload: unknown) {
    clientHears(wire(payload), "p-bob");
    return Promise.resolve();
  },
  recvResp: (fn: Hear) => (clientHears = fn),
  sendEvt: () => Promise.resolve(),
  recvEvt: () => {},
};
const roster = [
  { hostname: "Bob", pubkey: BOB, peerId: "p-bob" },
  { hostname: "Me", pubkey: ME, peerId: "p-me" },
];
/** Who has proven a key on its connection; the host knows itself by "c…". */
let proven: string | null = ME;
/** A proof that is on its way. */
let settled = Promise.resolve(true);
/** The host's Buddy List. */
const buddies = new Map<string, { blocked: boolean }>([[ME, { blocked: false }]]);
const database = { ...(await import("../../database.ts")) };
await mock.module("../../database.ts", () => ({
  ...database,
  programDatabase: () => ({
    get: (_: string, key: string) => Promise.resolve(buddies.get(key) ?? null),
  }),
}));
const leaving = new Set<(peer: string) => void>();
await mock.module("./lobby.ts", () => ({
  getActions: () => actions,
  getRoster: () => roster,
  getUnproven: () => [],
  findPeerByPubkey: () => "p-bob",
  findByPeerId: (peer: string) => roster.find((one) => one.peerId === peer) ?? null,
  provenKey: (peer: string) => (peer === "p-me" ? proven : null),
  whenSettled: () => settled,
  onPeerLeave: (fn: (peer: string) => void) => {
    leaving.add(fn);
    return () => leaving.delete(fn);
  },
}));
let shared = ["/Shared"];
const enabled = property("test.pieces.enabled", true);
await mock.module("../identity.ts", () => ({
  sharedPathsProp: property("test.pieces.shared", shared),
  sharingEnabledProp: enabled,
  getIdentitySync: () => ({ pubkey: "c".repeat(64), hostname: "Somebody" }),
  getSharedPaths: () => Promise.resolve(shared),
  getSharedPathsSync: () => shared,
  getSharingEnabled: () => Promise.resolve(true),
  getSharingEnabledSync: () => false,
}));
await mock.module("./bootstrap.ts", () => ({ ensureNetworkForBrowse: () => {} }));

const host = await import("./host.ts");
const client = await import("./client.ts");
const { yoreNetSource } = await import("./yorenet-source.ts");
const { createNeighborsFs, createNeighborSourceRegistry } = await import("./sources.ts");

let folders: string[] = [];
/** The neighbor's files, and this computer's. */
let theirs: ReturnType<typeof createNativeVfs>;
let mine: ReturnType<typeof createVfsInstance>;
let room = Infinity;
let unbind = () => {};

beforeAll(async () => {
  folders = [
    await mkdtemp(join(tmpdir(), "yore-pieces-theirs-")),
    await mkdtemp(join(tmpdir(), "yore-pieces-mine-")),
  ];
  const [there = "", here = ""] = folders;
  theirs = createNativeVfs({
    rootDirectory: there,
    catalog: [],
    storageEstimate: () => Promise.resolve({ kind: "disk", available: 2 ** 40 }),
  });
  await theirs.init();
  unbind = bindFileSystem(theirs);
  if (!(await theirs.stat("/Home/Shared"))) await theirs.mkdir("/Home/Shared");
  const registry = createNeighborSourceRegistry();
  registry.register(yoreNetSource);
  const neighbors = createNeighborsFs({ registry, invalidate: () => {} });
  mine = createVfsInstance({
    userFs: createNativeSqliteUserFs({ rootDirectory: here }),
    neighbors: neighbors as BackendFs,
    storageEstimate: () => Promise.resolve({ kind: "disk", available: room }),
  });
  await mine.init();
  host.start();
  client.start();
  expect(await neighbors.connect("Bob")).toEqual({ ok: true });
  expect(await neighbors.mountVolume("Bob", "/Shared")).toMatchObject({ ok: true });
});
afterAll(async () => {
  client.stop();
  host.stop();
  unbind();
  await mine.dispose();
  await theirs.dispose();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});
beforeEach(() => {
  requests = [];
  onRequest = null;
  room = Infinity;
  shared = ["/Shared"];
  proven = ME;
});

const AT = "/Neighbors/Bob/Shared";
/** Bytes that are no text. */
const bytesOf = (length: number) =>
  Uint8Array.from({ length }, (_, at) => (at * 31 + (at >> 8)) & 255);
const content = async (files: { readBlob(path: string): Promise<Blob> }, path: string) =>
  new Uint8Array(await (await files.readBlob(path)).arrayBuffer());
const code = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );
const kinds = () => new Set(requests.map((request) => request["kind"]));

const LONG = bytesOf(3 * MAX_PART_BYTES + 77);
const pdf = (bytes: Uint8Array<ArrayBuffer>) => ({
  type: "file",
  blob: new Blob([bytes], { type: "application/pdf" }),
  mime: "application/pdf",
  size: bytes.length,
});

describe("to a neighbor", () => {
  test("a PDF arrives as it is, a small one and a large one", async () => {
    for (const [name, bytes] of [
      ["small.pdf", bytesOf(100_000)],
      ["large.pdf", LONG],
    ] as const) {
      await mine.write(`/Home/${name}`, pdf(bytes));
      const made = await mine.copy(`/Home/${name}`, `${AT}/${name}`);
      expect(made).toMatchObject({ path: `${AT}/${name}`, size: bytes.length });
      expect(await content(theirs, `/Home/Shared/${name}`)).toEqual(bytes);
      expect(await theirs.stat(`/Home/Shared/${name}`)).toMatchObject({
        type: "file",
        mime: "application/pdf",
      });
      expect((await mine.stat(`${AT}/${name}`))?.size).toBe(bytes.length);
    }
  });

  test("a long text stays a text, a long picture a picture", async () => {
    const text = "Zoë wrote this. ".repeat(90_000);
    await mine.write(`${AT}/long.txt`, { type: "note", body: text });
    expect(await theirs.stat("/Home/Shared/long.txt")).toMatchObject({ type: "note", body: text });
    const picture = bytesOf(900_000);
    const body = `data:image/png;base64,${Buffer.from(picture).toString("base64")}`;
    await mine.write(`${AT}/long.png`, { type: "image", body });
    expect(await theirs.stat("/Home/Shared/long.png")).toMatchObject({ type: "image" });
    expect(await content(theirs, "/Home/Shared/long.png")).toEqual(picture);
    // Copied from here, though its record counts the data URL.
    await mine.write("/Home/long.png", { type: "image", body, size: body.length });
    await mine.copy("/Home/long.png", `${AT}/copied.png`);
    expect(await content(theirs, "/Home/Shared/copied.png")).toEqual(picture);
    // And back.
    expect((await mine.read(`${AT}/long.txt`)).body).toBe(text);
    expect(await content(mine, `${AT}/long.png`)).toEqual(picture);
  });

  test("a small text still goes in one request, and its size comes back", async () => {
    await mine.write(`${AT}/a.txt`, { type: "note", body: "Zoë" });
    expect(kinds().has("put")).toBe(false);
    const made = await mine.write(`${AT}/b.txt`, { type: "note", blob: new Blob(["Zoë"]) });
    expect(made.size).toBe(4);
    onRequest = (request) =>
      request["kind"] === "write" ? { ok: true, data: { path: "", size: 3 } } : null;
    const short = mine.write(`${AT}/c.txt`, { type: "note", blob: new Blob(["Zoë"]) });
    expect(await code(short)).toBe("EIO");
  });

  test("a host that has less than was sent has not got the file", async () => {
    await mine.write("/Home/x.pdf", pdf(LONG));
    onRequest = (request) =>
      (request["payload"] as Json | undefined)?.["end"] ? { ok: true, data: { size: 5 } } : null;
    expect(await code(mine.copy("/Home/x.pdf", `${AT}/x.pdf`))).toBe("EIO");
  });

  test("an older host gets nothing, and the error says why", async () => {
    onRequest = (request) => (request["kind"] === "put" ? { ok: false, error: "EINVAL" } : null);
    await mine.write("/Home/old.pdf", pdf(bytesOf(100_000)));
    const long = { type: "note", body: "words ".repeat(300_000) };
    expect(await code(mine.copy("/Home/old.pdf", `${AT}/old.pdf`))).toBe("ENOTSUP");
    expect(await code(mine.write(`${AT}/old.txt`, long))).toBe("ETOOBIG");
    expect(kinds().has("write")).toBe(false);
    expect(await theirs.stat("/Home/Shared/old.pdf")).toBeNull();
  });

  test("a growing file: each write is an answer from there", async () => {
    const file = await mine.openWrite(`${AT}/grows.bin`, { deferPersistence: true });
    expect(await theirs.stat("/Home/Shared/grows.bin")).toMatchObject({ size: 0 });
    await file.write(LONG);
    await file.write(LONG.subarray(0, 10));
    expect((await mine.stat(`${AT}/grows.bin`))?.size).toBe(LONG.length + 10);
    await file.close();
    expect((await theirs.stat("/Home/Shared/grows.bin"))?.size).toBe(LONG.length + 10);
    expect(await code(mine.openWrite(`${AT}/grows.bin`))).toBe("EEXIST");
    const lost = await mine.openWrite(`${AT}/lost.bin`);
    await lost.write(LONG);
    shared = [];
    expect(await code(lost.write(LONG))).toBe("EROFS");
    expect(await code(lost.close())).toBe("EROFS");
    shared = ["/Shared"];
    expect(await theirs.stat("/Home/Shared/lost.bin")).toBeNull();
  });

  test("the way Linux writes one: made empty first, then opened to go on", async () => {
    await mine.write(`${AT}/linux`, { type: "file", blob: new Blob([]), size: 0 });
    const file = await mine.openWrite(`${AT}/linux`, { append: true });
    await file.write(LONG);
    await file.close();
    expect(await content(theirs, "/Home/Shared/linux")).toEqual(LONG);
  });
});

describe("to a neighbor who does not know this computer", () => {
  const MB = 1024 * 1024;
  const names = async () =>
    (await theirs.list("/Home/Shared"))
      .map((entry) => entry.name ?? "")
      .filter((n) => /^s\d/.test(n));

  test("no file over 1 MB, said or not, by a proof and not by a name", async () => {
    await mine.write("/Home/s.bin", pdf(bytesOf(MB + 1)));
    await mine.write("/Home/s1.bin", pdf(bytesOf(MB)));
    // It says who it is, as in the roster, and has not proven it.
    proven = null;
    const why = await mine.copy("/Home/s.bin", `${AT}/s.bin`).catch(String);
    expect(why).toContain("only to people who know you");
    expect(await code(mine.copy("/Home/s.bin", `${AT}/s.bin`))).toBe("EFBIG");
    const grows = await mine.openWrite(`${AT}/s.bin`, { deferPersistence: true });
    await grows.write(bytesOf(MB));
    expect(await code(grows.write(bytesOf(1)))).toBe("EFBIG");
    await grows.close().catch(() => {});
    expect(await theirs.stat("/Home/Shared/s.bin")).toBeNull();
    await mine.copy("/Home/s1.bin", `${AT}/s1.bin`);
    expect((await theirs.stat("/Home/Shared/s1.bin"))?.size).toBe(MB);
    // On the Buddy List and blocked, or on no list.
    proven = ME;
    buddies.set(ME, { blocked: true });
    expect(await code(mine.copy("/Home/s.bin", `${AT}/s.bin`))).toBe("EFBIG");
    buddies.delete(ME);
    expect(await code(mine.copy("/Home/s.bin", `${AT}/s.bin`))).toBe("EFBIG");
    // Another computer of the owner's.
    proven = "c".repeat(64);
    await mine.copy("/Home/s.bin", `${AT}/s.bin`);
    expect((await theirs.stat("/Home/Shared/s.bin"))?.size).toBe(MB + 1);
    buddies.set(ME, { blocked: false });
  });

  test("a proof that is on its way is waited for, and a peer id is no key", async () => {
    await mine.write("/Home/s.bin", pdf(bytesOf(MB + 1)));
    proven = null;
    let settle = (_here: boolean) => {};
    settled = new Promise((resolve) => (settle = resolve));
    const sent = code(mine.copy("/Home/s.bin", `${AT}/s-early.bin`));
    await new Promise((resolve) => setTimeout(resolve, 20));
    proven = ME;
    settle(true);
    expect(await sent).toBe("");
    // Somebody whose connection goes by a key they have not proven may not fill
    // the empty file that its owner has just made.
    await mine.write(`${AT}/s-mine`, { type: "file", blob: new Blob([]), size: 0 });
    const answers: Json[] = [];
    const hears = clientHears;
    clientHears = (answer) => answers.push(answer);
    try {
      const payload = { id: "f".repeat(32), at: 0, bytes: "", size: 1, type: "file" };
      hostHears({ v: 2, reqId: "x", kind: "put", path: "/Shared/s-mine", payload }, ME);
      while (!answers.length) await new Promise((resolve) => setTimeout(resolve, 5));
    } finally {
      clientHears = hears;
    }
    expect(answers).toMatchObject([{ ok: false, error: "EEXIST" }]);
  });

  test("what somebody asked for who left meanwhile is not done", async () => {
    const answers: Json[] = [];
    const hears = clientHears;
    clientHears = (answer) => answers.push(answer);
    settled = Promise.resolve(false);
    try {
      const payload = { id: "e".repeat(32), at: 0, bytes: "", size: 1, type: "file" };
      hostHears({ v: 2, reqId: "gone", kind: "put", path: "/Shared/s-gone", payload }, ME);
      // A list depends on nobody's key, so it does not wait for one.
      hostHears({ v: 2, reqId: "list", kind: "list", path: "/Shared" }, ME);
      while (!answers.length) await new Promise((resolve) => setTimeout(resolve, 5));
    } finally {
      clientHears = hears;
      settled = Promise.resolve(true);
    }
    expect(answers).toMatchObject([{ ok: true, reqId: "list" }]);
    expect(await theirs.stat("/Home/Shared/s-gone")).toBeNull();
  });

  test("a file begun by somebody known ends when they are not any more", async () => {
    const file = await mine.openWrite(`${AT}/was-known.bin`, { deferPersistence: true });
    await file.write(bytesOf(10));
    buddies.set(ME, { blocked: true });
    expect(await code(file.write(bytesOf(10)))).toBe("EACCES");
    await file.close().catch(() => {});
    buddies.set(ME, { blocked: false });
    expect(await theirs.stat("/Home/Shared/was-known.bin")).toBeNull();
  });

  test("100 MB in all, whoever they say they are, until files go or sharing starts anew", async () => {
    enabled.set(false);
    enabled.set(true);
    await mine.write("/Home/one.bin", pdf(bytesOf(MB)));
    proven = null;
    const send = (n: number) => mine.copy("/Home/one.bin", `${AT}/s${String(n)}.bin`);
    let sent = 100;
    // Most of them in one request each, which is quicker; the last one in pieces.
    const body = "x".repeat(MB);
    while (sent < 199) await mine.write(`${AT}/s${String(sent++)}.txt`, { type: "note", body });
    expect(kinds().has("put")).toBe(false);
    await send(sent);
    const me = roster[1];
    if (!me) throw new Error("nobody");
    for (const key of [ME, "d".repeat(64)]) {
      me.pubkey = key;
      expect(await code(send(300))).toBe("ENOSPC");
      const small = mine.write(`${AT}/s300.txt`, { type: "note", body: "small" });
      expect(await code(small)).toBe("ENOSPC");
      const empty = mine.write(`${AT}/s300`, { type: "file", blob: new Blob([]), size: 0 });
      expect(await code(empty)).toBe("ENOSPC");
    }
    me.pubkey = ME;
    expect(await names()).not.toContain("s300.bin");
    // Somebody who is known is not held up by them.
    proven = ME;
    await mine.write(`${AT}/friend.txt`, { type: "note", body: "small" });
    proven = null;
    enabled.set(false);
    enabled.set(true);
    await send(300);
  }, 60_000);
});

describe("from a neighbor", () => {
  test("a large file is copied in parts, with what it is", async () => {
    await theirs.write("/Home/Shared/from.pdf", { ...pdf(LONG), creator: "viewer" });
    const made = await mine.copy(`${AT}/from.pdf`, "/Home/from.pdf");
    expect(made).toMatchObject({ path: "/Home/from.pdf", type: "file", size: LONG.length });
    expect(await content(mine, "/Home/from.pdf")).toEqual(LONG);
    expect(await mine.stat("/Home/from.pdf")).toMatchObject({
      mime: "application/pdf",
      creator: "viewer",
      versioning: true,
    });
    expect(kinds().has("read")).toBe(false);
    // Over a file that is there: it stays that file.
    await mine.write("/Home/over.pdf", { type: "file", body: "old" });
    const { id } = (await mine.stat("/Home/over.pdf")) ?? {};
    await mine.copy(`${AT}/from.pdf`, "/Home/over.pdf");
    expect((await mine.stat("/Home/over.pdf"))?.id).toBe(id ?? "");
    expect(await content(mine, "/Home/over.pdf")).toEqual(LONG);
    const names = (await mine.list("/Home", { hidden: true })).map((entry) => entry.name);
    expect(names.filter((name) => name?.startsWith(".copy-"))).toEqual([]);
  });

  test("a copy says how far it is, and stopped on the way it leaves nothing", async () => {
    // (Longer than two of the pieces a copy is read in, each of which is said.)
    const film = bytesOf(2 * PIECE_BYTES + 77);
    await theirs.write("/Home/Shared/film.bin", pdf(film));
    await mine.write("/Home/mine.bin", pdf(film));
    for (const [from, to] of [
      [`${AT}/film.bin`, "/Home/film.bin"],
      ["/Home/mine.bin", `${AT}/mine.bin`],
    ] as const) {
      const stop = new AbortController();
      const copying = mine.copy(from, to, {
        signal: stop.signal,
        onProgress: ({ done }) => {
          if (done > 0) stop.abort();
        },
      });
      expect(await copying.catch((error: unknown) => error === stop.signal.reason)).toBe(true);
      expect(await mine.stat(to)).toBeNull();
      const said: number[] = [];
      await mine.copy(from, to, { onProgress: ({ done }) => said.push(done) });
      expect(said.length).toBeGreaterThan(2);
      expect(said.at(-1)).toBe(film.length);
    }
    for (const files of [mine, theirs]) {
      const names = (await files.list("/Home", { hidden: true })).map((entry) => entry.name);
      expect(names.filter((name) => name?.startsWith(".copy-"))).toEqual([]);
    }
  });

  test("read whole, or a range of it", async () => {
    await theirs.write("/Home/Shared/range.bin", pdf(LONG));
    expect(await content(mine, `${AT}/range.bin`)).toEqual(LONG);
    requests = [];
    const source = await mine.openReadSource(`${AT}/range.bin`);
    if (source instanceof Blob) throw new Error("read whole");
    expect(source.size).toBe(LONG.length);
    expect(await source.read(300_000, 10)).toEqual(LONG.subarray(300_000, 300_010));
    expect(await source.read(5, 2 * MAX_PART_BYTES)).toEqual(
      LONG.subarray(5, 5 + 2 * MAX_PART_BYTES),
    );
    expect(kinds()).toEqual(new Set(["bytes"]));
  });

  test("a file that changes on the way is no copy, and leaves none", async () => {
    await theirs.write("/Home/Shared/moves.bin", pdf(LONG));
    let parts = 0;
    onRequest = async (request) => {
      if (request["kind"] === "bytes" && ++parts === 2)
        await theirs.write("/Home/Shared/moves.bin", pdf(LONG.slice().reverse()));
      return null;
    };
    expect(await code(mine.copy(`${AT}/moves.bin`, "/Home/moves.bin"))).toBe("ESTALE");
    expect(await mine.stat("/Home/moves.bin")).toBeNull();
    const names = (await mine.list("/Home", { hidden: true })).map((entry) => entry.name);
    expect(names.filter((name) => name?.startsWith(".copy-"))).toEqual([]);
  });

  test("what a host says of a file is held to what came", async () => {
    await theirs.write("/Home/Shared/said.bin", pdf(LONG));
    const parts = { bytes: 0 };
    const says = (change: (data: Json, at: number) => Json) => {
      parts.bytes = 0;
      onRequest = (request) => {
        if (request["kind"] !== "bytes") return null;
        parts.bytes++;
        const { at, count } = request["payload"] as { at: number; count: number };
        const bytes = Buffer.from(LONG.subarray(at, at + count)).toString("base64");
        const data = { bytes, size: LONG.length, modifiedAt: 1 };
        return { ok: true, data: { ...data, ...change(data, at) } };
      };
      return Promise.all([
        code(mine.copy(`${AT}/said.bin`, "/Home/said.bin")),
        code(mine.openReadSource(`${AT}/said.bin`)),
      ]);
    };
    for (const size of [-1, 1.5, 2 ** 60]) {
      expect(await says(() => ({ size }))).toEqual(["EIO", "EIO"]);
      expect(parts.bytes).toBe(2);
    }
    expect(await says(() => ({ size: 2 ** 40 }))).toEqual(["EFBIG", "EFBIG"]);
    // Another size than it had just before: the copy is refused, a reader is not.
    const size = LONG.length + 1;
    expect(await says(() => ({ size }))).toEqual(["ESTALE", ""]);
    expect(parts.bytes).toBe(2);
    // A part that is longer or shorter than what was asked for.
    const more = Buffer.from(bytesOf(MAX_PART_BYTES + 3)).toString("base64");
    for (const bytes of [more, "AAAA"]) {
      expect(await says(() => ({ bytes }))).toEqual(["EIO", "EIO"]);
      expect((await says((_, at) => (at ? { bytes } : {})))[0]).toBe("EIO");
    }
    expect(await mine.stat("/Home/said.bin")).toBeNull();
    const names = (await mine.list("/Home", { hidden: true })).map((entry) => entry.name);
    expect(names.filter((name) => name?.startsWith(".copy-"))).toEqual([]);
  });

  test("no room here: no more is fetched than its first part", async () => {
    await theirs.write("/Home/Shared/big.bin", pdf(LONG));
    room = 1000;
    expect(await code(mine.copy(`${AT}/big.bin`, "/Home/big.bin"))).toBe("ENOSPC");
    expect(requests.filter((request) => request["kind"] === "bytes")).toHaveLength(1);
  });
});

test("a full disk here is an error of the write, not of the close", async () => {
  room = 600_000;
  const file = await mine.openWrite("/Home/full.bin", { deferPersistence: true });
  await file.write(new Uint8Array(300_000));
  expect(await code(file.write(new Uint8Array(400_000)))).toBe("ENOSPC");
  expect(file.size).toBe(300_000);
  await file.write(new Uint8Array(100));
  await file.close();
  expect((await mine.stat("/Home/full.bin"))?.size).toBe(300_100);
});
