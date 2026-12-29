import { rejects } from "node:assert/strict";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { requiredProperty as requiredFixtureCapability } from "../../../std/testing/required.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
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
let statResult: () => unknown = () => null;
let shareListListener: ((pubkey: string) => void) | null = null;

const unproven: { hostname: string; pubkey: string; standing: "old" | "failed" }[] = [];
await mock.module("./lobby.ts", () => ({
  getRoster: () => roster,
  getUnproven: () => unproven,
}));
await mock.module("../identity.ts", () => ({
  getIdentitySync: () => identity,
  getSharingEnabledSync: () => sharing,
  getSharedPathsSync: () => sharedPaths,
}));
await mock.module("./bootstrap.ts", () => ({
  ensureNetworkForBrowse: () => {
    kicks++;
  },
}));
await mock.module("./client.ts", () => ({
  list: (pubkey: string, remote: string) => {
    return fixturePromise(() => {
      calls.push(`list ${pubkey.slice(0, 1)} ${remote}`);
      return listResult(remote);
    });
  },
  stat: (pubkey: string, remote: string) => {
    return fixturePromise(() => {
      calls.push(`stat ${pubkey.slice(0, 1)} ${remote}`);
      return statResult();
    });
  },
  read: (pubkey: string, remote: string) => {
    return fixturePromise(() => {
      calls.push(`read ${pubkey.slice(0, 1)} ${remote}`);
      return readResult();
    });
  },
  // An older neighbor: it takes no files in pieces.
  openPut: () => fixturePromise(() => null),
  write: (pubkey: string, remote: string, payload: unknown) => {
    return fixturePromise(() => {
      calls.push(`write ${pubkey.slice(0, 1)} ${remote} ${JSON.stringify(payload)}`);
    });
  },
  watchOpen: (pubkey: string, path: string) => {
    watches.push(`open ${pubkey.slice(0, 1)} ${path}`);
  },
  watchClose: (pubkey: string, path: string) => {
    return fixturePromise(() => {
      watches.push(`close ${pubkey.slice(0, 1)} ${path}`);
    });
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
requiredFixtureCapability(yoreNetSource, "onChange", "Missing fixture capability")["onChange"](
  () => {},
);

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
  statResult = () => null;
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
    expect(
      (await netFS.list("/")).map((e) => {
        const name: unknown = Reflect.get(e, "name");
        return name;
      }),
    ).toEqual(["Bob", "Carol"]);
  });

  test("suffixes the hostname of the computer that came with it later", async () => {
    roster.push({ hostname: "Bob", pubkey: DAVE, peerId: "p-d" });
    const names = (await netFS.list("/")).map((e) => {
      const name: unknown = Reflect.get(e, "name");
      return name;
    });
    expect(names).toEqual(["Me", "Bob·0000", "Bob", "Carol"]);
    expect(folderNameForPubkey(DAVE)).toBe("Bob·0000");
    expect(folderNameForPubkey(BOB)).toBe("Bob");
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
    expect(
      requiredFixtureValue(netFS.hostAt("Bob"), "Expected fixture value in netfs.test.ts").state,
    ).toBe("connected");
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
    expect(
      requiredFixtureValue(netFS.hostAt("Bob"), "Expected fixture value in netfs.test.ts").state,
    ).toBe("available");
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
    await rejects(netFS.list("/Bob/Shared/sub"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "ETIMEDOUT" });
      return true;
    });
  });

  test("a peer that leaves takes its mounts with it and comes back available", async () => {
    await openShare();
    roster = roster.filter((p) => p.pubkey !== BOB);
    emit(TOPIC_ROSTER_CHANGED);
    await settle();
    expect(netFS.mountedVolumes()).toEqual([]);
    roster.push({ hostname: "Bob", pubkey: BOB, peerId: "p-b2" });
    expect(
      requiredFixtureValue(netFS.hostAt("Bob"), "Expected fixture value in netfs.test.ts").state,
    ).toBe("available");
  });

  test("a peer's share list changing is asked again, once", async () => {
    await netFS.connect("Bob");
    calls.length = 0;
    listResult = (remote) =>
      remote === "/" ? [sharedFolder, { name: "Photos", type: "folder", path: "/Photos" }] : [];
    requiredFixtureValue(shareListListener, "Expected fixture value in netfs.test.ts")(BOB);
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
    expect(
      requiredFixtureValue(netFS.hostAt("Bob"), "Expected fixture value in netfs.test.ts").state,
    ).toBe("available");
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
    expect(
      requiredFixtureValue(netFS.hostAt("Me"), "Expected fixture value in netfs.test.ts").state,
    ).toBe("connected");
    expect(netFS.mountedVolumes()).toEqual([]);
    expect(watches).toEqual([]);
  });
});

describe("netFS inside a mounted share", () => {
  test("stat says what a file is and fetches none of it; read has its body", async () => {
    await openShare();
    const file = { id: "x", name: "a.txt", type: "note", path: "/Shared/a.txt" };
    statResult = () => file;
    readResult = () => ({ ...file, body: "yo", text: true });
    calls.length = 0;
    const seen = { ...file, id: `netfs:${BOB}:/Shared/a.txt`, path: "/Bob/Shared/a.txt" };
    expect(await netFS.stat("/Bob/Shared/a.txt")).toEqual(seen);
    expect(await netFS.statById(seen.id)).toEqual(seen);
    expect(calls).toEqual(["stat b /Shared/a.txt", "stat b /Shared/a.txt"]);
    expect(await netFS.read("/Bob/Shared/a.txt")).toEqual({ ...seen, body: "yo" });
    expect(await netFS.readById(seen.id)).toEqual({ ...seen, body: "yo" });
  });

  test("an alias is looked up with where it leads: into that neighbor's folder there", async () => {
    await openShare();
    let target: unknown;
    const file = { name: "to", type: "alias", path: "/Shared/to" };
    statResult = () => file;
    readResult = () => ({ ...file, target });
    const leads = async (to: unknown) => {
      target = to;
      return (await netFS.stat("/Bob/Shared/to")) as { target?: unknown };
    };
    expect(await leads("/Shared/x")).toMatchObject({ target: "/Neighbors/Bob/Shared/x" });
    expect(await leads("/Home/Shared/x")).toMatchObject({ target: "/Neighbors/Bob/Shared/x" });
    // Never to a file of this computer, whatever it is called.
    for (const other of ["/Home/x", "/Home/Documents/x", "/Neighbors/Me/Shared/x", "/Apps/x"])
      expect(await leads(other)).not.toHaveProperty("target");
  });

  test("so is a shortcut, to a web page and to no app", async () => {
    await openShare();
    const file = { name: "web", type: "shortcut", path: "/Shared/web" };
    statResult = () => file;
    readResult = () => ({ ...file, target: "https://example.com/" });
    expect(await netFS.stat("/Bob/Shared/web")).toMatchObject({ target: "https://example.com/" });
    readResult = () => ({ ...file, target: "buzz:join" });
    expect(await netFS.stat("/Bob/Shared/web")).not.toHaveProperty("target");
  });

  test("a record naming a file of this site is not one a neighbor can send", async () => {
    await openShare();
    const file = { name: "a.txt", type: "txt", path: "/Shared/a.txt" };
    const sent = { ...file, file: "https://example.com/a", appId: "x" };
    const id = `netfs:${BOB}:/Shared/a.txt`;
    const seen = { ...file, id, path: "/Bob/Shared/a.txt" };
    statResult = () => sent;
    readResult = () => ({ ...sent, body: "yo", text: true });
    expect(await netFS.stat("/Bob/Shared/a.txt")).toEqual(seen);
    expect(await netFS.read("/Bob/Shared/a.txt")).toEqual({ ...seen, body: "yo" });
    // An older host gives nothing but the address: that is no empty file.
    readResult = () => ({ ...sent, body: null });
    await rejects(netFS.read("/Bob/Shared/a.txt"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "ENOTSUP" });
      return true;
    });
  });

  test("ENOENT is null, other errors propagate, read of nothing throws", async () => {
    await openShare();
    readResult = () => {
      throw Object.assign(new Error("gone"), { code: "ENOENT" });
    };
    expect(await netFS.stat("/Bob/Shared/x")).toBeNull();
    await rejects(netFS.read("/Bob/Shared/x"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({
        code: "ENOENT",
        message: "No such file: /Bob/Shared/x",
      });
      return true;
    });
    statResult = () => {
      throw Object.assign(new Error("slow"), { code: "ETIMEDOUT" });
    };
    await rejects(netFS.stat("/Bob/Shared/x"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "ETIMEDOUT" });
      return true;
    });
  });
});

describe("netFS writes", () => {
  test("only files directly inside a mounted share are writable", async () => {
    const isWritablePath = netFS.isWritablePath.bind(undefined);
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
    // Without content it would be an empty file there.
    await rejects(netFS.write("/Bob/Shared/b", {}), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "ENOTSUP" });
      return true;
    });
    expect(calls).toHaveLength(1);
  });

  test("a file kept as bytes arrives whole, or is refused before anything is sent", async () => {
    await openShare();
    calls.length = 0;
    const png = new Uint8Array([137, 80, 78, 71, 0, 255]);
    const sent = async (name: string, record: object) => {
      calls.length = 0;
      await netFS.write(`/Bob/Shared/${name}`, record);
      return JSON.parse(calls[0]?.replace(/^write b [^ ]+ /, "") ?? "null") as unknown;
    };
    const body = `data:image/png;base64,${btoa(String.fromCharCode(...png))}`;
    const type = "image/png";
    expect(await sent("a.png", { type: "image", blob: new Blob([png], { type }) })).toEqual({
      type: "image",
      body,
    });
    // In the parts openWrite saves, and of no type but what its name says.
    const parts = [new Blob([png.slice(0, 2)]), new Blob([png.slice(2)])];
    expect(await sent("b.png", { type: "file", blobs: parts })).toEqual({ type: "file", body });
    expect(await sent("c.txt", { type: "txt", blob: new Blob(["Milk é"]) })).toEqual({
      type: "txt",
      body: "Milk é",
    });
    calls.length = 0;
    const refused = (name: string, record: object) =>
      netFS.write(`/Bob/Shared/${name}`, record).then(
        () => "sent",
        (error: unknown) => (error as { code?: string }).code,
      );
    expect(await refused("d.pdf", { type: "file", blob: new Blob([png]) })).toBe("ENOTSUP");
    expect(await refused("e", { type: "file", blob: new Blob(["data:text/plain,x"]) })).toBe(
      "ENOTSUP",
    );
    const large = new Blob([new Uint8Array(800_000)]);
    expect(await refused("f.png", { type: "image", blob: large })).toBe("ETOOBIG");
    expect(await refused("g.txt", { type: "txt", body: "x".repeat(1024 * 1024 + 1) })).toBe(
      "ETOOBIG",
    );
    expect(await refused("h", { type: "alias", target: "/Home/x" })).toBe("ENOTSUP");
    expect(calls).toEqual([]);
  });

  test("write refuses read-only paths, unmounted shares and offline peers", async () => {
    await rejects(netFS.write("/", {}), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    await rejects(netFS.write("/Bob/Shared/a", {}), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({
        code: "EROFS",
        message: "Read-only path: /Bob/Shared/a",
      });
      return true;
    });
    await openShare();
    await rejects(netFS.write("/Bob/Shared", {}), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({
        code: "EROFS",
        message: "Read-only path: /Bob/Shared",
      });
      return true;
    });
    await rejects(netFS.write("/Nobody/Shared/a", {}), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({
        code: "EOFFLINE",
        message: "Peer is not online",
      });
      return true;
    });
    expect(calls.filter((c) => c.startsWith("write"))).toEqual([]);
  });

  test("every other mutation is read-only", async () => {
    await openShare();
    await rejects(netFS.mkdir("/Bob/Shared/d"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    await rejects(netFS.patch("/Bob/Shared/a"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    await rejects(netFS.move("/Bob/Shared/a"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    await rejects(netFS.remove("/Bob/Shared/a"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    const id = `netfs:${BOB}:/Shared/a`;
    await rejects(netFS.writeById(id), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({
        message: `Read-only path: id ${id}`,
      });
      return true;
    });
    await rejects(netFS.patchById(id), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    await rejects(netFS.removeById(id), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    await rejects(netFS.renameById(id), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
  });
});

describe("netFS ids", () => {
  test("owns netfs: ids only", () => {
    expect(netFS.name).toBe("neighbors");
    expect(netFS.ownsId("netfs:")).toBe(true);
    expect(netFS.ownsId(`netfs:${BOB}:/x`)).toBe(true);
    expect(netFS.ownsId("listing:/Apps")).toBe(false);
    expect(netFS.ownsId("1234")).toBe(false);
  });

  test("statById and pathFor resolve the current host name", async () => {
    expect(await netFS.statById("netfs:")).toMatchObject({ id: "netfs:", path: "/" });
    expect(await netFS.statById(`netfs:${BOB}:/`)).toMatchObject({ path: "/Bob", name: "Bob" });
    statResult = () => ({ name: "a.txt", type: "note", path: "/Shared/a.txt" });
    // Inside a share only once it is mounted.
    expect(await netFS.statById(`netfs:${BOB}:/Shared/a.txt`)).toBeNull();
    await openShare();
    expect(await netFS.statById(`netfs:${BOB}:/Shared/a.txt`)).toMatchObject({
      id: `netfs:${BOB}:/Shared/a.txt`,
      path: "/Bob/Shared/a.txt",
    });
    expect(await netFS.statById(`netfs:${"9".repeat(64)}:/`)).toBeNull();
    expect(await netFS.statById("netfs:nocolon")).toBeNull();
    await rejects(netFS.readById(`netfs:${"9".repeat(64)}:/`), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({
        code: "ENOENT",
      });
      return true;
    });
    expect(await netFS.pathFor("netfs:")).toBe("/");
    expect(await netFS.pathFor(`netfs:${BOB}:/`)).toBe("/Bob");
    expect(await netFS.pathFor(`netfs:${BOB}:/Shared/a`)).toBe("/Bob/Shared/a");
    expect(await netFS.pathFor(`netfs:${"9".repeat(64)}:/`)).toBeNull();
    expect(await netFS.pathFor("bogus")).toBeNull();
  });

  test("a renamed peer keeps its ids", async () => {
    requiredFixtureValue(roster[1], "Expected fixture value in netfs.test.ts").hostname = "Robert";
    expect(await netFS.pathFor(`netfs:${BOB}:/Shared`)).toBe("/Robert/Shared");
    expect(folderNameForPubkey(BOB)).toBe("Robert");
  });
});
