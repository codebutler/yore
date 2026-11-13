// The /Neighbors backend as YoreNet peers see it. This was a frozen
// characterization of netFS through the move to a composite over neighbor
// sources; when YoreNet joined the connect → volumes → mount model its
// expectations changed on purpose (a peer is contacted only once opened, its
// shared folders are volumes, and a share is read only while mounted). Ids,
// paths, the drop-box write rule and the error codes callers see stay as they
// were.
import { beforeEach, describe, expect, mock, test } from "bun:test";

const SELF = "a".repeat(64);
const BOB = "b".repeat(64);
const CAROL = "c".repeat(64);
const DAVE = "0".repeat(64);

let roster: { hostname: string; pubkey: string; peerId: string }[] = [];
let identity: { pubkey: string; hostname: string } | null = null;
let sharing = true;
let sharedPaths = ["/Shared"];
let kicks = 0;
const calls: string[] = [];
const watches: string[] = [];
let listResult: (remote: string) => unknown[] = () => [];
let readResult: () => unknown = () => null;
let shareListListener: ((pubkey: string) => void) | null = null;

mock.module("./lobby.ts", () => ({ getRoster: () => roster }));
mock.module("../identity.ts", () => ({
  getIdentitySync: () => identity,
  getSharingEnabledSync: () => sharing,
  getSharedPathsSync: () => sharedPaths,
}));
mock.module("./bootstrap.ts", () => ({
  ensureNetworkForBrowse: () => {
    kicks++;
  },
}));
mock.module("./client.ts", () => ({
  list: async (pubkey: string, remote: string) => {
    calls.push(`list ${pubkey.slice(0, 1)} ${remote}`);
    return listResult(remote);
  },
  read: async (pubkey: string, remote: string) => {
    calls.push(`read ${pubkey.slice(0, 1)} ${remote}`);
    return readResult();
  },
  write: async (pubkey: string, remote: string, payload: unknown) => {
    calls.push(`write ${pubkey.slice(0, 1)} ${remote} ${JSON.stringify(payload)}`);
  },
  watchOpen: (pubkey: string, path: string) => {
    watches.push(`open ${pubkey.slice(0, 1)} ${path}`);
  },
  watchClose: async (pubkey: string, path: string) => {
    watches.push(`close ${pubkey.slice(0, 1)} ${path}`);
  },
  evictForPubkey: () => {},
  onShareListChange: (fn: (pubkey: string) => void) => {
    shareListListener = fn;
    return () => {};
  },
}));

const { netFS, folderNameForPubkey, ensureMounted, mountVolume, unmountVolume, mountedVolumes } =
  await import("../../neighbors.ts");
const { emit } = await import("../../bus.ts");
const { TOPIC_ROSTER_CHANGED } = await import("./protocol.ts");
const { yoreNetSource } = await import("./yorenet-source.ts");
// The desktop's netFS subscribed when it was built, maybe with another test
// file's client mock (bun shares modules between files): subscribe once more
// so this file's mock hears the share-list hook.
yoreNetSource.onChange!(() => {});

const settle = () => new Promise((r) => setTimeout(r, 0));
const sharedFolder = { id: "theirs", name: "Shared", type: "folder", path: "/Shared" };

async function openShare(host = "Bob", share = "/Shared") {
  expect(await netFS.connect(host)).toEqual({ ok: true });
  expect(await netFS.mountVolume(host, share)).toEqual({
    ok: true,
    path: `/Neighbors/${host}${share}`,
  });
}

beforeEach(async () => {
  // Every peer leaves, so nothing stays open from the test before.
  roster = [];
  emit(TOPIC_ROSTER_CHANGED);
  await settle();
  roster = [
    { hostname: "Carol", pubkey: CAROL, peerId: "p-c" },
    { hostname: "Bob", pubkey: BOB, peerId: "p-b" },
  ];
  identity = { pubkey: SELF, hostname: "Me" };
  sharing = true;
  sharedPaths = ["/Shared"];
  kicks = 0;
  calls.length = 0;
  watches.length = 0;
  listResult = (remote) => (remote === "/" ? [sharedFolder] : []);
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

describe("peers are not contacted until opened", () => {
  test("listing, stat, ids and writability never send a request", async () => {
    await netFS.list("/");
    await netFS.list("/Bob");
    await netFS.list("/Bob/Shared");
    await netFS.stat("/Bob/Shared");
    await netFS.stat("/Bob/Shared/a.txt");
    await netFS.statById(`netfs:${BOB}:/Shared/a.txt`);
    await netFS.pathFor(`netfs:${BOB}:/Shared/a.txt`);
    netFS.isWritablePath("/Bob/Shared/a.txt");
    expect(await netFS.volumes("Bob")).toEqual([]);
    expect(calls).toEqual([]);
    expect(netFS.hostAt("Bob")).toMatchObject({ state: "available", permanent: false });
  });

  test("a share named by a link stats as an unmounted volume, without a request", async () => {
    expect(await netFS.stat("/Bob/Shared")).toEqual({
      id: `netfs:${BOB}:/Shared`,
      name: "Shared",
      type: "folder",
      path: "/Bob/Shared",
      icon: "px-hdd",
      volume: true,
      mounted: false,
      readOnly: false,
    });
    expect(calls).toEqual([]);
  });
});

describe("connect → volumes → mount", () => {
  test("connect is one listing of the peer's top level: its shares become volumes", async () => {
    expect(await netFS.connect("Bob")).toEqual({ ok: true });
    expect(calls).toEqual(["list b /"]);
    expect(watches).toEqual(["open b /"]);
    expect(netFS.hostAt("Bob")!.state).toBe("connected");
    expect(await netFS.list("/Bob")).toEqual([
      {
        id: `netfs:${BOB}:/Shared`,
        name: "Shared",
        type: "folder",
        path: "/Bob/Shared",
        icon: "px-hdd",
        volume: true,
        mounted: false,
        readOnly: false,
      },
    ]);
    // Volumes come from the connect's listing: no second request.
    expect(calls).toEqual(["list b /"]);
    // A share that is not mounted lists empty and is never asked for.
    expect(await netFS.list("/Bob/Shared")).toEqual([]);
    expect(calls).toEqual(["list b /"]);
  });

  test("mounting lists the share's root once and starts its pushes", async () => {
    listResult = (remote) =>
      remote === "/" ? [sharedFolder] : [{ name: "a.txt", type: "note", path: "/Shared/a.txt" }];
    await openShare();
    expect(calls).toEqual(["list b /", "list b /Shared"]);
    expect(watches).toEqual(["open b /", "open b /Shared"]);
    expect(await netFS.list("/Bob/Shared")).toEqual([
      { id: `netfs:${BOB}:/Shared/a.txt`, name: "a.txt", type: "note", path: "/Bob/Shared/a.txt" },
    ]);
    expect(netFS.mountedVolumes()).toEqual([
      {
        path: "/Neighbors/Bob/Shared",
        name: "Shared",
        hostPath: "/Neighbors/Bob",
        hostName: "Bob",
        icon: "px-hdd",
        readOnly: false,
        holders: ["user"],
      },
    ]);
  });

  test("ejecting the share stops its pushes; the last one disconnects the peer", async () => {
    await openShare();
    watches.length = 0;
    await netFS.unmountVolume("Bob", "/Shared");
    expect(watches).toEqual(["close b /Shared", "close b /"]);
    expect(netFS.hostAt("Bob")!.state).toBe("available");
    expect(netFS.mountedVolumes()).toEqual([]);
  });

  test("a peer that does not answer is an error with its reason; Try Again clears it", async () => {
    listResult = () => {
      throw Object.assign(new Error("Unable to list /"), { code: "ETIMEDOUT" });
    };
    expect(await netFS.connect("Bob")).toEqual({ error: "It did not answer in time." });
    expect(netFS.hostAt("Bob")).toMatchObject({
      state: "error",
      message: "It did not answer in time.",
    });
    expect(await netFS.list("/Bob")).toEqual([]);
    listResult = () => {
      throw Object.assign(new Error("Unable to list /"), { code: "EOFFLINE" });
    };
    expect(await netFS.connect("Bob")).toEqual({ error: "It is not online right now." });
    listResult = (remote) => (remote === "/" ? [sharedFolder] : []);
    expect(await netFS.connect("Bob")).toEqual({ ok: true });
    expect(netFS.hostAt("Bob")).toMatchObject({ state: "connected", message: null });
  });

  test("a failure inside a mounted share is reported, not an empty folder", async () => {
    await openShare();
    listResult = () => {
      throw Object.assign(new Error("Unable to list /Shared/sub"), { code: "ETIMEDOUT" });
    };
    await expect(netFS.list("/Bob/Shared/sub")).rejects.toMatchObject({ code: "ETIMEDOUT" });
  });

  test("a peer that leaves takes its mounts with it and comes back available", async () => {
    await openShare();
    roster = roster.filter((p) => p.pubkey !== BOB);
    emit(TOPIC_ROSTER_CHANGED);
    await settle();
    expect(netFS.mountedVolumes()).toEqual([]);
    roster.push({ hostname: "Bob", pubkey: BOB, peerId: "p-b2" });
    expect(netFS.hostAt("Bob")!.state).toBe("available");
  });

  test("a peer's share list changing is asked again, once", async () => {
    await netFS.connect("Bob");
    calls.length = 0;
    listResult = (remote) =>
      remote === "/" ? [sharedFolder, { name: "Photos", type: "folder", path: "/Photos" }] : [];
    shareListListener!(BOB);
    await settle();
    expect((await netFS.volumes("Bob")).map((v) => v.name)).toEqual(["Shared", "Photos"]);
    expect(calls).toEqual(["list b /"]);
  });

  test("a nested shared folder keeps its path as its volume's root", async () => {
    listResult = (remote) =>
      remote === "/" ? [{ name: "Work", type: "folder", path: "/Documents/Work" }] : [];
    await netFS.connect("Bob");
    expect(await netFS.list("/Bob")).toMatchObject([
      { name: "Work", path: "/Bob/Documents/Work", volume: true },
    ]);
    expect(await netFS.mountVolume("Bob", "/Documents/Work/a.txt")).toEqual({
      ok: true,
      path: "/Neighbors/Bob/Documents/Work",
    });
    expect(calls).toEqual(["list b /", "list b /Documents/Work"]);
  });
});

describe("explicit actions mount; nothing else does", () => {
  test("ensureMounted connects and mounts once, then costs nothing", async () => {
    expect(await ensureMounted("/Home/Documents/a.txt")).toEqual({ ok: true });
    expect(await ensureMounted("/Neighbors")).toEqual({ ok: true });
    expect(calls).toEqual([]);
    // A link or alias to a file in a peer's share: connect, then mount.
    expect(await ensureMounted("/Neighbors/Bob/Shared/a.txt")).toEqual({ ok: true });
    expect(calls).toEqual(["list b /", "list b /Shared"]);
    expect(await ensureMounted("/Neighbors/Bob/Shared/b.txt")).toEqual({ ok: true });
    expect(calls).toEqual(["list b /", "list b /Shared"]);
    // A link to a host only connects it.
    expect(await ensureMounted("/Neighbors/Carol")).toEqual({ ok: true });
    expect(calls.at(-1)).toBe("list c /");
    expect(netFS.mountedVolumes().map((v) => v.path)).toEqual(["/Neighbors/Bob/Shared"]);
  });

  test("a failure names the host's folder to show; an absent host names none", async () => {
    expect(await ensureMounted("/Neighbors/Nobody/Shared/a.txt")).toEqual({
      error: "It is not on the network right now.",
      hostPath: null,
    });
    listResult = () => {
      throw Object.assign(new Error("Unable to list /"), { code: "ETIMEDOUT" });
    };
    expect(await ensureMounted("/Neighbors/Bob/Shared/a.txt")).toEqual({
      error: "It did not answer in time.",
      hostPath: "/Neighbors/Bob",
    });
    listResult = (remote) => (remote === "/" ? [sharedFolder] : []);
    expect(await ensureMounted("/Neighbors/Bob/Gone/a.txt")).toEqual({
      error: "Bob has no volume named Gone.",
      hostPath: "/Neighbors/Bob",
    });
  });

  test("a program's hold and the user's: quitting the program leaves the user's mount", async () => {
    expect(await mountVolume("/Neighbors/Bob/Shared/cal.ics", { holder: "calendar" })).toEqual({
      ok: true,
      path: "/Neighbors/Bob/Shared",
    });
    expect(await ensureMounted("/Neighbors/Bob/Shared")).toEqual({ ok: true });
    expect(mountedVolumes.get().map((v) => v.holders)).toEqual([["calendar", "user"]]);
    await unmountVolume("/Neighbors/Bob/Shared", { holder: "calendar" });
    expect(mountedVolumes.get().map((v) => v.holders)).toEqual([["user"]]);
    // A program's mount first, then the user opens it: the user's hold
    // survives the program letting go, with no request for the open.
    await unmountVolume("/Neighbors/Bob/Shared");
    await mountVolume("/Neighbors/Bob/Shared/cal.ics", { holder: "calendar" });
    calls.length = 0;
    expect(await mountVolume("/Neighbors/Bob/Shared")).toMatchObject({ ok: true });
    expect(calls).toEqual([]);
    await unmountVolume("/Neighbors/Bob/Shared", { holder: "calendar" });
    expect(mountedVolumes.get().map((v) => v.holders)).toEqual([["user"]]);
    // Eject ends every hold.
    await mountVolume("/Neighbors/Bob/Shared", { holder: "calendar" });
    await unmountVolume("/Neighbors/Bob/Shared");
    expect(mountedVolumes.get()).toEqual([]);
    expect(netFS.hostAt("Bob")!.state).toBe("available");
  });
});

describe("this desktop's own entry", () => {
  test("is permanent: connected, its shares mounted, read from the identity", async () => {
    expect(netFS.hostAt("Me")).toMatchObject({ state: "connected", permanent: true });
    expect(await netFS.list("/Me")).toMatchObject([
      { name: "Shared", path: "/Me/Shared", volume: true, mounted: true },
    ]);
    expect(calls).toEqual([]);
    await netFS.list("/Me/Shared");
    expect(calls).toEqual(["list a /Shared"]);
    // Nothing to eject, and not listed with what you mounted.
    await netFS.unmountVolume("Me", "/Shared");
    await netFS.disconnect("Me");
    expect(netFS.hostAt("Me")!.state).toBe("connected");
    expect(netFS.mountedVolumes()).toEqual([]);
    expect(watches).toEqual([]);
  });
});

describe("netFS inside a mounted share", () => {
  test("stat reads the record with its body", async () => {
    await openShare();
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
    await openShare();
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
  test("only files directly inside a mounted share are writable", async () => {
    const { isWritablePath } = netFS;
    expect(isWritablePath("/Bob/Shared/a.txt")).toBe(false);
    await openShare();
    expect(isWritablePath("/")).toBe(false);
    expect(isWritablePath("/Bob")).toBe(false);
    expect(isWritablePath("/Bob/Shared")).toBe(false);
    expect(isWritablePath("/Bob/Shared/a.txt")).toBe(true);
    expect(isWritablePath("/Bob/Shared/sub/a.txt")).toBe(false);
    expect(isWritablePath("/Nobody/Shared/a.txt")).toBe(false);
  });

  test("write sends only type, body and creator and synthesizes the entry", async () => {
    await openShare();
    calls.length = 0;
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

  test("write refuses read-only paths, unmounted shares and offline peers", async () => {
    await expect(netFS.write("/", {})).rejects.toMatchObject({ code: "EROFS" });
    await expect(netFS.write("/Bob/Shared/a", {})).rejects.toMatchObject({
      code: "EROFS",
      message: "Read-only path: /Bob/Shared/a",
    });
    await openShare();
    await expect(netFS.write("/Bob/Shared", {})).rejects.toMatchObject({
      code: "EROFS",
      message: "Read-only path: /Bob/Shared",
    });
    await expect(netFS.write("/Nobody/Shared/a", {})).rejects.toMatchObject({
      code: "EOFFLINE",
      message: "Peer is not online",
    });
    expect(calls.filter((c) => c.startsWith("write"))).toEqual([]);
  });

  test("every other mutation is read-only", async () => {
    await openShare();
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
    // Inside a share only once it is mounted.
    expect(await netFS.statById(`netfs:${BOB}:/Shared/a.txt`)).toBeNull();
    await openShare();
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
