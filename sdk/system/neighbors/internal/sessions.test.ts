import { rejects } from "node:assert/strict";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { requiredProperty as requiredFixtureCapability } from "../../../std/testing/required.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createDemoSource, demoStreamByte } from "./demo-source.ts";
import {
  createNeighborSourceRegistry,
  createNeighborsFs,
  type NeighborCredentials,
  type NeighborMountedVolume,
  type NeighborSignInRequest,
  type NeighborSource,
} from "./sources.ts";

function setup(opts: { dropAfterMs?: number } = {}) {
  const registry = createNeighborSourceRegistry();
  const notices: string[] = [];
  const mountedChanges: NeighborMountedVolume[][] = [];
  const demo = createDemoSource({ latencyMs: 0, ...opts });
  const calls: string[] = [];
  // Every session call the composite makes, recorded.
  const spied: NeighborSource = {
    ...demo,
    connect: (host, creds) => {
      calls.push(`connect ${host} ${creds?.method ?? "-"}`);
      return requiredFixtureCapability(demo, "connect", "Missing fixture capability")["connect"](
        host,
        creds,
      );
    },
    mountVolume: (host, vol, pw) => {
      calls.push(`mount ${host} ${vol}`);
      return requiredFixtureCapability(demo, "mountVolume", "Missing fixture capability")[
        "mountVolume"
      ](host, vol, pw);
    },
  };
  registry.register(spied);
  const fs = createNeighborsFs({
    registry,
    invalidate: () => {},
    notice: (t) => notices.push(t),
    onMountedChange: (v) => mountedChanges.push(v),
  });
  return { fs, notices, mountedChanges, calls };
}

// A source with one connected host ("Bob") whose one volume is "/Shared",
// mounted from the start; `permanent` makes Bob this desktop's own entry.
function shareSource(opts: { permanent?: boolean } = {}): NeighborSource {
  let mounted = true;
  return {
    id: "yorenet",
    idPrefix: "netfs:",
    idFor: (h, r) => `netfs:${h}:${r}`,
    parseId: () => null,
    hosts: () => [{ id: "b", name: "Bob", state: "connected", permanent: opts.permanent }],
    connect: () => fixturePromise(() => ({ ok: true })),
    disconnect: () => {
      return fixturePromise(() => {});
    },
    volumes: () =>
      fixturePromise(() => [{ id: "/Shared", name: "Shared", root: "/Shared", mounted }]),
    mountVolume: () => {
      return fixturePromise(() => {
        mounted = true;
        return { ok: true };
      });
    },
    unmountVolume: () => {
      return fixturePromise(() => {
        mounted = false;
      });
    },
    fs: { list: () => fixturePromise(() => []), stat: () => fixturePromise(() => null) },
  };
}

const settle = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function asker(answers: (NeighborCredentials | null)[]) {
  const asked: NeighborSignInRequest[] = [];
  return {
    asked,
    ask: (request: NeighborSignInRequest) => {
      return fixturePromise(() => {
        asked.push(request);
        return answers.shift() ?? null;
      });
    },
  };
}

const user = (name: string, password: string): NeighborCredentials => ({
  method: "password",
  user: name,
  password,
});

let logSpies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const s of logSpies) s.mockRestore();
  logSpies = [];
});

describe("connecting", () => {
  test("nothing but connect opens a session", async () => {
    const { fs, calls } = setup();
    for (const p of ["/", "/Quadra 650", "/Quadra 650/Projects", "/Quadra 650/Projects/a.txt"]) {
      await fs.list(p);
      await fs.stat(p);
      fs.isWritablePath(p);
    }
    await fs.pathFor("demo:q650:/Projects");
    await fs.statById("demo:q650:/Projects/Newsletter.txt");
    await fs.volumes("Quadra 650");
    expect(fs.volumeAt("Quadra 650", "/Projects")).toBeNull();
    expect(calls).toEqual([]);
    expect(await fs.list("/Quadra 650")).toEqual([]);
    expect(fs.hostAt("Quadra 650")).toMatchObject({
      state: "available",
      signIn: ["password"],
      permanent: false,
      icon: "px-retro-pc",
    });
  });

  test("a guest host connects silently and lists its volumes", async () => {
    const { fs, calls } = setup();
    const { ask, asked } = asker([]);
    expect(await fs.connect("Front Desk SE30", { ask })).toEqual({ ok: true });
    expect(asked).toEqual([]);
    expect(calls).toEqual(["connect se30 guest"]);
    expect(await fs.list("/Front Desk SE30")).toEqual([
      {
        id: "demo:se30:/Front Desk",
        name: "Front Desk",
        type: "folder",
        path: "/Front Desk SE30/Front Desk",
        icon: "px-hdd",
        volume: true,
        mounted: true,
        readOnly: false,
      },
      {
        id: "demo:se30:/Forms",
        name: "Forms",
        type: "folder",
        path: "/Front Desk SE30/Forms",
        icon: "px-hdd",
        volume: true,
        mounted: true,
        readOnly: true,
      },
    ]);
    expect(
      (await fs.list("/Front Desk SE30/Front Desk")).map((r) => (r as { name: string }).name),
    ).toEqual(["Visitors.txt", "Badges", "Lobby Tour.mov"]);
    expect(fs.isWritablePath("/Front Desk SE30/Front Desk/new.txt")).toBe(true);
    expect(fs.isWritablePath("/Front Desk SE30/Forms/new.txt")).toBe(false);
  });

  test("a password host asks, shows a refusal with the name kept, then connects", async () => {
    const { fs } = setup();
    const { ask, asked } = asker([user("demo", "nope"), user("demo", "yore")]);
    expect(await fs.connect("Quadra 650", { ask })).toEqual({ ok: true });
    expect(asked.map((a) => [a.methods, a.notice, a.refused, a.user])).toEqual([
      [["password"], "Quadra 650 sends passwords unencrypted.", null, null],
      [
        ["password"],
        "Quadra 650 sends passwords unencrypted.",
        "The name or password is not correct.",
        "demo",
      ],
    ]);
    expect(
      requiredFixtureValue(fs.hostAt("Quadra 650"), "Expected fixture value in sessions.test.ts")
        .state,
    ).toBe("connected");
  });

  test("without a way to ask, a needed sign-in is a result; cancelling is too", async () => {
    const { fs } = setup();
    expect(await fs.connect("Quadra 650")).toEqual({ needs: "sign-in", methods: ["password"] });
    expect(await fs.connect("Quadra 650", asker([null]))).toEqual({ cancelled: true });
    expect(
      requiredFixtureValue(fs.hostAt("Quadra 650"), "Expected fixture value in sessions.test.ts")
        .state,
    ).toBe("needs-sign-in");
  });

  test("a guest who would see nothing is asked to sign in instead", async () => {
    const { fs, calls } = setup();
    const { ask, asked } = asker([user("demo", "yore")]);
    expect(await fs.connect("Lab 7100", { ask })).toEqual({ ok: true });
    expect(
      requiredFixtureValue(asked[0], "Expected fixture value in sessions.test.ts").notice,
    ).toBe("A guest can see nothing on Lab 7100.");
    expect(calls).toEqual(["connect lab guest", "connect lab password"]);
    expect((await fs.volumes("Lab 7100")).map((v) => v.name)).toEqual(["Lab"]);
  });

  test("Sign In As skips guest and the saved credentials", async () => {
    const { fs } = setup();
    expect(await fs.connect("Studio IIci", asker([]))).toEqual({ ok: true });
    expect((await fs.volumes("Studio IIci")).map((v) => v.name)).toEqual(["Public"]);
    const { ask, asked } = asker([user("demo", "yore")]);
    expect(await fs.connect("Studio IIci", { ask, signInAs: true })).toEqual({ ok: true });
    expect(
      requiredFixtureValue(asked[0], "Expected fixture value in sessions.test.ts").methods,
    ).toEqual(["guest", "password"]);
    expect((await fs.volumes("Studio IIci")).map((v) => v.name)).toEqual(["Public", "Studio"]);
  });

  test("a connect lists the mounted volumes at once, without a listing", async () => {
    const { fs } = setup();
    await fs.connect("Front Desk SE30", asker([]));
    expect(fs.mountedVolumes().map((v) => v.name)).toEqual(["Front Desk", "Forms"]);
  });

  test("two opens of one host ask once", async () => {
    const { fs, calls } = setup();
    const { ask, asked } = asker([user("demo", "yore")]);
    const [a, b] = await Promise.all([
      fs.connect("Quadra 650", { ask }),
      fs.connect("Quadra 650", { ask }),
    ]);
    expect([a, b]).toEqual([{ ok: true }, { ok: true }]);
    expect(asked).toHaveLength(1);
    expect(calls).toEqual(["connect q650 -", "connect q650 password"]);
  });

  test("cancelling Sign In As keeps the session it would have replaced", async () => {
    const { fs } = setup();
    await fs.connect("Studio IIci", asker([]));
    expect(await fs.connect("Studio IIci", { ...asker([null]), signInAs: true })).toEqual({
      cancelled: true,
    });
    expect(
      requiredFixtureValue(fs.hostAt("Studio IIci"), "Expected fixture value in sessions.test.ts")
        .state,
    ).toBe("connected");
    expect(fs.mountedVolumes().map((v) => v.name)).toEqual(["Public"]);
  });

  test("a link to a volume of a host that is not connected opens as unmounted", async () => {
    const { fs, calls } = setup();
    expect(await fs.stat("/Quadra 650/Projects")).toMatchObject({
      volume: true,
      mounted: false,
      path: "/Quadra 650/Projects",
    });
    expect(await fs.stat("/Quadra 650/Projects/Newsletter.txt")).toBeNull();
    expect(await fs.list("/Quadra 650/Projects")).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("an unreachable host is an error with its reason", async () => {
    const { fs } = setup();
    expect(await fs.connect("Basement LC", asker([]))).toEqual({
      error: "It does not answer. It may be turned off.",
    });
    expect(fs.hostAt("Basement LC")).toMatchObject({
      state: "error",
      message: "It does not answer. It may be turned off.",
    });
  });

  test("credentials are never logged and are forgotten on disconnect", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      spyOn(console, m),
    );
    logSpies = spies;
    const { fs } = setup();
    await fs.connect("Quadra 650", asker([user("demo", "yore")]));
    await fs.disconnect("Quadra 650");
    expect(
      requiredFixtureValue(fs.hostAt("Quadra 650"), "Expected fixture value in sessions.test.ts")
        .state,
    ).toBe("available");
    // Reconnecting asks again: nothing was kept.
    const again = asker([null]);
    expect(await fs.connect("Quadra 650", again)).toEqual({ cancelled: true });
    expect(again.asked).toHaveLength(1);
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).not.toContain("yore");
  });
});

describe("streamed reads", () => {
  test("a streaming source's files read in ranges, only while mounted, never connecting", async () => {
    const { fs, calls } = setup();
    const movie = "/Front Desk SE30/Front Desk/Lobby Tour.mov";
    // Not connected: nothing reads, nothing connects.
    expect(fs.readsBytes(movie)).toBe(false);
    await rejects(fs.readBlob(movie), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "ENOENT" });
      return true;
    });
    await rejects(fs.openReadSource(movie), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "ENOENT" });
      return true;
    });
    expect(calls).toEqual([]);
    await fs.connect("Front Desk SE30", asker([]));
    expect(fs.readsBytes(movie)).toBe(true);
    // The volume and host folders are not files.
    expect(fs.readsBytes("/Front Desk SE30/Front Desk")).toBe(false);
    expect(fs.readsBytes("/Front Desk SE30")).toBe(false);
    expect(await fs.stat(movie)).toMatchObject({ size: 3 * 1024 * 1024, type: "file" });
    const source = await fs.openReadSource(movie);
    expect(source.size).toBe(3 * 1024 * 1024);
    const at = 2 * 1024 * 1024 + 5;
    expect(Array.from(await source.read(at, 4))).toEqual(
      [0, 1, 2, 3].map((i) => demoStreamByte(at + i)),
    );
    await source.close();
    expect(await (await fs.readBlob("/Front Desk SE30/Front Desk/Visitors.txt")).text()).toBe(
      "Sign in at the front desk.\n",
    );
    await fs.unmountVolume("Front Desk SE30", "/Front Desk");
    expect(fs.readsBytes(movie)).toBe(false);
  });

  test("no bytes before a file's end are an error, and none after it", async () => {
    const holds = new Uint8Array([1, 2, 3]);
    const base = shareSource();
    const registry = createNeighborSourceRegistry();
    registry.register({
      ...base,
      fs: {
        ...base.fs,
        openReadSource: () =>
          Promise.resolve({
            size: 5,
            read: (offset, length) => Promise.resolve(holds.slice(offset, offset + length)),
            close: () => Promise.resolve(),
          }),
      },
    });
    const fs = createNeighborsFs({ registry, invalidate: () => {} });
    await fs.volumes("Bob");
    const source = await fs.openReadSource("/Bob/Shared/a.bin");
    expect(await source.read(0, 10)).toEqual(holds);
    await rejects(source.read(3, 10), (actualFailure: unknown) => {
      expect(actualFailure).toMatchObject({ code: "EIO" });
      return true;
    });
    expect(await source.read(3, 0)).toHaveLength(0);
    expect(await source.read(5, 10)).toHaveLength(0);
  });

  test("a source without readBlob keeps its records' bytes", async () => {
    const registry = createNeighborSourceRegistry();
    registry.register(shareSource());
    const fs = createNeighborsFs({ registry, invalidate: () => {} });
    await fs.volumes("Bob");
    expect(fs.readsBytes("/Bob/Shared/a.txt")).toBe(false);
    expect(fs.readsBytes("/Nobody/Shared/a.txt")).toBe(false);
  });
});

describe("volumes", () => {
  test("a volume with a password lists empty until mounted with it", async () => {
    const { fs } = setup();
    await fs.connect("Quadra 650", asker([user("demo", "yore")]));
    const payroll = (await fs.list("/Quadra 650")).find(
      (r) => (r as { name: string }).name === "Payroll",
    );
    expect(payroll).toMatchObject({ volume: true, mounted: false });
    expect(await fs.list("/Quadra 650/Payroll")).toEqual([]);
    expect(await fs.stat("/Quadra 650/Payroll/March.txt")).toBeNull();
    const { ask, asked } = asker([
      { method: "password", password: "nope" },
      { method: "password", password: "ledger" },
    ]);
    expect(await fs.mountVolume("Quadra 650", "/Payroll", { ask })).toEqual({
      ok: true,
      path: "/Neighbors/Quadra 650/Payroll",
    });
    expect(asked.map((a) => [a.volume, a.refused])).toEqual([
      ["Payroll", null],
      ["Payroll", "That is not the volume's password."],
    ]);
    expect(await fs.stat("/Quadra 650/Payroll/March.txt")).toMatchObject({
      body: "Totals only.\n",
    });
  });

  test("mounting a volume on a host that is not connected connects it first", async () => {
    const { fs, mountedChanges } = setup();
    expect(await fs.mountVolume("Front Desk SE30", "/Forms", asker([]))).toEqual({
      ok: true,
      path: "/Neighbors/Front Desk SE30/Forms",
    });
    expect(fs.mountedVolumes().map((v) => v.path)).toEqual([
      "/Neighbors/Front Desk SE30/Front Desk",
      "/Neighbors/Front Desk SE30/Forms",
    ]);
    expect(
      requiredFixtureValue(mountedChanges.at(-1), "Expected fixture value in sessions.test.ts").map(
        (v) => v.readOnly,
      ),
    ).toEqual([false, true]);
  });

  test("ejecting the last volume disconnects the host, quietly", async () => {
    const { fs, notices } = setup();
    await fs.connect("Front Desk SE30", asker([]));
    await fs.volumes("Front Desk SE30");
    await fs.unmountVolume("Front Desk SE30", "/Forms");
    expect(
      requiredFixtureValue(
        fs.hostAt("Front Desk SE30"),
        "Expected fixture value in sessions.test.ts",
      ).state,
    ).toBe("connected");
    expect(fs.volumeAt("Front Desk SE30", "/Forms")).toMatchObject({ mounted: false });
    await fs.unmountVolume("Front Desk SE30", "/Front Desk");
    expect(
      requiredFixtureValue(
        fs.hostAt("Front Desk SE30"),
        "Expected fixture value in sessions.test.ts",
      ).state,
    ).toBe("available");
    expect(fs.mountedVolumes()).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("a dropped session unmounts its volumes and says so once", async () => {
    const { fs, notices, mountedChanges } = setup({ dropAfterMs: 20 });
    await fs.connect("Classroom Classic", asker([]));
    await fs.volumes("Classroom Classic");
    // By what was told, not by what is there now: the drop may have come already.
    expect(mountedChanges.at(0)?.map((v) => v.name)).toEqual(["Classroom"]);
    while (fs.mountedVolumes().length) await settle();
    expect(fs.hostAt("Classroom Classic")).toMatchObject({
      state: "available",
      message: "It closed the connection.",
    });
    expect(notices).toEqual([
      "Classroom Classic closed the connection. Classroom is no longer available.",
    ]);
    expect(await fs.list("/Classroom Classic/Classroom")).toEqual([]);
  });

  test("a mount is held by whoever asked; Eject ends every hold", async () => {
    const registry = createNeighborSourceRegistry();
    registry.register(shareSource());
    const fs = createNeighborsFs({ registry, invalidate: () => {} });
    await fs.volumes("Bob");
    // Already mounted: each mount only adds its holder.
    await fs.mountVolume("Bob", "/Shared/cal.ics", { holder: "calendar" });
    await fs.mountVolume("Bob", "/Shared");
    expect(fs.mountedVolumes()).toEqual([
      {
        path: "/Neighbors/Bob/Shared",
        name: "Shared",
        hostPath: "/Neighbors/Bob",
        hostName: "Bob",
        icon: "px-hdd",
        readOnly: false,
        holders: ["calendar", "user"],
      },
    ]);
    // A program letting go leaves the user's mount alone.
    await fs.unmountVolume("Bob", "/Shared", "calendar");
    expect(fs.mountedVolumes().map((v) => v.holders)).toEqual([["user"]]);
    // The user's Eject ends every hold, a program's included.
    await fs.mountVolume("Bob", "/Shared", { holder: "calendar" });
    await fs.unmountVolume("Bob", "/Shared");
    expect(fs.mountedVolumes()).toEqual([]);
    expect(fs.volumeAt("Bob", "/Shared")).toBeNull();
  });

  test("a permanent host is connected, mounted, and never ejected", async () => {
    const registry = createNeighborSourceRegistry();
    registry.register(shareSource({ permanent: true }));
    const fs = createNeighborsFs({ registry, invalidate: () => {} });
    expect(fs.hostAt("Bob")).toMatchObject({ state: "connected", permanent: true });
    expect(await fs.mountVolume("Bob", "/Shared")).toEqual({
      ok: true,
      path: "/Neighbors/Bob/Shared",
    });
    await fs.unmountVolume("Bob", "/Shared");
    await fs.disconnect("Bob");
    expect(fs.volumeAt("Bob", "/Shared")).toMatchObject({ mounted: true });
    // Not listed with the mounted volumes: it is not something you mounted.
    expect(fs.mountedVolumes()).toEqual([]);
  });
});
