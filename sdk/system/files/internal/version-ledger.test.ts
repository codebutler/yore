import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
// The capture engine over an in-memory store with an injected clock — the
// same code user-fs.ts runs inside its IndexedDB transactions.

import { describe, expect, test } from "bun:test";
import {
  beginSession,
  captureLive,
  endSession,
  labelVersion,
  recordWrite,
  resolveWriteSession,
  sweepSessions,
  addParticipants,
  type LedgerRecord,
  type LedgerStore,
  type LedgerVersion,
} from "./version-ledger.ts";
import {
  MAX_BURST_MS,
  QUIET_MS,
  type RecordVersionState,
  type SessionRow,
} from "./versions-policy.ts";

const SEC = 1000;
const MIN = 60 * SEC;

// A tiny userFS: one live record map plus the ledger's three stores, and
// helpers that drive them the way user-fs.ts does.
function world() {
  const states = new Map<string, RecordVersionState>();
  const versions = new Map<number, LedgerVersion>();
  const sessions = new Map<string, SessionRow>();
  const live = new Map<string, LedgerRecord>();
  let vid = 0;
  let sid = 0;
  let now = 1_000_000;
  const store: LedgerStore = {
    newId: () => `s${String(++sid)}`,
    getState: (id) =>
      fixturePromise(() =>
        states.has(id)
          ? {
              ...requireFixture(
                states.get(id),
                "version-ledger.test.ts:40: expected states.get(id)",
              ),
            }
          : undefined,
      ),
    putState: (s) => fixturePromise(() => void states.set(s.recordId, { ...s })),
    addVersion: (row) => {
      return fixturePromise(() => {
        const v = ++vid;
        versions.set(v, { ...row, vid: v });
        return v;
      });
    },
    getVersion: (v) => fixturePromise(() => versions.get(v)),
    putVersion: (row) => fixturePromise(() => void versions.set(row.vid, row)),
    deleteVersion: (v) => fixturePromise(() => void versions.delete(v)),
    versionMeta: (id) =>
      fixturePromise(() =>
        [...versions.values()]
          .filter((v) => v.recordId === id)
          .map((v) => ({ vid: v.vid, ts: v.ts, size: v.size, label: v.label, session: v.session })),
      ),
    getSession: (s) =>
      fixturePromise(() =>
        sessions.has(s)
          ? {
              ...requireFixture(
                sessions.get(s),
                "version-ledger.test.ts:54: expected sessions.get(s)",
              ),
            }
          : undefined,
      ),
    putSession: (row) => fixturePromise(() => void sessions.set(row.sid, { ...row })),
    deleteSession: (s) => fixturePromise(() => void sessions.delete(s)),
    sessionsOf: (id) =>
      fixturePromise(() => [...sessions.values()].filter((s) => s.recordId === id)),
  };
  const w = {
    store,
    sessions,
    versions,
    now: () => now,
    tick(ms: number) {
      now += ms;
    },
    // A write the way userFS.write does it: resolve the session, account,
    // then put the new record.
    async write(
      id: string,
      body: string,
      opts: { source?: string; sid?: string; force?: boolean; tab?: string } = {},
    ) {
      const prior = live.get(id) ?? null;
      const next: LedgerRecord = { ...prior, id, type: "txt", body, modifiedAt: now };
      const session = await resolveWriteSession(store, id, {
        sid: opts.sid,
        source: opts.source ?? "script",
        now,
        tab: opts.tab,
      });
      const r = await recordWrite(store, prior, next, {
        session,
        now,
        force: opts.force,
        reason: opts.force ? "restore" : undefined,
      });
      live.set(id, next);
      return { ...r, sid: session.sid };
    },
    live: (id: string) =>
      requireFixture(live.get(id), "version-ledger.test.ts:91: expected live.get(id)"),
    bodies: (id: string) =>
      [...versions.values()]
        .filter((v) => v.recordId === id)
        .sort((a, b) => a.vid - b.vid)
        .map((v) => v.snapshot.body),
    ofSession: (id: string, s: string) =>
      [...versions.values()].filter((v) => v.recordId === id && v.session === s),
    async open(id: string, app: string, tab = "tab1") {
      return beginSession(
        store,
        requireFixture(live.get(id), "version-ledger.test.ts:100: expected live.get(id)"),
        { app, now, tab },
      );
    },
    async close(s: string, id: string) {
      return endSession(store, s, live.get(id) ?? null, { now });
    },
  };
  return w;
}

describe("bursts", () => {
  test("an autosave loop keeps one version, not one per save", async () => {
    const w = world();
    await w.write("f", "v0", { source: "text" });
    w.tick(QUIET_MS); // the file sat untouched: the next edit starts a burst
    for (let i = 1; i <= 120; i++) {
      w.tick(2 * SEC); // Text autosaves every couple of seconds while typing
      await w.write("f", `v${String(i)}`, { source: "text" });
    }
    expect(w.bodies("f")).toEqual(["v0"]);
  });

  test("a script writing in a loop keeps only the state before the loop", async () => {
    const w = world();
    await w.write("f", "before", { source: "text" });
    w.tick(10 * SEC);
    for (let i = 0; i < 500; i++) await w.write("f", `line ${String(i)}`, { source: "script" });
    // The hand-over from Text to the script kept Text's state; the loop kept nothing.
    expect(w.bodies("f")).toEqual(["before"]);
    expect(w.live("f").body).toBe("line 499");
  });

  test("a quiet gap starts a new burst", async () => {
    const w = world();
    await w.write("f", "a", { source: "text" });
    w.tick(SEC);
    await w.write("f", "b", { source: "text" });
    w.tick(QUIET_MS - SEC);
    await w.write("f", "c", { source: "text" }); // within quiet of "b"
    w.tick(QUIET_MS);
    await w.write("f", "d", { source: "text" }); // quiet: keeps "c"
    // The implicit session went quiet too, so "d" is a new session's write.
    expect(w.bodies("f")).toEqual(["c"]);
  });

  test("an unbroken burst still keeps a version an hour", async () => {
    const w = world();
    const s = (await w.write("f", "x0", { source: "text" })).sid;
    let n = 0;
    // An explicit session (a document window) editing every 4 minutes for 3h.
    const session = await w.open("f", "text");
    for (let t = 0; t < 3 * 60 * MIN; t += 4 * MIN) {
      w.tick(4 * MIN);
      await w.write("f", `x${String(++n)}`, { sid: session.sid });
    }
    expect(s).toBeTruthy();
    // open state + one per MAX_BURST_MS of continuous editing.
    const kept = w.versions.size;
    expect(kept).toBeGreaterThanOrEqual(3);
    expect(kept).toBeLessThanOrEqual(1 + Math.ceil((3 * 60 * MIN) / MAX_BURST_MS) + 1);
  });

  test("a restore always keeps the state it replaces", async () => {
    const w = world();
    await w.write("f", "a", { source: "text" });
    w.tick(SEC);
    const r = await w.write("f", "b", { source: "text", force: true });
    expect(r.captured).not.toBeNull();
    expect(w.bodies("f")).toEqual(["a"]);
  });
});

describe("explicit moments", () => {
  test("a checkpoint retains dictionary content and metadata through the ledger view", async () => {
    const w = world();
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])]);
    const forks = { rsrc: new Blob([new Uint8Array([5, 6])]) };
    const custom = { creator: "test", flags: [1, 2] };
    const live: LedgerRecord = {
      id: "bytes",
      type: "file",
      modifiedAt: w.now(),
      parentId: "documents",
      name: "bytes.bin",
      blob,
      forks,
      custom,
    };
    const vid = await captureLive(w.store, live, "checkpoint", w.now(), "Kept");
    expect(vid).not.toBeNull();
    const version = w.versions.get(
      requiredFixtureValue(vid, "Expected fixture value in version-ledger.test.ts"),
    );
    expect(version?.size).toBe(6);
    expect(version?.label).toBe("Kept");
    expect(version?.snapshot).toEqual(live);
    expect(version?.snapshot).not.toBe(live);
    expect(version?.snapshot.blob).toBe(blob);
    expect(version?.snapshot.forks).toBe(forks);
    expect(version?.snapshot.custom).toBe(custom);
  });

  test("Save (a checkpoint) during a burst keeps the live state, and the burst goes on", async () => {
    const w = world();
    await w.write("f", "draft", { source: "text" });
    const s = await w.open("f", "text");
    w.tick(2 * SEC);
    await w.write("f", "draft 2", { sid: s.sid });
    w.tick(2 * SEC);
    await captureLive(w.store, w.live("f"), "checkpoint", w.now());
    expect(w.bodies("f")).toEqual(["draft", "draft 2"]);
    w.tick(2 * SEC);
    await w.write("f", "draft 3", { sid: s.sid });
    // "draft 2" is already a version: no copy of it, and the burst holds.
    w.tick(2 * SEC);
    await w.write("f", "draft 4", { sid: s.sid });
    expect(w.bodies("f")).toEqual(["draft", "draft 2"]);
  });

  test("a checkpoint of an already-kept state reuses it; a label names it", async () => {
    const w = world();
    await w.write("f", "a", { source: "text" });
    const first = await captureLive(w.store, w.live("f"), "checkpoint", w.now());
    const again = await captureLive(w.store, w.live("f"), "checkpoint", w.now());
    expect(again).toBe(first);
    const named = await captureLive(w.store, w.live("f"), "checkpoint", w.now(), "Sent to Ada");
    expect(named).toBe(first);
    expect(
      requireFixture(
        w.versions.get(requireFixture(first, "version-ledger.test.ts:197: expected first")),
        "version-ledger.test.ts:197: expected w.versions.get(first!)",
      ).label,
    ).toBe("Sent to Ada");
    // A second name for the same state is a second (named) version.
    const other = await captureLive(w.store, w.live("f"), "checkpoint", w.now(), "Backup");
    expect(other).not.toBe(first);
    expect(w.versions.size).toBe(2);
  });

  test("named versions survive retention and the byte budget", async () => {
    const w = world();
    await w.write("f", "keep me", { source: "text" });
    const v = await captureLive(w.store, w.live("f"), "checkpoint", w.now(), "Milestone");
    // Keep typing (same burst), so no later session opens on the named state.
    w.tick(SEC);
    await w.write("f", "keep me too", { source: "text" });
    // Weeks of hourly edits by alternating writers.
    for (let i = 0; i < 400; i++) {
      w.tick(QUIET_MS + MIN);
      await w.write("f", "x".repeat(200_000) + String(i), { source: i % 2 ? "text" : "script" });
    }
    expect(w.versions.get(requireFixture(v, "version-ledger.test.ts:216: expected v"))?.label).toBe(
      "Milestone",
    );
    // The alternating writers' versions were thinned and budgeted away
    // meanwhile: 400 × 200 KB would be 80 MB.
    const bytes = [...w.versions.values()].reduce((n, x) => n + x.size, 0);
    expect(bytes).toBeLessThan(21 * 1024 * 1024);
    // Un-naming returns it to retention (versions-policy.test.ts covers the rule).
    await labelVersion(
      w.store,
      "f",
      requireFixture(v, "version-ledger.test.ts:222: expected v"),
      "",
      w.now(),
    );
    expect(
      w.versions.get(requireFixture(v, "version-ledger.test.ts:223: expected v"))?.label ?? null,
    ).toBeNull();
  });

  test("a session keeps its open and close states, even with no writes", async () => {
    const w = world();
    await w.write("f", "hello", { source: "text" });
    const s = await w.open("f", "wrench");
    const ended = await w.close(s.sid, "f");
    expect(
      requireFixture(ended, "version-ledger.test.ts:231: expected ended").openVid,
    ).not.toBeNull();
    expect(requireFixture(ended, "version-ledger.test.ts:232: expected ended").closeVid).toBe(
      requireFixture(ended, "version-ledger.test.ts:232: expected ended").openVid,
    );
    expect(requireFixture(ended, "version-ledger.test.ts:233: expected ended").endedAt).toBe(
      w.now(),
    );
    expect(w.bodies("f")).toEqual(["hello"]);
  });

  test("opening an untouched file again does not copy it again", async () => {
    const w = world();
    await w.write("f", "hello", { source: "text" });
    for (let i = 0; i < 5; i++) {
      const s = await w.open("f", "text");
      w.tick(MIN);
      await w.close(s.sid, "f");
    }
    expect(w.versions.size).toBe(1);
  });
});

describe("sessions across apps", () => {
  test("app switching: each app's work is its own session and versions", async () => {
    const w = world();
    await w.write("f", "t0", { source: "text" });
    const text = await w.open("f", "text");
    w.tick(SEC);
    await w.write("f", "t1", { sid: text.sid });
    w.tick(SEC);
    await w.write("f", "t2", { sid: text.sid });
    await w.close(text.sid, "f");
    w.tick(MIN);
    // A Scribe script writes it next…
    await w.write("f", "s1", { source: "scribe" });
    await w.write("f", "s2", { source: "scribe" });
    w.tick(MIN);
    // …then Wrench opens it.
    const wrench = await w.open("f", "wrench");
    w.tick(SEC);
    await w.write("f", "w1", { sid: wrench.sid });
    await w.close(wrench.sid, "f");

    expect(w.bodies("f")).toEqual(["t0", "t2", "s2", "w1"]);
    expect(w.ofSession("f", text.sid).map((v) => v.snapshot.body)).toEqual(["t2"]);
    expect(w.ofSession("f", wrench.sid).map((v) => v.snapshot.body)).toEqual(["w1"]);
    const all = [...w.sessions.values()];
    const scribe = requireFixture(
      all.find((s) => s.app === "scribe"),
      'version-ledger.test.ts:274: expected all.find((s) => s.app === "scribe")',
    );
    expect(scribe.implicit).toBe(true);
    expect(scribe.writes).toBe(2);
    expect(
      requireFixture(
        w.versions.get(
          requireFixture(scribe.openVid, "version-ledger.test.ts:277: expected scribe.openVid"),
        ),
        "version-ledger.test.ts:277: expected w.versions.get(scribe.openVid!)",
      ).snapshot.body,
    ).toBe("t2");
    expect(
      requireFixture(
        w.versions.get(
          requireFixture(scribe.closeVid, "version-ledger.test.ts:278: expected scribe.closeVid"),
        ),
        "version-ledger.test.ts:278: expected w.versions.get(scribe.closeVid!)",
      ).snapshot.body,
    ).toBe("s2");
    // Text's session: opened at t0, closed at t2.
    const t = requireFixture(
      w.sessions.get(text.sid),
      "version-ledger.test.ts:280: expected w.sessions.get(text.sid)",
    );
    expect(
      requireFixture(
        w.versions.get(requireFixture(t.openVid, "version-ledger.test.ts:281: expected t.openVid")),
        "version-ledger.test.ts:281: expected w.versions.get(t.openVid!)",
      ).snapshot.body,
    ).toBe("t0");
    expect(
      requireFixture(
        w.versions.get(
          requireFixture(t.closeVid, "version-ledger.test.ts:282: expected t.closeVid"),
        ),
        "version-ledger.test.ts:282: expected w.versions.get(t.closeVid!)",
      ).snapshot.body,
    ).toBe("t2");
  });

  test("overlapping sessions: each write is attributed to its own session", async () => {
    const w = world();
    await w.write("f", "base", { source: "filer" });
    const wrench = await w.open("f", "wrench");
    w.tick(SEC);
    await w.write("f", "w1", { sid: wrench.sid });
    const text = await w.open("f", "text"); // opened while Wrench has it
    w.tick(SEC);
    await w.write("f", "t1", { sid: text.sid });
    w.tick(SEC);
    await w.write("f", "w2", { sid: wrench.sid });
    w.tick(SEC);
    await w.write("f", "w3", { sid: wrench.sid });
    await w.close(text.sid, "f");
    await w.close(wrench.sid, "f");

    const bodyOf = (v: number | null) =>
      v == null
        ? null
        : requireFixture(
            w.versions.get(v),
            "version-ledger.test.ts:301: expected w.versions.get(v)",
          ).snapshot.body;
    const wr = requireFixture(
      w.sessions.get(wrench.sid),
      "version-ledger.test.ts:302: expected w.sessions.get(wrench.sid)",
    );
    const tx = requireFixture(
      w.sessions.get(text.sid),
      "version-ledger.test.ts:303: expected w.sessions.get(text.sid)",
    );
    // "Revert to the start of this session" is the file at that session's open.
    expect(bodyOf(wr.openVid)).toBe("base");
    expect(bodyOf(tx.openVid)).toBe("w1");
    // Text closed while Wrench's w3 was live; Wrench closed on w3 too.
    expect(bodyOf(tx.closeVid)).toBe("w3");
    expect(bodyOf(wr.closeVid)).toBe("w3");
    // Attribution: w1 was Wrench's, t1 Text's.
    expect(w.ofSession("f", wrench.sid).map((v) => v.snapshot.body)).toEqual(["w1", "w3"]);
    expect(w.ofSession("f", text.sid).map((v) => v.snapshot.body)).toEqual(["t1"]);
    expect(tx.writes).toBe(1);
    expect(wr.writes).toBe(3);
  });

  test("implicit sessions: one per source, closed by quiet", async () => {
    const w = world();
    await w.write("f", "a", { source: "script" });
    await w.write("f", "b", { source: "script" });
    w.tick(QUIET_MS + SEC);
    await w.write("f", "c", { source: "script" });
    const scripts = [...w.sessions.values()].filter((s) => s.app === "script");
    expect(scripts.length).toBe(2);
    expect(scripts[0].endedAt).toBe(scripts[0].lastWriteAt);
    expect(scripts[0].endReason).toBe("quiet");
    expect(scripts[1].endedAt).toBeNull();
  });

  test("participants are recorded once per person", async () => {
    const w = world();
    await w.write("f", "a", { source: "text" });
    const s = await w.open("f", "text");
    await addParticipants(w.store, s.sid, [{ name: "Eric", pubkey: "aa" }]);
    await addParticipants(w.store, s.sid, [
      { name: "Eric", pubkey: "aa" },
      { name: "Ada", pubkey: "bb" },
    ]);
    expect(
      requireFixture(
        w.sessions.get(s.sid),
        "version-ledger.test.ts:339: expected w.sessions.get(s.sid)",
      ).participants.map((p) => p.name),
    ).toEqual(["Eric", "Ada"]);
  });
});

describe("crash recovery", () => {
  test("a session whose tab died ends at its last write", async () => {
    const w = world();
    await w.write("f", "a", { source: "text" });
    const s = await w.open("f", "text", "dead-tab");
    w.tick(SEC);
    await w.write("f", "b", { sid: s.sid });
    const lastWrite = w.now();
    w.tick(3 * 60 * MIN);
    const other = await w.open("f", "text", "alive-tab");
    await sweepSessions(w.store, [...w.sessions.values()], {
      now: w.now(),
      aliveTabs: new Set(["alive-tab"]),
      liveOf: (id) => fixturePromise(() => w.live(id)),
    });
    const dead = requireFixture(
      w.sessions.get(s.sid),
      "version-ledger.test.ts:358: expected w.sessions.get(s.sid)",
    );
    expect(dead.endedAt).toBe(lastWrite);
    expect(dead.endReason).toBe("crash");
    expect(
      requireFixture(
        w.versions.get(
          requireFixture(dead.closeVid, "version-ledger.test.ts:361: expected dead.closeVid"),
        ),
        "version-ledger.test.ts:361: expected w.versions.get(dead.closeVid!)",
      ).snapshot.body,
    ).toBe("b");
    expect(
      requireFixture(
        w.sessions.get(other.sid),
        "version-ledger.test.ts:362: expected w.sessions.get(other.sid)",
      ).endedAt,
    ).toBeNull();
  });

  test("unknown tab liveness leaves explicit sessions open", async () => {
    const w = world();
    await w.write("f", "a", { source: "text" });
    const s = await w.open("f", "text", "t");
    await sweepSessions(w.store, [...w.sessions.values()], {
      now: w.now(),
      aliveTabs: null,
      liveOf: (id) => fixturePromise(() => w.live(id)),
    });
    expect(
      requireFixture(
        w.sessions.get(s.sid),
        "version-ledger.test.ts:374: expected w.sessions.get(s.sid)",
      ).endedAt,
    ).toBeNull();
  });
});

describe("retention protects session boundaries", () => {
  test("forgotten sessions are dropped once nothing refers to them", async () => {
    const w = world();
    await w.write("f", "a", { source: "text" });
    // A script rewriting the file every 6 minutes for two weeks.
    for (let i = 0; i < 14 * 24 * 10; i++) {
      w.tick(6 * MIN);
      await w.write("f", `run ${String(i)}`, { source: "script" });
    }
    // One implicit session per run, but only those still backing a kept
    // version remain (each kept version is one session's work and the
    // next one's starting point).
    expect(w.sessions.size).toBeLessThanOrEqual(2 * w.versions.size + 2);
    expect(w.versions.size).toBeLessThan(14 + 24 + 12);
  });

  test("a session's open state outlives thinning", async () => {
    const w = world();
    await w.write("f", "start", { source: "text" });
    const s = await w.open("f", "text");
    for (let i = 0; i < 60; i++) {
      w.tick(QUIET_MS + MIN);
      await w.write("f", `e${String(i)}`, { sid: s.sid });
    }
    w.tick(3 * 24 * 60 * MIN);
    await w.write("f", "later", { source: "script" });
    expect(
      requireFixture(
        w.versions.get(
          requireFixture(
            requireFixture(
              w.sessions.get(s.sid),
              "version-ledger.test.ts:404: expected w.sessions.get(s.sid)",
            ).openVid,
            "version-ledger.test.ts:404: expected w.sessions.get(s.sid)!.openVid",
          ),
        ),
        "version-ledger.test.ts:404: expected w.versions.get(w.sessions.get(s.sid)!.openVid!)",
      ).snapshot.body,
    ).toBe("start");
  });
});
