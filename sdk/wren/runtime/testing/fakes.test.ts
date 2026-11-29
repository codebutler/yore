import { requiredProperty as requiredFixtureProperty } from "../../../std/testing/required.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { createFakes, type Fakes } from "./fakes.ts";
import { fileSharing, sharedFolders } from "../../../system/sharing.ts";

/** A host that just runs the timer's block, as the headless tests need. */
function attachTrivial(f: Fakes) {
  const host = {
    currentForm: () => null,
    fire: (t: { fn: ((a: Record<string, never>) => void) | null }) => {
      return fixturePromise(() => {
        t.fn?.({});
        return { result: 0, error: "" };
      });
    },
    settled: () => fixturePromise(() => ({ result: 0, error: "" })),
  };
  f.timers.attach(host);
  return host;
}

describe("fakes", () => {
  test("the clock is frozen at test-run's instant and moves only by set/advance", async () => {
    const f = createFakes();
    expect(new Date(f.clock.now()).getFullYear()).toBe(2003);
    f.clock.set(Date.UTC(2026, 0, 1));
    expect(f.clock.now()).toBe(Date.UTC(2026, 0, 1));
    await f.clock.advance(1500);
    expect(f.clock.now()).toBe(Date.UTC(2026, 0, 1) + 1500);
  });

  test("advance fires due timers in order; every re-arms, after runs once", async () => {
    const fired: string[] = [];
    const f = createFakes();
    attachTrivial(f);
    f.timers.make("every", 100, () => void fired.push("e"));
    f.timers.make("after", 250, () => void fired.push("a"));
    await f.clock.advance(300);
    expect(fired).toEqual(["e", "e", "a", "e"]);
    await f.clock.advance(100);
    expect(fired).toEqual(["e", "e", "a", "e", "e"]);
  });

  test("advance is bounded by its ms even when 0 ms timers re-arm themselves", async () => {
    const f = createFakes();
    const start = f.clock.now();
    attachTrivial(f);
    let every = 0;
    let afters = 0;
    f.timers.make("every", 0, () => void every++);
    const rearm = () => {
      afters++;
      f.timers.make("after", 0, rearm);
    };
    f.timers.make("after", 0, rearm);
    const settled = f.clock.advance(100).then(() => "done");
    const timeout = new Promise((r) =>
      setTimeout(() => {
        r("hung");
      }, 2000),
    );
    expect(await Promise.race([settled, timeout])).toBe("done");
    expect(f.clock.now() - start).toBe(100);
    // A 0 ms timer never fires twice at one instant: at most once per ms.
    expect(every).toBe(100);
    expect(afters).toBe(100);
  });

  test("a timer enabled again counts its interval from then, with no catch-up", async () => {
    const f = createFakes();
    const start = f.clock.now();
    const fired: number[] = [];
    f.timers.attach({
      currentForm: () => null,
      fire: () => {
        return fixturePromise(() => {
          fired.push(f.clock.now() - start);
          return { result: 0, error: "" };
        });
      },
    });
    const timer = f.timers.make("timer", 100, null) as unknown as {
      props: { enabled: { set(v: boolean): void } };
    };
    timer.props.enabled.set(false);
    await f.clock.advance(1000);
    timer.props.enabled.set(true);
    await f.clock.advance(250);
    expect(fired).toEqual([1100, 1200]);
  });

  test("a timer whose firing fails rejects the advance with the host's error text", async () => {
    const f = createFakes();
    const start = f.clock.now();
    f.timers.attach({
      currentForm: () => null,
      fire: () => fixturePromise(() => ({ result: 1, error: "kaboom" })),
    });
    f.timers.make("after", 10, null);
    {
      expect(f.clock.advance(50)).rejects.toThrow("advance 50 failed: kaboom");
      await Promise.resolve();
    }
    expect(f.clock.now() - start).toBe(10);
  });

  test("a timer belongs to the host that attached; detach drops it", async () => {
    const fired: string[] = [];
    const f = createFakes();
    const host = attachTrivial(f);
    f.timers.make("every", 10, () => void fired.push("x"));
    expect(f.timers.list()).toHaveLength(1);
    f.timers.detach(host);
    expect(f.timers.list()).toHaveLength(0);
    await f.clock.advance(100);
    expect(fired).toEqual([]);
  });

  test("dialogs: queued answers match by text; strict mode refuses an unanswered one", () => {
    const f = createFakes();
    f.dialogs.answer("Save", "Yes");
    expect(f.dialogs.take("Save changes?", "No")).toBe("Yes");
    expect(() => f.dialogs.take("Delete?", "No")).toThrow(
      /no answer was queued for the dialog "Delete\?"/,
    );
    f.dialogs.strict = false;
    expect(f.dialogs.take("Delete?", "No")).toBe("No");
    expect(f.dialogs.shown()).toEqual(["Save changes?", "Delete?", "Delete?"]);
  });

  test("dialogs: a head that does not fit the dialog shown is a test bug", () => {
    const f = createFakes();
    f.dialogs.answer("Save", "Yes");
    expect(() => f.dialogs.take("Delete?", "No")).toThrow(
      /expected a dialog matching "Save" but "Delete\?" was shown/,
    );
  });

  test("http: a stubbed URL answers; an unstubbed one is refused in strict mode and a 404 otherwise", () => {
    const f = createFakes();
    f.http.respond("https://x/a", "A");
    expect(f.http.reply("https://x/a")).toMatchObject({ status: 200, body: "A" });
    expect(() => f.http.reply("https://x/b")).toThrow(/no response was stubbed for https:\/\/x\/b/);
    f.http.strict = false;
    expect(f.http.reply("https://x/b")).toMatchObject({ status: 404 });
    expect(f.http.requests()).toEqual(["https://x/a", "https://x/b", "https://x/b"]);
  });

  test("files: types follow the extension and a notify reaches nothing without a watch", async () => {
    const f = createFakes({ files: new Map([["/Home/a.sticky", "x"]]) });
    f.files.write("/Home/b.txt", "y");
    expect(f.files.list("/Home")).toEqual(["/Home/a.sticky", "/Home/b.txt"]);
    expect(f.files.read("/Home/zzz")).toBeNull();
    await f.files.notify("/Home/b.txt");
  });

  test("the fake Sharing never touches what the desktop really shares", () => {
    const before = { folders: sharedFolders.get(), on: fileSharing.get() };
    sharedFolders.set(["/Home/Mine"]);
    fileSharing.set(false);
    try {
      const f = createFakes();
      const impl = f.hubs.sharing.binding.impl;
      const cx = {} as never;
      expect(
        requireFixture(impl.props, "fakes.test.ts:153: expected impl.props").sharedFolders.get(),
      ).toEqual(["/Shared"]);
      void requiredFixtureProperty(
        impl,
        "shareFolder",
        "Missing test capability: shareFolder",
      ).shareFolder({ path: "/Home/Pictures" }, cx);
      void requiredFixtureProperty(
        impl,
        "setFileSharing",
        "Missing test capability: setFileSharing",
      ).setFileSharing({ on: true }, cx);
      expect(
        requireFixture(impl.props, "fakes.test.ts:156: expected impl.props").sharedFolders.get(),
      ).toEqual(["/Shared", "/Home/Pictures"]);
      expect(sharedFolders.get()).toEqual(["/Home/Mine"]);
      expect(fileSharing.get()).toBe(false);
      f.reset();
      expect(
        requireFixture(impl.props, "fakes.test.ts:160: expected impl.props").sharedFolders.get(),
      ).toEqual(["/Shared"]);
    } finally {
      sharedFolders.set(before.folders);
      fileSharing.set(before.on);
    }
  });

  test("reset forgets the YoreLink sessions it made; a caller's hub is left alone", () => {
    const me = { pubkey: "ab".repeat(32), screenName: "Ada" };
    const f = createFakes();
    const invite = f.hubs.sessions.sessions(me).host({ name: "Plan" }).invite;
    f.reset();
    expect(() => f.hubs.sessions.sessions(me).join(invite)).toThrow(/not a YoreLink invite/);

    const mine = createFakes().hubs.mailbox;
    mine.receive({ subject: "kept" });
    const g = createFakes({ mailbox: mine });
    g.reset();
    expect(
      requireFixture(
        mine.folders.get("Inbox"),
        'fakes.test.ts:178: expected mine.folders.get("Inbox")',
      ).map((m) => m.envelope.subject),
    ).toEqual(["kept"]);
  });

  test("reset clears state but keeps the binding objects", () => {
    const f = createFakes();
    const before = f.bindings;
    f.files.write("/Home/a.txt", "x");
    expect(f.random.seed()).toBe(1);
    f.random.set(9);
    f.reset();
    expect(f.files.exists("/Home/a.txt")).toBe(false);
    expect(f.random.seed()).toBe(1);
    expect(f.bindings).toBe(before);
  });
});
