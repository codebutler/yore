// The file server over real files, asked by the SMB client: who gets in, what
// they may do, and what they cannot reach.
import { afterEach, beforeEach, expect, test as anywhere } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildNtlmNegotiate,
  encodeSpnegoNegTokenInit,
  ntPasswordHash,
} from "../../../sdk/system/smb/internal/ntlm.ts";
import { SmbConnectionMux } from "../../../sdk/system/smb/internal/server-dispatch.ts";
import { ACCESS_MASK, CREATE_DISP } from "../../../sdk/system/smb/internal/shares.ts";
import {
  connectSmbClient,
  type SmbByteStream,
  type SmbCredentials,
  type SmbShareClient,
} from "../../../sdk/system/smb/internal/smb-client.ts";
import {
  buildSmb2NegotiateRequest,
  buildSmb2SessionSetupRequest,
  parseSmb2Header,
  Smb2ServerConnection,
  type SmbDoor,
} from "../../../sdk/system/smb/internal/smb2.ts";
import { NTSTATUS } from "../../../sdk/system/smb/internal/types.ts";
import { realShares, type RealShare } from "./real-shares.ts";
import { RealFolders } from "./within.ts";

// (Files are reached through /proc.)
const test = anywhere.skipIf(process.platform !== "linux");

const isRefused = (asked: Promise<unknown>) =>
  asked.then(
    () => false,
    () => true,
  );

let root = "";
let shares: RealShare[] = [];
const wrong: string[] = [];
/** The files that were being saved. */
const saved = new Set<string>();

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "yore-share-")));
  mkdirSync(join(root, "Papers/Old"), { recursive: true });
  writeFileSync(join(root, "Papers/note.txt"), "what the owner wrote");
  writeFileSync(join(root, "secret.txt"), "nobody's business");
  symlinkSync(join(root, "secret.txt"), join(root, "Papers/way-out"));
  symlinkSync(root, join(root, "Papers/up"));
  shares = [{ name: "Papers", path: join(root, "Papers"), change: true }];
  wrong.length = 0;
  saved.clear();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const backend = () =>
  realShares({
    serverName: "YORE",
    workgroup: "WORKGROUP",
    serverGuid: new Uint8Array(16),
    comment: "",
    shares: () => shares,
    hidden: true,
    renameNew: null,
    whileSaving(path, work) {
      saved.add(path);
      return work();
    },
  });
const door: SmbDoor = {
  passwordOf: (user) => (user.toLowerCase() === "ada" ? ntPasswordHash("correct horse") : null),
  refused: () => {
    wrong.push("");
    return Promise.resolve();
  },
};

function wire(options: { door?: SmbDoor }): SmbByteStream {
  const stream: SmbByteStream = {
    onData: null,
    onClose: null,
    send: (bytes) => {
      queueMicrotask(() => {
        mux.pushBytes(bytes);
      });
    },
    close: () => {
      void mux.close();
    },
  };
  const mux = new SmbConnectionMux({
    directTcp: true,
    backend: backend(),
    connId: "1",
    send: (bytes) => stream.onData?.(bytes),
    onFatal: () => stream.onClose?.(false),
    ...options,
  });
  return stream;
}

const enter = (credentials: SmbCredentials, options: { door?: SmbDoor } = { door }) =>
  connectSmbClient({
    host: "192.168.1.2",
    serverName: "YORE",
    credentials,
    connectTcp: () => Promise.resolve(wire(options)),
    forceDialect: "smb2",
  });
/** Makes a file there. */
async function upload(share: SmbShareClient, name: string, bytes: Uint8Array) {
  const file = await share.openWriter(name, "new");
  await file.write(0, bytes);
  await file.close();
}
const ADA: SmbCredentials = { kind: "user", user: "Ada", password: "correct horse" };

test("one who knows the password reads and changes the real files", async () => {
  const session = await enter(ADA);
  expect((await session.listShares()).map(({ name }) => name)).toEqual(["Papers", "IPC$"]);
  const papers = await session.connectShare("Papers");
  expect(new TextDecoder().decode(await papers.readAll("NOTE.txt"))).toBe("what the owner wrote");
  await papers.mkdir("New");
  expect([...saved]).toEqual([]);
  await upload(papers, "New\\a.txt", new TextEncoder().encode("by Ada"));
  expect([...saved]).toEqual([join(root, "Papers/New/a.txt")]);
  await papers.rename("New\\a.txt", "New\\b.txt");
  expect(readFileSync(join(root, "Papers/New/b.txt"), "utf8")).toBe("by Ada");
  await papers.remove("New\\b.txt");
  await papers.remove("New", true);
  expect(readdirSync(join(root, "Papers")).sort()).toEqual(["Old", "note.txt", "up", "way-out"]);
  await session.close();
});

test("a wrong password, a guest and somebody unknown stay out", async () => {
  expect(await isRefused(enter({ ...ADA, password: "wrong" }))).toBe(true);
  expect(await isRefused(enter({ ...ADA, user: "Bob" }))).toBe(true);
  expect(await isRefused(enter({ kind: "guest" }))).toBe(true);
  expect(wrong.length).toBeGreaterThanOrEqual(2);
});

test("a folder is not shared where a link leads to a hidden one, now or later", async () => {
  mkdirSync(join(root, ".keys/Papers"), { recursive: true });
  writeFileSync(join(root, ".keys/Papers/id"), "secret");
  symlinkSync(join(root, "Papers"), join(root, "given"));
  symlinkSync(join(root, ".keys/Papers"), join(root, "taken"));
  const places = new RealFolders(() => {});
  const shared = ["given", "taken", ".keys"].map((name) => ({ path: join(root, name) }));
  await places.look(shared.map(({ path }) => path));
  expect(places.of(shared)).toEqual([{ path: join(root, "Papers") }]);

  // The folder it is in becomes a link while it is shared.
  mkdirSync(join(root, "Work"));
  renameSync(join(root, "Papers"), join(root, "Work/Papers"));
  shares = [{ name: "Papers", path: join(root, "Work/Papers"), change: true }];
  const papers = await (await enter(ADA)).connectShare("Papers");
  expect((await papers.listDir("")).map(({ name }) => name)).toContain("note.txt");
  renameSync(join(root, "Work"), join(root, "Old Work"));
  symlinkSync(join(root, ".keys"), join(root, "Work"));
  expect(await isRefused(papers.listDir(""))).toBe(true);
  expect(await isRefused(papers.readAll("id"))).toBe(true);
});

test("links are neither shown nor followed", async () => {
  const papers = await (await enter(ADA)).connectShare("Papers");
  const names = (await papers.listDir("")).map(({ name }) => name);
  expect(names).toContain("note.txt");
  expect(names).not.toContain("way-out");
  expect(names).not.toContain("up");
  expect(await isRefused(papers.readAll("way-out"))).toBe(true);
  expect(await isRefused(papers.readAll("up\\secret.txt"))).toBe(true);
  expect(await isRefused(papers.openWriter("up\\new.txt", "new"))).toBe(true);
  expect(readdirSync(root).sort()).toEqual(["Papers", "secret.txt"]);
});

test("a folder to look at only stays as it is, and one no longer shared is gone", async () => {
  shares = shares.map((share) => ({ ...share, change: false }));
  const papers = await (await enter(ADA)).connectShare("Papers");
  expect((await papers.readAll("note.txt")).length).toBeGreaterThan(0);
  expect(await isRefused(papers.openWriter("note.txt", "there"))).toBe(true);
  expect(await isRefused(papers.mkdir("New"))).toBe(true);
  expect(await isRefused(papers.remove("note.txt"))).toBe(true);
  expect(await isRefused(papers.rename("note.txt", "x.txt"))).toBe(true);
  expect(readFileSync(join(root, "Papers/note.txt"), "utf8")).toBe("what the owner wrote");
  shares = [];
  expect(await isRefused(papers.readAll("note.txt"))).toBe(true);
});

const openToDelete = (server: ReturnType<typeof backend>, name: string) =>
  server.open({
    ownerSession: "1",
    serverName: null,
    shareName: "Papers",
    relativePath: name,
    desiredAccess: ACCESS_MASK.DELETE,
    createDisposition: CREATE_DISP.OPEN,
    createOptions: 0,
  });

test("only the file that was to be deleted is, and only while it may be", async () => {
  const [note, old] = [join(root, "Papers/note.txt"), join(root, "Papers/old.txt")];
  const server = backend();
  const { handleId: replaced } = await openToDelete(server, "note.txt");
  await server.setDeleteOnClose(replaced, true);
  // A program here saves over it.
  renameSync(note, old);
  writeFileSync(note, "newer");
  await server.closeHandle(replaced, false);
  expect(readFileSync(note, "utf8")).toBe("newer");

  const { handleId: kept } = await openToDelete(server, "note.txt");
  await server.setDeleteOnClose(kept, true);
  shares = shares.map((share) => ({ ...share, change: false }));
  expect(await isRefused(server.closeHandle(kept, false))).toBe(true);
  expect(readFileSync(note, "utf8")).toBe("newer");
});

test("a folder a link took the place of is not listed", async () => {
  const server = backend();
  const { handleId } = await openToDelete(server, "Old");
  renameSync(join(root, "Papers/Old"), join(root, "Papers/Older"));
  symlinkSync(root, join(root, "Papers/Old"));
  expect(await isRefused(server.queryDirectory(handleId, "*"))).toBe(true);
});

test("a connection that ends closes all it had open at once", async () => {
  const server = backend();
  await openToDelete(server, "note.txt");
  const { handleId } = await openToDelete(server, "Old");
  await server.setDeleteOnClose(handleId, true);
  const closing = server.closeSession("1", true);
  expect(await isRefused(server.statHandle(handleId))).toBe(true);
  await closing;
  expect(readdirSync(join(root, "Papers")).sort()).toEqual(["note.txt", "up", "way-out"]);
});

test("a listing in parts misses nothing", async () => {
  for (let i = 0; i < 20; i++) writeFileSync(join(root, `Papers/Old/${String(i)}`), "");
  const server = backend();
  const { handleId } = await openToDelete(server, "Old");
  const names: string[] = [];
  for (;;) {
    const some = await server.queryDirectory(handleId, "*", { maxEntries: 3 });
    if (!some.length) break;
    names.push(...some.map(({ name }) => name));
  }
  expect(names).toHaveLength(22);
  expect(new Set(names).size).toBe(22);
});

/** Two or more messages as one. */
function compound(messages: readonly Uint8Array[]): Uint8Array {
  const parts = messages.map((message, i) => {
    const isLast = i === messages.length - 1;
    const part = new Uint8Array(isLast ? message.length : Math.ceil(message.length / 8) * 8);
    part.set(message);
    if (!isLast) new DataView(part.buffer).setUint32(20, part.length, true);
    return part;
  });
  return new Uint8Array(Buffer.concat(parts));
}

async function begun(): Promise<Smb2ServerConnection> {
  const server = new Smb2ServerConnection({ backend: backend(), connId: "1", door });
  const hello = buildSmb2NegotiateRequest({ messageId: 0n, clientGuid: new Uint8Array(16) });
  expect(parseSmb2Header((await server.handleMessage(hello)) ?? new Uint8Array())?.status).toBe(
    NTSTATUS.SUCCESS,
  );
  return server;
}
const setup = (messageId: bigint, token: Uint8Array) =>
  buildSmb2SessionSetupRequest({ messageId, sessionId: 0n, securityBuffer: token });

test("passwords are not tried many in one message", async () => {
  const server = await begun();
  const none = new Uint8Array(8);
  const answer = await server.handleMessage(compound([setup(1n, none), setup(2n, none)]));
  expect(parseSmb2Header(answer ?? new Uint8Array())?.status).toBe(NTSTATUS.INVALID_PARAMETER);
  expect(wrong).toEqual([]);
});

test("five wrong passwords end the connection, whatever follows", async () => {
  const server = await begun();
  for (let i = 1n; i <= 5n; i++) await server.handleMessage(setup(i, new Uint8Array(8)));
  expect(wrong).toHaveLength(5);
  expect(server.isOver).toBe(true);
  expect(await server.handleMessage(setup(6n, new Uint8Array(8)))).toBeNull();
  expect(wrong).toHaveLength(5);
});

test("a connection keeps few in mind who only begin", async () => {
  const server = await begun();
  const first = encodeSpnegoNegTokenInit(buildNtlmNegotiate());
  const said: (number | undefined)[] = [];
  for (let i = 1n; i <= 5n; i++)
    said.push(parseSmb2Header((await server.handleMessage(setup(i, first))) ?? first)?.status);
  expect(new Set(said.slice(0, 4))).toEqual(new Set([NTSTATUS.MORE_PROCESSING_REQUIRED]));
  expect(said[4]).toBe(NTSTATUS.INSUFFICIENT_RESOURCES);
});

test("a message heard twice, or numbered out of turn, ends the connection", async () => {
  const first = encodeSpnegoNegTokenInit(buildNtlmNegotiate());
  const twice = await begun();
  expect(await twice.handleMessage(setup(1n, first))).not.toBeNull();
  expect(await twice.handleMessage(setup(1n, first))).toBeNull();
  expect(twice.isOver).toBe(true);
  const ahead = await begun();
  expect(await ahead.handleMessage(setup(4000n, first))).toBeNull();
  expect(ahead.isOver).toBe(true);
});
