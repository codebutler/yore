// Characterization of the /Neighbors backend as YoreNet peers see it. Written
// against netFS before it became a composite over neighbor sources, and kept
// unchanged through that move: every record, id, path and error here is what
// Filer saw before the refactor.
import { beforeEach, describe, expect, mock, test } from "bun:test";

const SELF = "a".repeat(64);
const BOB = "b".repeat(64);
const CAROL = "c".repeat(64);
const DAVE = "0".repeat(64);

let roster: { hostname: string; pubkey: string; peerId: string }[] = [];
let identity: { pubkey: string; hostname: string } | null = null;
let sharing = true;
let kicks = 0;
const calls: string[] = [];
let listResult: () => unknown[] = () => [];
let readResult: () => unknown = () => null;

mock.module("./lobby.ts", () => ({ getRoster: () => roster }));
mock.module("../identity.ts", () => ({
  getIdentitySync: () => identity,
  getSharingEnabledSync: () => sharing,
}));
mock.module("./bootstrap.ts", () => ({
  ensureNetworkForBrowse: () => {
    kicks++;
  },
}));
mock.module("./client.ts", () => ({
  list: async (pubkey: string, remote: string) => {
    calls.push(`list ${pubkey.slice(0, 1)} ${remote}`);
    return listResult();
  },
  read: async (pubkey: string, remote: string) => {
    calls.push(`read ${pubkey.slice(0, 1)} ${remote}`);
    return readResult();
  },
  write: async (pubkey: string, remote: string, payload: unknown) => {
    calls.push(`write ${pubkey.slice(0, 1)} ${remote} ${JSON.stringify(payload)}`);
  },
}));

const { netFS, folderNameForPubkey } = await import("../../neighbors.ts");

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  roster = [
    { hostname: "Carol", pubkey: CAROL, peerId: "p-c" },
    { hostname: "Bob", pubkey: BOB, peerId: "p-b" },
  ];
  identity = { pubkey: SELF, hostname: "Me" };
  sharing = true;
  kicks = 0;
  calls.length = 0;
  listResult = () => [];
  readResult = () => null;
});

describe("netFS root", () => {
  test("lists self first, then peers in pubkey order", async () => {
    expect(await netFS.list("/")).toEqual([
      { id: `netfs:${SELF}:/`, name: "Me", type: "folder", path: "/Me", icon: "px-computer" },
      { id: `netfs:${BOB}:/`, name: "Bob", type: "folder", path: "/Bob", icon: "px-computer" },
      {
        id: `netfs:${CAROL}:/`,
        name: "Carol",
        type: "folder",
        path: "/Carol",
        icon: "px-computer",
      },
    ]);
  });

  test("leaves self out when sharing is off", async () => {
    sharing = false;
    expect((await netFS.list("/")).map((e) => e.name)).toEqual(["Bob", "Carol"]);
  });

  test("suffixes a colliding hostname with the later pubkey's prefix", async () => {
    roster.push({ hostname: "Bob", pubkey: DAVE, peerId: "p-d" });
    const names = (await netFS.list("/")).map((e) => e.name);
    expect(names).toEqual(["Me", "Bob", "Bob·bbbb", "Carol"]);
    expect(folderNameForPubkey(DAVE)).toBe("Bob");
    expect(folderNameForPubkey(BOB)).toBe("Bob·bbbb");
  });

  test("a root listing nudges the network; a stat does not", async () => {
    await netFS.stat("/");
    await netFS.stat("/Bob");
    await settle();
    expect(kicks).toBe(0);
    await netFS.list("/");
    await settle();
    await settle();
    expect(kicks).toBe(1);
  });

  test("stat of the root and of a host come from the roster alone", async () => {
    expect(await netFS.stat("/")).toEqual({
      id: "netfs:",
      name: "Neighbors",
      type: "folder",
      path: "/",
      icon: "px-building-community",
    });
    expect(await netFS.stat("/Bob")).toEqual({
      id: `netfs:${BOB}:/`,
      name: "Bob",
      type: "folder",
      path: "/Bob",
      icon: "px-computer",
    });
    expect(await netFS.stat("/Nobody")).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("netFS inside a host", () => {
  test("lists the peer's entries under local paths and stable ids", async () => {
    listResult = () => [
      { id: "theirs", name: "Shared", type: "folder", path: "/Shared" },
      { name: "loose.txt", type: "note", body: "hi" },
    ];
    expect(await netFS.list("/Bob")).toEqual([
      { id: `netfs:${BOB}:/Shared`, name: "Shared", type: "folder", path: "/Bob/Shared" },
      {
        id: `netfs:${BOB}:/loose.txt`,
        name: "loose.txt",
        type: "note",
        body: "hi",
        path: "/Bob/loose.txt",
      },
    ]);
    expect(calls).toEqual(["list b /"]);
  });

  test("a failed peer listing is empty; an unknown host lists nothing", async () => {
    listResult = () => {
      throw new Error("timeout");
    };
    expect(await netFS.list("/Bob/Shared")).toEqual([]);
    expect(await netFS.list("/Nobody")).toEqual([]);
    expect(calls).toEqual(["list b /Shared"]);
  });

  test("stat reads the record with its body", async () => {
    readResult = () => ({
      id: "x",
      name: "a.txt",
      type: "note",
      body: "yo",
      path: "/Shared/a.txt",
    });
    expect(await netFS.stat("/Bob/Shared/a.txt")).toEqual({
      id: `netfs:${BOB}:/Shared/a.txt`,
      name: "a.txt",
      type: "note",
      body: "yo",
      path: "/Bob/Shared/a.txt",
    });
    expect(await netFS.read("/Bob/Shared/a.txt")).toMatchObject({ body: "yo" });
  });

  test("ENOENT is null, other errors propagate, read of nothing throws", async () => {
    readResult = () => {
      throw Object.assign(new Error("gone"), { code: "ENOENT" });
    };
    expect(await netFS.stat("/Bob/Shared/x")).toBeNull();
    await expect(netFS.read("/Bob/Shared/x")).rejects.toMatchObject({
      code: "ENOENT",
      message: "No such file: /Bob/Shared/x",
    });
    readResult = () => {
      throw Object.assign(new Error("slow"), { code: "ETIMEDOUT" });
    };
    await expect(netFS.stat("/Bob/Shared/x")).rejects.toMatchObject({ code: "ETIMEDOUT" });
  });
});

describe("netFS writes", () => {
  test("only files inside a shared folder are writable, by shape alone", () => {
    const { isWritablePath } = netFS;
    expect(isWritablePath("/")).toBe(false);
    expect(isWritablePath("/Bob")).toBe(false);
    expect(isWritablePath("/Bob/Shared")).toBe(false);
    expect(isWritablePath("/Bob/Shared/a.txt")).toBe(true);
    expect(isWritablePath("/Nobody/Shared/a.txt")).toBe(true);
  });

  test("write sends only type, body and creator and synthesizes the entry", async () => {
    const rec = (await netFS.write("/Bob/Shared/a.txt", {
      type: "note",
      body: "x",
      creator: "text",
      extra: 1,
    } as object)) as Record<string, unknown>;
    expect(calls).toEqual([`write b /Shared/a.txt {"type":"note","body":"x","creator":"text"}`]);
    expect(rec).toMatchObject({
      id: `netfs:${BOB}:/Shared/a.txt`,
      name: "a.txt",
      type: "note",
      path: "/Bob/Shared/a.txt",
    });
    expect(typeof rec.modifiedAt).toBe("number");
    await netFS.write("/Bob/Shared/b", {});
    expect(calls[1]).toBe(`write b /Shared/b {"type":"page"}`);
  });

  test("write refuses read-only paths and offline peers", async () => {
    await expect(netFS.write("/", {})).rejects.toMatchObject({ code: "EROFS" });
    await expect(netFS.write("/Bob/Shared", {})).rejects.toMatchObject({
      code: "EROFS",
      message: "Read-only path: /Bob/Shared",
    });
    await expect(netFS.write("/Nobody/Shared/a", {})).rejects.toMatchObject({
      code: "EOFFLINE",
      message: "Peer is not online",
    });
  });

  test("every other mutation is read-only", async () => {
    await expect(netFS.mkdir("/Bob/Shared/d")).rejects.toMatchObject({ code: "EROFS" });
    await expect(netFS.patch("/Bob/Shared/a")).rejects.toMatchObject({ code: "EROFS" });
    await expect(netFS.move("/Bob/Shared/a")).rejects.toMatchObject({ code: "EROFS" });
    await expect(netFS.remove("/Bob/Shared/a")).rejects.toMatchObject({ code: "EROFS" });
    const id = `netfs:${BOB}:/Shared/a`;
    await expect(netFS.writeById(id)).rejects.toMatchObject({
      message: `Read-only path: id ${id}`,
    });
    await expect(netFS.patchById(id)).rejects.toMatchObject({ code: "EROFS" });
    await expect(netFS.removeById(id)).rejects.toMatchObject({ code: "EROFS" });
    await expect(netFS.renameById(id)).rejects.toMatchObject({ code: "EROFS" });
  });
});

describe("netFS ids", () => {
  test("owns netfs: ids only", () => {
    expect(netFS.name).toBe("netFS");
    expect(netFS.ownsId("netfs:")).toBe(true);
    expect(netFS.ownsId(`netfs:${BOB}:/x`)).toBe(true);
    expect(netFS.ownsId("listing:/Apps")).toBe(false);
    expect(netFS.ownsId("1234")).toBe(false);
  });

  test("statById and pathFor resolve the current host name", async () => {
    expect(await netFS.statById("netfs:")).toMatchObject({ id: "netfs:", path: "/" });
    expect(await netFS.statById(`netfs:${BOB}:/`)).toMatchObject({ path: "/Bob", name: "Bob" });
    readResult = () => ({ name: "a.txt", type: "note", path: "/Shared/a.txt" });
    expect(await netFS.statById(`netfs:${BOB}:/Shared/a.txt`)).toMatchObject({
      id: `netfs:${BOB}:/Shared/a.txt`,
      path: "/Bob/Shared/a.txt",
    });
    expect(await netFS.statById(`netfs:${"9".repeat(64)}:/`)).toBeNull();
    expect(await netFS.statById("netfs:nocolon")).toBeNull();
    await expect(netFS.readById(`netfs:${"9".repeat(64)}:/`)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await netFS.pathFor("netfs:")).toBe("/");
    expect(await netFS.pathFor(`netfs:${BOB}:/`)).toBe("/Bob");
    expect(await netFS.pathFor(`netfs:${BOB}:/Shared/a`)).toBe("/Bob/Shared/a");
    expect(await netFS.pathFor(`netfs:${"9".repeat(64)}:/`)).toBeNull();
    expect(await netFS.pathFor("bogus")).toBeNull();
  });

  test("a renamed peer keeps its ids", async () => {
    roster[1]!.hostname = "Robert";
    expect(await netFS.pathFor(`netfs:${BOB}:/Shared`)).toBe("/Robert/Shared");
    expect(folderNameForPubkey(BOB)).toBe("Robert");
  });
});
