// The host and the client as they are, over a transport that carries what
// they send as JSON, with real files and a drawing engine made of numbers.

import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindPixelEncodingHost } from "../../../platform/pixel-encoding.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import {
  bindThumbnailEngine,
  DrawingOverrun,
  NoRoomToDraw,
  type ThumbnailSource,
} from "../../../platform/thumbnails.ts";
import { bytesToBase64 } from "../../../std/internal/base64.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { property } from "../../bus.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import type { ThumbnailAsk } from "../../files/internal/file-thumbnail.ts";
import { mkdir, stat, write } from "../../files.ts";
import { vfsFolder } from "../../files/internal/vfs-folders.ts";

type Json = Record<string, unknown>;
type Hear = (payload: unknown, peer: string) => unknown;

const BOB = "b".repeat(64);
const JPEG = "image/jpeg";
let peer: string | null = "bob-1";
/** Who else the host knows, by connection. */
let others: [peerId: string, pubkey: string][] = [];
let sharing = true;
let shared = ["/Shared"];
/** Requests as they crossed, by path. */
let asked: string[] = [];
/** Answers in place of the host (null: silence), or undefined to let it. */
let instead: ((request: Json) => Json | null | undefined) | null = null;
let hostHears: Hear = () => {};
let clientHears: Hear = () => {};
const leaving = new Set<(peer: string) => void>();
const answered: Json[] = [];
/** Hears the host's answers in place of the client. */
let hearsAnswer: ((answer: Json) => void) | null = null;

/** Which connection each request went to, where its answer comes from. */
const askedOf = new Map<unknown, unknown>();

const actions = {
  sendReq(payload: Json, to: unknown) {
    const request = JSON.parse(JSON.stringify(payload)) as Json;
    askedOf.set(request["reqId"], to);
    if (request["kind"] === "thumbnail") asked.push(String(request["path"]));
    const answer = instead?.(request);
    if (answer === undefined) hostHears(request, "me-1");
    else if (answer) clientHears({ v: 2, reqId: request["reqId"], ...answer }, String(to));
    return Promise.resolve();
  },
  recvReq: (fn: Hear) => (hostHears = fn),
  sendResp(payload: Json) {
    const answer = JSON.parse(JSON.stringify(payload)) as Json;
    answered.push(answer);
    if (hearsAnswer) hearsAnswer(answer);
    else clientHears(answer, String(askedOf.get(answer["reqId"])));
    return Promise.resolve();
  },
  recvResp: (fn: Hear) => (clientHears = fn),
  sendEvt: () => Promise.resolve(),
  recvEvt: () => {},
};
await mock.module("./lobby.ts", () => ({
  getActions: () => actions,
  getRoster: () => [
    ...(peer ? [{ hostname: "Bob", pubkey: BOB, peerId: peer }] : []),
    ...others.map(([peerId, pubkey]) => ({ hostname: pubkey, pubkey, peerId })),
  ],
  findPeerByPubkey: () => peer,
  findByPeerId: (id: string) => (id === peer ? { hostname: "Bob", pubkey: BOB, peerId: id } : null),
  provenKey: (id: string) => new Map(others).get(id) ?? null,
  whenSettled: () => Promise.resolve(true),
  onPeerLeave: (fn: (peer: string) => void) => {
    leaving.add(fn);
    return () => leaving.delete(fn);
  },
}));
const sharedPathsProp = property("test.thumbnails.shared", shared);
const sharingEnabledProp = property("test.thumbnails.enabled", true);
await mock.module("../identity.ts", () => ({
  sharedPathsProp,
  sharingEnabledProp,
  getIdentitySync: () => ({ pubkey: "a".repeat(64), hostname: "Me" }),
  getSharedPaths: () => Promise.resolve(shared),
  getSharingEnabled: () => Promise.resolve(sharing),
}));

/** Whom the host's user keeps a card on. */
let cards = new Set<string>();
await mock.module("../../contacts.ts", () => ({
  load: () => Promise.resolve([]),
  findByPubkey: (pubkey: string) => (cards.has(pubkey) ? { id: pubkey } : null),
}));

const host = await import("./host.ts");
const client = await import("./client.ts");
const maker = await import("./thumbnail-maker.ts");
const { useThumbnailMaker } = await import("./host-thumbnails.ts");
const { pictureIn, offeredSize } = await import("./client-thumbnails.ts");

/** The opening of a JPEG that says it is this large, and filler. */
function jpeg(width: number, height: number, length = 40): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8]);
  bytes.set([height >> 8, height & 255, width >> 8, width & 255, 3], 7);
  bytes.set([0xff, 0xda], 21);
  return bytes;
}
const square = (px: number): CanvasPixels => ({
  width: px,
  height: px,
  data: new Uint8ClampedArray(px * px * 4),
});

let drawn: ThumbnailSource[] = [];
let trusted: boolean[] = [];
let drawing: (() => Promise<unknown>) | null = null;
/** The files whose bytes were asked for, and what holds that up. */
let opened: string[] = [];
let reading: (() => Promise<unknown>) | null = null;
let atOnce = 0;
let most = 0;
let length = 40;
let folder = "";
let home = "";
let vfs: ReturnType<typeof createNativeVfs>;
const undo: (() => void)[] = [];

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "yore-thumbnails-"));
  vfs = createNativeVfs({ rootDirectory: folder, catalog: [] });
  await vfs.init();
  undo.push(
    bindFileSystem({
      ...vfs,
      async openReadSource(path) {
        opened.push(path.slice(home.length));
        await reading?.();
        return vfs.openReadSource(path);
      },
    }),
  );
  home = vfsFolder("home");
  for (const name of ["/Shared", "/Private"])
    if (!(await stat(home + name))) await mkdir(home + name);
  undo.push(
    bindThumbnailEngine({
      movies: true,
      async render(source, px, options) {
        drawn.push(source);
        trusted.push(!options?.untrusted);
        most = Math.max(most, ++atOnce);
        try {
          await drawing?.();
        } finally {
          atOnce--;
        }
        return square(px);
      },
    }),
    bindPixelEncodingHost({
      encodePixels: ({ width, height }, { type }) =>
        Promise.resolve(new Blob([jpeg(width, height, length)], { type })),
    }),
  );
  host.start();
  client.start();
  await maker.start();
});
afterAll(async () => {
  maker.stop();
  client.stop();
  host.stop();
  for (const one of undo.reverse()) one();
  await vfs.dispose();
  await rm(folder, { recursive: true, force: true });
});
let runs = 0;
beforeEach(() => {
  // Another connection each time: what the last test's host could do is gone.
  peer = `bob-${String(++runs)}`;
  others = [];
  cards = new Set([BOB, "Pat", "Quinn", "Robin", "Sam", "Toni"]);
  sharing = true;
  shared = ["/Shared"];
  asked = [];
  answered.length = 0;
  instead = null;
  drawn = [];
  trusted = [];
  drawing = null;
  opened = [];
  reading = null;
  most = 0;
  length = 40;
});

const image = (width = 100, height = 80) =>
  ({ type: "image", blob: new Blob([jpeg(width, height)], { type: JPEG }) }) as const;
/** Writes a file and tells what a view that listed it would ask with. */
async function put(path: string, record: object): Promise<ThumbnailAsk> {
  const made = await write(home + path, record as never);
  return { type: String(made.type), modifiedAt: made.modifiedAt, px: 48, signal: never };
}
const never = new AbortController().signal;
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "answered",
    (error: unknown) => (error as { code?: string }).code,
  );
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}
async function until(done: () => boolean) {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 1));
}

test("a shared picture comes as a small JPEG, made once", async () => {
  const ask = await put("/Shared/one.png", image());
  const made = await client.thumbnail(BOB, "/Shared/one.png", ask);
  expect(made?.type).toBe(JPEG);
  expect(made?.size).toBe(40);
  // The next size offered, and the whole answer is far from the file.
  expect(answered[0]?.["data"]).toMatchObject({ type: JPEG, modifiedAt: ask.modifiedAt });
  await client.thumbnail(BOB, "/Shared/one.png", ask);
  expect(asked).toHaveLength(1);
  client.evictForPubkey(BOB); // the host kept it too
  await client.thumbnail(BOB, "/Shared/one.png", ask);
  expect(asked).toHaveLength(2);
  expect(drawn).toHaveLength(1);
});

test("a computer that is only known shares nothing, whatever is set", async () => {
  const ask = await put("/Shared/known.png", image());
  host.stop();
  host.start({ files: false });
  try {
    expect(await failure(client.thumbnail(BOB, "/Shared/known.png", ask))).toBe("EOFFLINE");
  } finally {
    host.stop();
    host.start();
  }
  expect(await client.thumbnail(BOB, "/Shared/known.png", ask)).not.toBeNull();
  // One whose user has gone, while it is still there.
  client.evictForPubkey(BOB);
  host.withhold();
  try {
    expect(await failure(client.thumbnail(BOB, "/Shared/known.png", ask))).toBe("EOFFLINE");
  } finally {
    host.stop();
    host.start();
  }
});

test("notes have one, an alias, a folder and a missing file have none", async () => {
  const note = await put("/Shared/note", { type: "note", body: "Milk\nBread" });
  expect(await client.thumbnail(BOB, "/Shared/note", note)).not.toBeNull();
  const [milk] = drawn;
  expect(milk?.kind).toBe("text");
  expect(milk?.kind === "text" && (await milk.bytes.text())).toBe("Milk\nBread");
  // The client asks for no such type; a host that is asked anyway answers none.
  await put("/Private/secret.png", image());
  await put("/Shared/link", { type: "alias", target: `${home}/Private/secret.png` });
  expect(await client.thumbnail(BOB, "/Shared/link", { ...note, type: "alias" })).toBeNull();
  expect(asked).toEqual(["/Shared/note"]);
  expect(await client.thumbnail(BOB, "/Shared/link", { ...note, type: "image" })).toBeNull();
  expect(await client.thumbnail(BOB, "/Shared", { ...note, type: "image" })).toBeNull();
  expect(await failure(client.thumbnail(BOB, "/Shared/gone", note))).toBe("ENOENT");
  expect(drawn).toHaveLength(1);
});

test("a page made to take long is only handed on, to where it can be ended", async () => {
  const depth = 5000;
  const ask = await put("/Shared/deep", { type: "page", body: "<div>".repeat(depth) + "x" });
  expect(await client.thumbnail(BOB, "/Shared/deep", ask)).not.toBeNull();
  expect(drawn).toMatchObject([{ kind: "text", page: true }]);
});

test("what a neighbor may not read has no picture either", async () => {
  const ask = await put("/Private/mine.png", image());
  const inside = await put("/Shared/theirs.png", image());
  expect(await failure(client.thumbnail(BOB, "/Private/mine.png", ask))).toBe("ENOENT");
  for (const path of [
    "/Shared/../Private/mine.png",
    "Private/mine.png",
    "/Shared/..",
    "/SharedX",
  ]) {
    answered.length = 0;
    hostHears({ v: 2, reqId: "x", kind: "thumbnail", path, payload: { px: 64 } }, "p");
    await until(() => answered.length === 1);
    expect(answered[0]?.["ok"]).toBe(false);
  }
  sharing = false;
  expect(await failure(client.thumbnail(BOB, "/Shared/theirs.png", inside))).toBe("EOFFLINE");
  expect(drawn).toEqual([]);
});

test("a share that ends while a request waits gives nothing, though the picture is kept", async () => {
  const first = await put("/Shared/kept.png", image());
  await client.thumbnail(BOB, "/Shared/kept.png", first);
  client.evictForPubkey(BOB);
  const slow = await put("/Shared/slow.png", image());
  const { open, opened } = gate();
  drawing = () => opened;
  const running = failure(client.thumbnail(BOB, "/Shared/slow.png", slow));
  const waiting = failure(client.thumbnail(BOB, "/Shared/kept.png", first));
  await until(() => drawn.length === 2);
  shared = [];
  open();
  expect(await running).toBe("ENOENT");
  expect(await waiting).toBe("ENOENT");
});

test("a host that predates thumbnails is asked once", async () => {
  const ask = await put("/Shared/old.png", image());
  instead = () => ({ ok: false, error: "EINVAL" });
  const both = [1, 2, 3].map((n) => failure(client.thumbnail(BOB, `/Shared/${String(n)}`, ask)));
  expect(await Promise.all(both)).toEqual(["EINVAL", "ENOTSUP", "ENOTSUP"]);
  // Disconnecting does not make it newer; coming back may.
  client.evictForPubkey(BOB);
  expect(await failure(client.thumbnail(BOB, "/Shared/4", ask))).toBe("ENOTSUP");
  expect(asked).toHaveLength(1);
  instead = null;
  peer = "bob-again";
  expect(await client.thumbnail(BOB, "/Shared/old.png", ask)).not.toBeNull();
});

test("a host with nothing to draw with says so once", async () => {
  const ask = await put("/Shared/blank.png", image());
  maker.stop();
  const none = useThumbnailMaker(() => "none");
  try {
    expect(await failure(client.thumbnail(BOB, "/Shared/blank.png", ask))).toBe("ENOTSUP");
    expect(await failure(client.thumbnail(BOB, "/Shared/other.png", ask))).toBe("ENOTSUP");
    expect(asked).toHaveLength(1);
  } finally {
    none();
    await maker.start();
  }
});

test("a host that has only just started is busy, and gives the picture later", async () => {
  const ask = await put("/Shared/early.png", image());
  maker.stop();
  hearsAnswer = () => {};
  try {
    askAs("p", "early.png");
    await until(() => answered.length === 1);
    expect(answered[0]).toMatchObject({ ok: false, error: "EBUSY" });
  } finally {
    hearsAnswer = null;
    await maker.start();
  }
  expect(await client.thumbnail(BOB, "/Shared/early.png", ask)).not.toBeNull();
});

test("a part of a file is that part, of a file a neighbor may read", async () => {
  await put("/Shared/long", { type: "file", blob: new Blob(["0123456789"]) });
  await put("/Shared/words", { type: "note", body: "Milk" });
  await put("/Private/long", { type: "file", blob: new Blob(["secret"]) });
  const part = async (path: string, at: number, count: number) => {
    const got = await client.readPart(BOB, path, at, count);
    return got && new TextDecoder().decode(got.bytes);
  };
  expect(await part("/Shared/long", 2, 3)).toBe("234");
  expect(await part("/Shared/long", 8, 100)).toBe("89");
  expect(await part("/Shared/words", 0, 100)).toBe("Milk"); // says no length itself
  expect(await failure(part("/Private/long", 0, 4))).toBe("ENOENT");
  expect(await part("/Shared/../Private/long", 0, 4)).toBeNull();
  expect(await failure(part("/Shared", 0, 4))).toBe("EISDIR");
  // Out of range, and a host that knows no parts, read the same to a client.
  for (const [at, count] of [
    [-1, 4],
    [0, 0],
    [0.5, 4],
    [0, 256 * 1024 + 1],
  ] as const)
    expect(await part("/Shared/long", at, count)).toBeNull();
});

test("a picture read whole has its bytes, up to what one answer may carry", async () => {
  await put("/Shared/whole.png", image(10, 10));
  const read = async (path: string) => (await client.read(BOB, path)) as { body?: unknown };
  expect((await read("/Shared/whole.png")).body).toBe(
    `data:${JPEG};base64,${bytesToBase64(jpeg(10, 10))}`,
  );
  await put("/Shared/empty", { type: "file", blob: new Blob([]) });
  expect((await read("/Shared/empty")).body).toMatch(/^data:.*;base64,$/);
  await put("/Shared/photo.png", { type: "image", blob: new Blob([jpeg(10, 10, 800_000)]) });
  expect(await failure(read("/Shared/photo.png"))).toBe("ETOOBIG");
});

test("a text arrives as its words, whether kept as words or as bytes", async () => {
  const words = "Milk é\ndata:";
  await put("/Shared/kept.txt", { type: "txt", blob: new Blob([words], { type: "text/plain" }) });
  await put("/Shared/note2", { type: "note", body: words });
  expect(await client.stat(BOB, "/Shared/kept.txt")).toMatchObject({ size: 13 });
  for (const path of ["/Shared/kept.txt", "/Shared/note2"])
    expect(await client.read(BOB, path)).toMatchObject({ body: words, text: true });
  await put("/Shared/raw.bin", { type: "file", blob: new Blob([new Uint8Array([0, 255])]) });
  // A file of no kind of its own keeps its type, even one that is all ASCII.
  const type = "application/pdf";
  await put("/Shared/plain.pdf", { type: "file", blob: new Blob(["%PDF-1.4"], { type }) });
  const pdf = (await client.read(BOB, "/Shared/plain.pdf")) as { body?: unknown };
  expect(pdf.body).toBe(`data:${type};base64,${btoa("%PDF-1.4")}`);
  const raw = (await client.read(BOB, "/Shared/raw.bin")) as { body?: unknown };
  expect(raw.body).toMatch(/^data:.*;base64,AP8=$/);
});

test("a file that came with Yore is sent as it is, not named", async () => {
  await put("/Shared/song.mid", { type: "music", file: "music/now-youre-gone.mid" });
  const sent = (await client.read(BOB, "/Shared/song.mid")) as { body?: unknown };
  expect(sent).not.toHaveProperty("file");
  expect(sent.body).toMatch(/^data:audio\/[^;]*midi?;base64,TVRoZ/); // MThd
});

test("what an alias leads to is said only of what is shared", async () => {
  let made = 0;
  const says = async (type: string, target: string) => {
    const path = `/Shared/leads-${String(++made)}`;
    await put(path, { type, target });
    return client.read(BOB, path);
  };
  expect(await says("alias", `${home}/Shared/a`)).toMatchObject({ target: "/Shared/a" });
  expect(await says("shortcut", "https://example.com/")).toMatchObject({
    target: "https://example.com/",
  });
  expect(await says("alias", `${home}/Private/a`)).not.toHaveProperty("target");
  expect(await says("alias", "/Apps/a")).not.toHaveProperty("target");
  expect(await says("shortcut", "buzz:")).not.toHaveProperty("target");
});

test("a read that waits or is under way when sharing ends gives nothing", async () => {
  const paths = ["0", "1", "2"].map((name) => `/Shared/read-${name}.bin`);
  for (const path of paths) await put(path, { type: "file", blob: new Blob(["secret"]) });
  const [first = "", second = "", third = ""] = paths;
  const ask = async () => {
    opened = [];
    const { open, opened: done } = gate();
    reading = () => done;
    const answers = [
      failure(client.read(BOB, first)),
      failure(client.readPart(BOB, second, 0, 4)),
      failure(client.read(BOB, third)),
    ];
    await until(() => opened.length === 2);
    return { open, answers };
  };
  // Switched off: who waits hears so at once.
  const off = await ask();
  sharing = false;
  sharingEnabledProp.set(false);
  expect(await off.answers[2]).toBe("EOFFLINE");
  off.open();
  expect(await Promise.all(off.answers)).toEqual(["EOFFLINE", "EOFFLINE", "EOFFLINE"]);
  expect(opened).toEqual([first, second]);
  sharing = true;
  sharingEnabledProp.set(true);
  // The folder is no longer shared: the one that waits is not begun.
  const unshared = await ask();
  shared = ["/Other"];
  unshared.open();
  expect(await Promise.all(unshared.answers)).toEqual(["ENOENT", "ENOENT", "ENOENT"]);
  expect(opened).toEqual([first, second]);
  shared = ["/Shared"];
  // The neighbor left: nothing is begun for it, and nothing sent.
  const gone = await ask();
  answered.length = 0;
  for (const leave of leaving) leave("me-1");
  gone.open();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(answered).toEqual([]);
  expect(opened).toEqual([first, second]);
});

test("a size that is not offered is refused without calling the host old", async () => {
  expect([1, 32, 33, 128, 9000].map(offeredSize)).toEqual([32, 32, 64, 128, 256]);
  for (const px of [48, 0, -1, 1e9, "64", null]) {
    answered.length = 0;
    hostHears(
      { v: 2, reqId: "x", kind: "thumbnail", path: "/Shared/one.png", payload: { px } },
      "p",
    );
    await until(() => answered.length === 1);
    expect(answered[0]).toMatchObject({ ok: false, error: "ERANGE" });
  }
});

test("an answer is a short JPEG that fits, or it is nothing", () => {
  const answer = (bytes: Uint8Array, type = JPEG) => ({ type, bytes: bytesToBase64(bytes) });
  expect(pictureIn(answer(jpeg(64, 40)), 64)?.size).toBe(40);
  const png = new Uint8Array(40);
  png.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 9]);
  png.set([0, 0, 0, 9], 20);
  for (const bad of [
    null,
    7,
    {},
    { type: JPEG },
    { type: JPEG, bytes: "not base64!" },
    { type: JPEG, bytes: [1, 2, 3] },
    answer(jpeg(65, 40)), // larger than was asked for
    answer(jpeg(60_000, 60_000)), // unpacks to 14 GB
    answer(jpeg(0, 40)),
    answer(jpeg(64, 40, 64 * 1024 + 1)), // over the length allowed
    answer(jpeg(64, 40).slice(0, 9)), // cut off
    answer(jpeg(64, 40).map((byte, i) => (i === 22 ? 0xc0 : byte))), // two sizes
    answer(png), // another format under a JPEG's name
    answer(png, "image/png"),
    answer(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/svg+xml"),
    answer(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")),
  ])
    expect(pictureIn(bad, 64)).toBeNull();
});

test("a picture too long to send is none", async () => {
  const ask = await put("/Shared/long.png", image());
  length = 64 * 1024 + 1;
  expect(await client.thumbnail(BOB, "/Shared/long.png", ask)).toBeNull();
});

test("whatever is drawn for a neighbor is drawn as nothing to trust", async () => {
  for (const [name, record] of [
    ["huge.png", image(20_000, 20_000)],
    ["words", { type: "note", body: "Milk" }],
  ] as const)
    await client.thumbnail(BOB, `/Shared/${name}`, await put(`/Shared/${name}`, record));
  expect(trusted).toEqual([false, false]);
});

test("a changed file has a new picture", async () => {
  const before = await put("/Shared/changes.png", image());
  await client.thumbnail(BOB, "/Shared/changes.png", before);
  await until(() => Date.now() > (before.modifiedAt ?? 0));
  const after = await put("/Shared/changes.png", image(90, 90));
  expect(after.modifiedAt).not.toBe(before.modifiedAt);
  await client.thumbnail(BOB, "/Shared/changes.png", after);
  expect(drawn).toHaveLength(2);
  // An answer about a newer file is shown but not kept for the old listing.
  await client.thumbnail(BOB, "/Shared/changes.png", { ...after, modifiedAt: 5 });
  await client.thumbnail(BOB, "/Shared/changes.png", { ...after, modifiedAt: 5 });
  expect(asked).toHaveLength(4);
});

test("a flood: one at a time for a peer, two in all, a few waiting, the rest refused", async () => {
  await put("/Shared/flood.png", image());
  const { open, opened } = gate();
  drawing = () => opened;
  const answers = new Map<string, Json>();
  hearsAnswer = (answer) => answers.set(String(answer["reqId"]), answer);
  others = [
    ["p", "Pat"],
    ["q", "Quinn"],
    ["r", "Robin"],
  ];
  try {
    for (const from of ["p", "q", "r"])
      for (let n = 0; n < 30; n++)
        hostHears(
          {
            v: 2,
            reqId: `${from}${String(n)}`,
            kind: "thumbnail",
            path: "/Shared/flood.png",
            payload: { px: [32, 64, 128, 256][n % 4] },
          },
          from,
        );
    // One running and eight waiting for p and for q, eight waiting for r.
    await until(() => answers.size === 90 - 26);
    expect([...answers.values()].every((answer) => answer["error"] === "EBUSY")).toBe(true);
    // q leaves: what it waited for goes, and it hears nothing more.
    for (const left of leaving) left("q");
    open();
    await until(() => answers.size === 90 - 9);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answers.size).toBe(90 - 9);
    expect(most).toBe(2);
  } finally {
    hearsAnswer = null;
  }
});

/** Asks as `from` does, for files of their own named so. */
function askAs(from: string, name: string): void {
  hostHears(
    { v: 2, reqId: name, kind: "thumbnail", path: `/Shared/${name}`, payload: { px: 64 } },
    from,
  );
}

test("each neighbor has a turn, however many files one waits for", async () => {
  const names = ["p1", "p2", "p3", "p4", "q1", "q2", "r1"];
  for (const name of names) await put(`/Shared/${name}`, image());
  // Two connections of one neighbor are one neighbor.
  others = [
    ["p", "Pat"],
    ["p-again", "Pat"],
    ["q", "Quinn"],
    ["r", "Robin"],
  ];
  const order: string[] = [];
  let open = () => {};
  drawing = () => new Promise<void>((resolve) => (open = resolve));
  hearsAnswer = (answer) => order.push(String(answer["reqId"]));
  try {
    askAs("p", "p1");
    await until(() => drawn.length === 1);
    const openFirst = open;
    askAs("p-again", "p2");
    askAs("p", "p3");
    askAs("p-again", "p4");
    askAs("q", "q1");
    await until(() => drawn.length === 2);
    askAs("q", "q2");
    askAs("r", "r1");
    openFirst();
    drawing = null;
    open();
    await until(() => order.length === names.length);
    // Robin, who came last, waits for one turn and not for three.
    expect(order.indexOf("r1")).toBeLessThan(order.indexOf("p3"));
    expect(order.indexOf("q2")).toBeLessThan(order.indexOf("p4"));
    expect(most).toBe(2);
  } finally {
    hearsAnswer = null;
  }
});

test("a neighbor whose file took too long waits, and nobody else does", async () => {
  for (const name of ["slow1", "slow2", "fine1"]) await put(`/Shared/${name}`, image());
  others = [
    ["s", "Sam"],
    ["s-again", "Sam"],
    ["t", "Toni"],
  ];
  const answers = new Map<string, Json>();
  hearsAnswer = (answer) => answers.set(String(answer["reqId"]), answer);
  try {
    drawing = () => Promise.reject(new DrawingOverrun());
    askAs("s", "slow1");
    askAs("s", "slow2");
    await until(() => answers.size === 2);
    expect(answers.get("slow1")).toMatchObject({ ok: true, data: null }); // it has none
    expect(answers.get("slow2")).toMatchObject({ ok: false, error: "EBUSY" });
    drawing = null;
    answers.clear();
    askAs("s-again", "slow2");
    askAs("t", "fine1");
    await until(() => answers.size === 2);
    expect(answers.get("slow2")).toMatchObject({ error: "EBUSY" });
    expect(answers.get("fine1")).toMatchObject({ ok: true, data: { type: JPEG } });
  } finally {
    hearsAnswer = null;
  }
});

test("a neighbor waits too when memory was short, and their file is drawn later", async () => {
  await put("/Shared/large1", image());
  others = [["m", "Mia"]];
  const answers: Json[] = [];
  hearsAnswer = (answer) => answers.push(answer);
  try {
    drawing = () => Promise.reject(new NoRoomToDraw());
    askAs("m", "large1");
    await until(() => answers.length === 1);
    // Not "it has none", which would be remembered.
    expect(answers[0]).toMatchObject({ ok: false, error: "EIO" });
    askAs("m", "large1");
    await until(() => answers.length === 2);
    expect(answers[1]).toMatchObject({ ok: false, error: "EBUSY" });
  } finally {
    drawing = null;
    hearsAnswer = null;
  }
});

test("strangers have one place together, behind whoever the user knows", async () => {
  const strangers = Array.from({ length: 11 }, (_, n) => `x${String(n)}`);
  for (const name of [...strangers, "p1", "p2"]) await put(`/Shared/${name}`, image());
  others = [["p", "Pat"], ...strangers.map((name): [string, string] => [name, name])];
  const order: string[] = [];
  const open: (() => void)[] = [];
  drawing = () => new Promise<void>((resolve) => open.push(resolve));
  hearsAnswer = (answer) => order.push(String(answer["reqId"]));
  try {
    for (const name of strangers) askAs(name, name);
    await until(() => drawn.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(most).toBe(1);
    // Pat comes last and need not wait for one of them, the second time either.
    askAs("p", "p1");
    await until(() => drawn.length === 2);
    askAs("p", "p2");
    open[1]?.();
    await until(() => drawn.length === 3);
    open[2]?.();
    await until(() => order.length === 2);
    expect(order).toEqual(["p1", "p2"]);
    drawing = null;
    open[0]?.();
    await until(() => order.length === 13);
    expect(order.slice(2)).toEqual(strangers);
  } finally {
    hearsAnswer = null;
  }
});

test("new strangers do not come before one who waits longer", async () => {
  for (const name of ["s1", "s2", "n1", "n2"]) await put(`/Shared/${name}`, image());
  others = ["s", "n1", "n2"].map((name) => [name, `stranger ${name}`]);
  const order: string[] = [];
  let open = () => {};
  drawing = () => new Promise<void>((resolve) => (open = resolve));
  hearsAnswer = (answer) => order.push(String(answer["reqId"]));
  try {
    askAs("s", "s1");
    await until(() => drawn.length === 1);
    askAs("s", "s2");
    for (const name of ["n1", "n2"]) askAs(name, name);
    drawing = null;
    open();
    await until(() => order.length === 4);
    expect(order).toEqual(["s1", "s2", "n1", "n2"]);
  } finally {
    hearsAnswer = null;
  }
});

test("coming back by another connection gives no second place", async () => {
  for (const name of ["p1", "p2"]) await put(`/Shared/${name}`, image());
  others = [
    ["p", "Pat"],
    ["p-again", "Pat"],
  ];
  const order: string[] = [];
  const { open, opened } = gate();
  drawing = () => opened;
  hearsAnswer = (answer) => order.push(String(answer["reqId"]));
  try {
    askAs("p", "p1");
    await until(() => drawn.length === 1);
    for (const left of leaving) left("p");
    askAs("p-again", "p2");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(drawn.length).toBe(1);
    open();
    await until(() => order.length === 1);
    expect(order).toEqual(["p2"]); // the connection that left hears nothing
  } finally {
    hearsAnswer = null;
  }
});

test("a picture made while sharing ended is not sent", async () => {
  const ask = await put("/Shared/over.png", image());
  const { open, opened } = gate();
  drawing = () => opened;
  const answer = failure(client.thumbnail(BOB, "/Shared/over.png", ask));
  await until(() => drawn.length === 1);
  sharing = false;
  open();
  expect(await answer).toBe("EOFFLINE");
});

test("a tile nobody looks at any more is not asked for", async () => {
  const ask = await put("/Shared/view.png", image());
  const { open, opened } = gate();
  drawing = () => opened;
  const first = client.thumbnail(BOB, "/Shared/view.png", ask);
  const gone = new AbortController();
  const second = failure(
    client.thumbnail(BOB, "/Shared/scrolled.png", { ...ask, signal: gone.signal }),
  );
  gone.abort();
  expect(await second).toBe("ECANCELLED");
  open();
  await first;
  expect(asked).toEqual(["/Shared/view.png"]);
});

test("a neighbor that is gone is not asked, and one that leaves frees who waits", async () => {
  const ask = await put("/Shared/bye.png", image());
  instead = () => null;
  void client.thumbnail(BOB, "/Shared/bye.png", ask).catch(() => {});
  const waiting = failure(client.thumbnail(BOB, "/Shared/later.png", ask));
  peer = null;
  client.evictForPubkey(BOB); // what the roster's change does
  expect(await waiting).toBe("EOFFLINE");
  expect(await failure(client.thumbnail(BOB, "/Shared/bye.png", ask))).toBe("EOFFLINE");
  expect(asked).toHaveLength(1);
});
