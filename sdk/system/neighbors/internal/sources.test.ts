import { valueText } from "../../../std/value-text.ts";
import { rejects } from "node:assert/strict";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { requiredProperty as requiredFixtureCapability } from "../../../std/testing/required.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  createNeighborSourceRegistry,
  createNeighborsFs,
  type NeighborHost,
  type NeighborRecord,
  type NeighborSource,
} from "./sources.ts";

// A host as a test writes it: its state defaults to "connected".
type TestHost = Omit<NeighborHost, "state"> & { state?: NeighborHost["state"] };

// An in-memory source: hosts are folders of files kept in a Map per host.
// Each top-level folder of a host is a volume, mounted unless unmounted.
function memorySource(
  id: string,
  opts: {
    prefix?: string;
    hosts?: TestHost[];
    async?: boolean;
    writable?: boolean;
  } = {},
) {
  const files = new Map<string, Map<string, string>>();
  const state = {
    hosts: opts.hosts ?? ([] as TestHost[]),
    unmounted: new Set<string>(),
    hostsCalls: 0,
    browses: 0,
    fail: null as Error | null,
    hang: false,
    listener: null as ((host?: string) => void) | null,
    files,
  };
  const prefix = opts.prefix ?? id + ":";
  const record = (host: string, remote: string, body?: string): NeighborRecord => ({
    id: `${prefix}${host}:${remote}`,
    name: remote.slice(remote.lastIndexOf("/") + 1),
    type: body === undefined ? "folder" : "note",
    ...(body === undefined ? {} : { body }),
    path: remote,
  });
  const withState = (h: TestHost): NeighborHost => ({ ...h, state: h.state ?? "connected" });
  const source: NeighborSource = {
    id,
    idPrefix: prefix,
    idFor: (host, remote) => `${prefix}${host}:${remote}`,
    parseId(full) {
      const rest = full.slice(prefix.length);
      const colon = rest.indexOf(":");
      return colon < 0
        ? null
        : { host: rest.slice(0, colon), remote: rest.slice(colon + 1) || "/" };
    },
    hosts() {
      state.hostsCalls++;
      if (state.fail) {
        if (opts.async) return Promise.reject(state.fail);
        throw state.fail;
      }
      if (state.hang) return new Promise(() => {});
      const hosts = state.hosts.map(withState);
      return opts.async ? Promise.resolve(hosts) : hosts;
    },
    connect() {
      return fixturePromise(() => {
        return { ok: true };
      });
    },
    disconnect() {
      return fixturePromise(() => {});
    },
    volumes(host) {
      return fixturePromise(() => {
        const tops = new Set<string>();
        for (const path of files.get(host)?.keys() ?? [])
          tops.add(
            requiredFixtureValue(path.split("/")[1], "Expected fixture value in sources.test.ts"),
          );
        return [...tops].map((name) => ({
          id: name,
          name,
          mounted: !state.unmounted.has(host + "/" + name),
        }));
      });
    },
    mountVolume(host, volume) {
      return fixturePromise(() => {
        state.unmounted.delete(host + "/" + volume);
        return { ok: true };
      });
    },
    unmountVolume(host, volume) {
      return fixturePromise(() => {
        state.unmounted.add(host + "/" + volume);
      });
    },
    browse() {
      state.browses++;
    },
    onChange(listener) {
      state.listener = listener;
      return () => {
        state.listener = null;
      };
    },
    fs: {
      list(host, remote) {
        return fixturePromise(() => {
          const dir = remote === "/" ? "/" : remote + "/";
          const out: NeighborRecord[] = [];
          for (const [path, body] of files.get(host) ?? []) {
            if (!path.startsWith(dir)) continue;
            if (path.slice(dir.length).includes("/")) continue;
            out.push(record(host, path, body));
          }
          return out;
        });
      },
      stat(host, remote) {
        return fixturePromise(() => {
          const body = files.get(host)?.get(remote);
          return body === undefined ? null : record(host, remote, body);
        });
      },
      write(host, remote, rec) {
        return fixturePromise(() => {
          const body = valueText((rec as { body?: unknown }).body ?? "");
          if (!files.has(host)) files.set(host, new Map());
          requiredFixtureValue(files.get(host), "Expected fixture value in sources.test.ts").set(
            remote,
            body,
          );
          return record(host, remote, body);
        });
      },
      mkdir(host, remote) {
        return fixturePromise(() => {
          return record(host, remote);
        });
      },
      isWritablePath: opts.writable ? (remote) => remote !== "/" : undefined,
    },
  };
  return { source, state };
}

function setup(timeout = 50) {
  const registry = createNeighborSourceRegistry();
  const invalidated: string[] = [];
  const warnings: string[] = [];
  const fs = createNeighborsFs({
    registry,
    invalidate: (path) => invalidated.push(path),
    hostsTimeoutMs: timeout,
    warn: (message) => warnings.push(message),
  });
  return { registry, fs, invalidated, warnings };
}

const settleAll = () => new Promise((r) => setTimeout(r, 0));

const names = async (fs: { list(sub: string): Promise<object[]> }) =>
  (await fs.list("/")).map((e) => (e as { name: string }).name);

describe("the neighbors composite", () => {
  test("lists hosts in registration order, each source's in its own order", async () => {
    const { registry, fs } = setup();
    const yore = memorySource("yorenet", {
      prefix: "netfs:",
      hosts: [
        { id: "me", name: "Me" },
        { id: "bob", name: "Bob" },
      ],
    });
    const mac = memorySource("mac", {
      async: true,
      hosts: [{ id: "q", name: "Quadra", icon: "px-mac" }],
    });
    registry.register(yore.source);
    registry.register(mac.source);
    expect(await fs.list("/")).toEqual([
      { id: "netfs:me:/", name: "Me", type: "folder", path: "/Me", icon: "px-computer" },
      { id: "netfs:bob:/", name: "Bob", type: "folder", path: "/Bob", icon: "px-computer" },
      { id: "mac:q:/", name: "Quadra", type: "folder", path: "/Quadra", icon: "px-mac" },
    ]);
    expect(yore.state.browses).toBe(1);
    expect(mac.state.browses).toBe(1);
  });

  test("a second source's files work end to end by path and by id", async () => {
    const { registry, fs } = setup();
    registry.register(
      memorySource("yorenet", { prefix: "netfs:", hosts: [{ id: "bob", name: "Bob" }] }).source,
    );
    const mac = memorySource("mac", {
      async: true,
      writable: true,
      hosts: [{ id: "q", name: "Quadra" }],
    });
    mac.state.files.set("q", new Map([["/HD/Read Me", "hello"]]));
    registry.register(mac.source);

    // A path lookup before any root listing still finds the async host.
    expect(await fs.stat("/Quadra")).toMatchObject({ id: "mac:q:/", path: "/Quadra" });
    expect(await fs.list("/Quadra/HD")).toEqual([
      {
        id: "mac:q:/HD/Read Me",
        name: "Read Me",
        type: "note",
        body: "hello",
        path: "/Quadra/HD/Read Me",
      },
    ]);
    expect(await fs.read("/Quadra/HD/Read Me")).toMatchObject({ body: "hello" });
    expect(fs.isWritablePath("/Quadra/HD/new")).toBe(true);
    expect(await fs.write("/Quadra/HD/new", { body: "x" })).toMatchObject({
      id: "mac:q:/HD/new",
      path: "/Quadra/HD/new",
    });
    expect(
      requiredFixtureValue(
        mac.state.files.get("q"),
        "Expected fixture value in sources.test.ts",
      ).get("/HD/new"),
    ).toBe("x");
    expect(await fs.mkdir("/Quadra/HD/Folder")).toMatchObject({ path: "/Quadra/HD/Folder" });

    expect(fs.ownsId("mac:q:/HD/new")).toBe(true);
    expect(fs.ownsId("netfs:")).toBe(true);
    expect(fs.ownsId("other:q")).toBe(false);
    expect(await fs.pathFor("mac:q:/HD/new")).toBe("/Quadra/HD/new");
    expect(await fs.pathFor("mac:q:/")).toBe("/Quadra");
    expect(await fs.statById("mac:q:/HD/new")).toMatchObject({ body: "x", path: "/Quadra/HD/new" });
    expect(await fs.statById("mac:gone:/")).toBeNull();
    expect(await fs.pathFor("netfs:")).toBe("/");
  });

  test("refuses what a source does not do, and moves between hosts", async () => {
    const { registry, fs } = setup();
    registry.register(
      memorySource("yorenet", { prefix: "netfs:", hosts: [{ id: "bob", name: "Bob" }] }).source,
    );
    const mac = memorySource("mac", {
      writable: true,
      hosts: [
        { id: "q", name: "Quadra" },
        { id: "p", name: "Plus" },
      ],
    });
    registry.register(mac.source);
    await rejects(fs.remove("/Quadra/HD/a"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    await rejects(fs.move("/Quadra/HD/a", "/Plus/HD/a"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    await rejects(fs.mkdir("/Quadra"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    await rejects(fs.write("/Bob/Shared/a", {}), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
    await rejects(fs.writeById("mac:q:/HD/a"), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
  });

  test("a later source's colliding host gets the source's suffix and keeps it", async () => {
    const { registry, fs } = setup();
    const yore = memorySource("yorenet", { prefix: "netfs:", hosts: [{ id: "bob", name: "Bob" }] });
    const mac = memorySource("mac", {
      hosts: [
        { id: "m1", name: "Bob" },
        { id: "m2", name: "Bob" },
        { id: "m3", name: "Quadra" },
      ],
    });
    registry.register(yore.source);
    registry.register(mac.source);
    expect(await names(fs)).toEqual(["Bob", "Bob·mac", "Bob·mac·2", "Quadra"]);
    expect(await fs.pathFor("mac:m1:/x")).toBe("/Bob·mac/x");

    // The YoreNet Bob leaves: the Macs keep their segments while listed.
    yore.state.hosts = [];
    expect(await names(fs)).toEqual(["Bob·mac", "Bob·mac·2", "Quadra"]);

    // A Mac that leaves and comes back starts over with its bare name.
    mac.state.hosts = [{ id: "m3", name: "Quadra" }];
    expect(await names(fs)).toEqual(["Quadra"]);
    mac.state.hosts = [
      { id: "m1", name: "Bob" },
      { id: "m3", name: "Quadra" },
    ];
    expect(await names(fs)).toEqual(["Bob", "Quadra"]);

    // An earlier source never yields its name: the Mac moves aside.
    yore.state.hosts = [{ id: "bob", name: "Bob" }];
    expect(await names(fs)).toEqual(["Bob", "Bob·mac", "Quadra"]);
    expect(await fs.stat("/Bob")).toMatchObject({ id: "netfs:bob:/" });
  });

  test("a failing source is left out and reported once", async () => {
    const { registry, fs, warnings } = setup();
    registry.register(
      memorySource("yorenet", { prefix: "netfs:", hosts: [{ id: "bob", name: "Bob" }] }).source,
    );
    const broken = memorySource("broken", { hosts: [{ id: "x", name: "X" }] });
    const rejecting = memorySource("rejecting", { async: true, hosts: [{ id: "y", name: "Y" }] });
    broken.state.fail = new Error("boom");
    rejecting.state.fail = new Error("nope");
    registry.register(broken.source);
    registry.register(rejecting.source);
    expect(await names(fs)).toEqual(["Bob"]);
    expect(await names(fs)).toEqual(["Bob"]);
    expect(fs.isWritablePath("/Bob/Shared/a")).toBe(false);
    expect(warnings.filter((w) => w.includes("broken"))).toHaveLength(1);
    expect(warnings.filter((w) => w.includes("rejecting"))).toHaveLength(1);
    broken.state.fail = null;
    expect(await names(fs)).toEqual(["Bob", "X"]);
  });

  test("a hanging source does not stall the root, and relists when it answers", async () => {
    const { registry, fs, invalidated, warnings } = setup(30);
    registry.register(
      memorySource("yorenet", { prefix: "netfs:", hosts: [{ id: "bob", name: "Bob" }] }).source,
    );
    let answer: (hosts: NeighborHost[]) => void = () => {};
    const slow: NeighborSource = {
      ...memorySource("slow").source,
      hosts: () => new Promise((r) => (answer = r)),
    };
    registry.register(slow);
    invalidated.length = 0;
    const started = Date.now();
    expect(await names(fs)).toEqual(["Bob"]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(warnings).toHaveLength(1);
    answer([{ id: "s", name: "Slowpoke" }]);
    await new Promise((r) => setTimeout(r, 0));
    expect(invalidated).toEqual(["/Neighbors"]);
    expect(await names(fs)).toEqual(["Bob", "Slowpoke"]);
  });

  test("a source that never answers costs one timeout, and recovers on a change", async () => {
    const { registry, fs, warnings } = setup(200);
    registry.register(
      memorySource("yorenet", { prefix: "netfs:", hosts: [{ id: "bob", name: "Bob" }] }).source,
    );
    const stuck = memorySource("stuck", { async: true, hosts: [{ id: "s", name: "Stuck" }] });
    stuck.state.hang = true;
    registry.register(stuck.source);
    let started = Date.now();
    expect(await names(fs)).toEqual(["Bob"]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    // The call is still pending: later listings and lookups do not wait again.
    started = Date.now();
    expect(await names(fs)).toEqual(["Bob"]);
    expect(await fs.stat("/Nowhere")).toBeNull();
    expect(Date.now() - started).toBeLessThan(150);
    expect(warnings).toHaveLength(1);
    // The source announces a change: the stuck call is dropped and it is asked again.
    stuck.state.hang = false;
    requiredFixtureCapability(stuck.state, "listener", "Missing fixture capability")["listener"]();
    await new Promise((r) => setTimeout(r, 0));
    expect(await names(fs)).toEqual(["Bob", "Stuck"]);
  });

  test("registering, unregistering and changes invalidate /Neighbors and the host", async () => {
    const { registry, fs, invalidated } = setup();
    registry.register(
      memorySource("yorenet", { prefix: "netfs:", hosts: [{ id: "bob", name: "Bob" }] }).source,
    );
    const mac = memorySource("mac", { hosts: [{ id: "q", name: "Quadra" }] });
    invalidated.length = 0;
    const unregister = registry.register(mac.source);
    expect(invalidated).toEqual(["/Neighbors"]);
    expect(await names(fs)).toEqual(["Bob", "Quadra"]);

    invalidated.length = 0;
    requiredFixtureCapability(mac.state, "listener", "Missing fixture capability")["listener"]("q");
    expect(invalidated).toEqual(["/Neighbors", "/Neighbors/Quadra"]);

    invalidated.length = 0;
    unregister();
    expect(invalidated).toEqual(["/Neighbors", "/Neighbors/Quadra"]);
    expect(mac.state.listener).toBeNull();
    expect(await names(fs)).toEqual(["Bob"]);
    expect(await fs.stat("/Quadra")).toBeNull();
    expect(fs.ownsId("mac:q:/")).toBe(false);
  });

  test("only a root listing browses; lookups and stats never do", async () => {
    const { registry, fs } = setup();
    const yore = memorySource("yorenet", { prefix: "netfs:", hosts: [{ id: "bob", name: "Bob" }] });
    const mac = memorySource("mac", { async: true, hosts: [{ id: "q", name: "Quadra" }] });
    registry.register(yore.source);
    registry.register(mac.source);
    await fs.stat("/");
    await fs.stat("/Quadra");
    await fs.list("/Bob");
    await fs.pathFor("mac:q:/");
    fs.isWritablePath("/Quadra/x/y");
    expect(yore.state.browses + mac.state.browses).toBe(0);
  });

  test("a YoreNet path never asks a later source", async () => {
    const { registry, fs } = setup();
    const yore = memorySource("yorenet", { prefix: "netfs:", hosts: [{ id: "bob", name: "Bob" }] });
    const mac = memorySource("mac", { hosts: [{ id: "q", name: "Quadra" }] });
    registry.register(yore.source);
    registry.register(mac.source);
    await fs.stat("/Bob");
    await fs.pathFor("netfs:bob:/x");
    expect(mac.state.hostsCalls).toBe(0);
  });

  test("only a mounted, writable volume of a listed host is writable", async () => {
    const { registry, fs } = setup();
    const mac = memorySource("mac", { writable: true, hosts: [{ id: "q", name: "Quadra" }] });
    mac.state.files.set("q", new Map([["/HD/a", "x"]]));
    registry.register(mac.source);
    const isWritablePath = fs.isWritablePath.bind(undefined);
    // Nothing is cached before the host's volumes have been asked for.
    expect(isWritablePath("/Quadra/HD/new")).toBe(false);
    await fs.list("/Quadra");
    expect(isWritablePath("/Quadra/HD/new")).toBe(true);
    // Never a volume's own folder, a host, the root or a segment nobody lists.
    expect(isWritablePath("/Quadra/HD")).toBe(false);
    expect(isWritablePath("/Quadra")).toBe(false);
    expect(isWritablePath("/")).toBe(false);
    expect(isWritablePath("/Gone/Shared/a")).toBe(false);
    // An unlisted host is offline; an unmounted volume is read-only.
    await rejects(fs.write("/Gone/Shared/a", {}), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EOFFLINE" });
      return true;
    });
    await fs.unmountVolume("Quadra", "/HD");
    expect(isWritablePath("/Quadra/HD/new")).toBe(false);
    await rejects(fs.write("/Quadra/HD/new", {}), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EROFS" });
      return true;
    });
  });

  test("a host's status: state, message and a connecting overlay", async () => {
    const { registry, fs, invalidated } = setup();
    const yore = memorySource("yorenet", { prefix: "netfs:", hosts: [{ id: "bob", name: "Bob" }] });
    let release = () => {};
    const mac = memorySource("mac", {
      hosts: [{ id: "q", name: "Quadra", state: "available", icon: "px-mac" }],
    });
    const connects: string[] = [];
    registry.register(yore.source);
    registry.register({
      ...mac.source,
      connect(host) {
        connects.push(host);
        return new Promise((resolve) => {
          release = () => {
            mac.state.hosts = [{ id: "q", name: "Quadra", state: "connected", icon: "px-mac" }];
            resolve({ ok: true });
          };
        });
      },
    });
    expect(fs.hostAt("Bob")).toMatchObject({ state: "connected", sourceId: "yorenet" });
    expect(fs.hostAt("Quadra")).toMatchObject({
      state: "available",
      path: "/Neighbors/Quadra",
      icon: "px-mac",
      message: null,
    });
    expect(fs.hostAt("Nobody")).toBeNull();
    expect(fs.hostStatuses().map((h) => h.segment)).toEqual(["Bob", "Quadra"]);
    const done = fs.connect("Quadra");
    await settleAll();
    expect(
      requiredFixtureValue(fs.hostAt("Quadra"), "Expected fixture value in sources.test.ts").state,
    ).toBe("connecting");
    expect(invalidated).toContain("/Neighbors/Quadra");
    release();
    expect(await done).toEqual({ ok: true });
    expect(
      requiredFixtureValue(fs.hostAt("Quadra"), "Expected fixture value in sources.test.ts").state,
    ).toBe("connected");
    expect(connects).toEqual(["q"]);
  });

  test("a host that needs a connection lists nothing until connected, and nothing connects it", async () => {
    const { registry, fs } = setup();
    const mac = memorySource("mac", { hosts: [{ id: "q", name: "Quadra", state: "available" }] });
    mac.state.files.set("q", new Map([["/HD", undefined as unknown as string]]));
    let connects = 0;
    registry.register({
      ...mac.source,
      connect() {
        return fixturePromise(() => {
          connects++;
          return { ok: true };
        });
      },
    });
    expect(await fs.list("/Quadra")).toEqual([]);
    await fs.stat("/Quadra");
    await fs.stat("/Quadra/HD");
    await fs.list("/");
    await fs.pathFor("mac:q:/HD");
    await fs.statById("mac:q:/HD");
    fs.isWritablePath("/Quadra/HD/a");
    expect(connects).toBe(0);
  });

  test("thumbnails come from a source that has them, for files in a mounted volume", async () => {
    const { registry, fs } = setup();
    const bob = memorySource("yorenet", {
      prefix: "netfs:",
      hosts: [
        { id: "bob", name: "Bob" },
        { id: "eve", name: "Eve", state: "available" },
      ],
    });
    bob.state.files.set("bob", new Map([["/Shared/a.png", "a"]]));
    const mac = memorySource("mac", { hosts: [{ id: "q", name: "Quadra" }] });
    mac.state.files.set("q", new Map([["/HD/b.png", "b"]]));
    const picture = new Blob(["picture"]);
    const asked: string[] = [];
    registry.register({
      ...bob.source,
      fs: {
        ...bob.source.fs,
        thumbnail(host, remote, ask) {
          asked.push(`${host}${remote} ${String(ask.px)}`);
          return Promise.resolve(picture);
        },
      },
    });
    registry.register(mac.source);
    const ask = { type: "image", px: 40, signal: new AbortController().signal };
    expect(await fs.thumbnail("/Bob/Shared/a.png", ask)).toBe(picture);
    // None at all where nothing makes one: null, so nobody reads the file for it.
    for (const path of ["/Quadra/HD/b.png", "/", "/Bob", "/Bob/Shared", "/Nobody/x", "/Eve/a"])
      expect(await fs.thumbnail(path, ask)).toBeNull();
    await fs.unmountVolume("Bob", "/Shared");
    expect(await fs.thumbnail("/Bob/Shared/a.png", ask)).toBeNull();
    expect(asked).toEqual(["bob/Shared/a.png 40"]);
  });

  test("every neighbor's files are on another computer, and say so", () => {
    expect(setup().fs.elsewhere).toBe(true);
  });

  test("the start of a file comes from a source that has it, for mounted volumes", async () => {
    const { registry, fs } = setup();
    const bob = memorySource("yorenet", {
      prefix: "netfs:",
      hosts: [{ id: "bob", name: "Bob" }],
    });
    bob.state.files.set("bob", new Map([["/Shared/a", "a"]]));
    const mac = memorySource("mac", { hosts: [{ id: "q", name: "Quadra" }] });
    mac.state.files.set("q", new Map([["/HD/b", "b"]]));
    const readHead = (host: string, remote: string, count: number) =>
      Promise.resolve(new TextEncoder().encode(`${host}${remote} ${String(count)}`));
    registry.register({ ...bob.source, fs: { ...bob.source.fs, readHead } });
    registry.register(mac.source);
    await fs.volumes("Bob");
    await fs.volumes("Quadra");
    const head = await fs.headReader("/Bob/Shared/a")?.(9);
    expect(new TextDecoder().decode(head ?? undefined)).toBe("bob/Shared/a 9");
    // Everything else is read as it always was.
    for (const path of ["/Quadra/HD/b", "/", "/Bob", "/Bob/Shared", "/Nobody/x"])
      expect(fs.headReader(path)).toBeNull();
    await fs.unmountVolume("Bob", "/Shared");
    expect(fs.headReader("/Bob/Shared/a")).toBeNull();
  });

  test("the registry refuses clashing ids and prefixes", () => {
    const registry = createNeighborSourceRegistry();
    registry.register(memorySource("yorenet", { prefix: "netfs:" }).source);
    expect(() => registry.register(memorySource("yorenet", { prefix: "x:" }).source)).toThrow();
    expect(() => registry.register(memorySource("a", { prefix: "netfs:a" }).source)).toThrow();
    expect(() => registry.register(memorySource("b", { prefix: "net" }).source)).toThrow();
    expect(() => registry.register(memorySource("c", { prefix: "listing:" }).source)).toThrow();
    const off = registry.register(memorySource("mac", { prefix: "atalk:" }).source);
    expect(registry.sources().map((s) => s.id)).toEqual(["yorenet", "mac"]);
    off();
    off();
    expect(registry.sources().map((s) => s.id)).toEqual(["yorenet"]);
  });

  test("a source without the whole contract is refused", () => {
    const registry = createNeighborSourceRegistry();
    for (const member of ["connect", "disconnect", "volumes", "mountVolume", "unmountVolume"]) {
      const { source } = memorySource("half", { prefix: "half:" });
      const partial = { ...source, [member]: undefined } as unknown as NeighborSource;
      expect(() => registry.register(partial)).toThrow(
        "Neighbor source half needs " + member + "()",
      );
    }
    expect(registry.sources()).toEqual([]);
  });
});
