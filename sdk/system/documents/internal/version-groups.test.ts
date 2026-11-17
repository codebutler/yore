import { describe, expect, test } from "bun:test";
import {
  groupHistory,
  sessionRange,
  sessionSummary,
  type SessionInput,
  type VersionInput,
} from "./version-groups.ts";

const at = (d: string) => new Date(d).getTime();
const NOW = at("2026-09-25T15:00:00");
const L = "en-US";
const apps = (id: string) => {
  const known: Record<string, { name: string; icon: string }> = {
    text: { name: "Text", icon: "note" },
    wrench: { name: "Wrench", icon: "wrench" },
  };
  return known[id] ?? null;
};

function session(p: Partial<SessionInput> & { sid: string; app: string }): SessionInput {
  return {
    implicit: false,
    startedAt: 0,
    endedAt: null,
    lastWriteAt: null,
    writes: 0,
    openVid: null,
    closeVid: null,
    participants: [],
    ...p,
  };
}

describe("labels", () => {
  test("session ranges read like a person would say them", () => {
    expect(sessionRange(at("2026-09-25T14:10"), at("2026-09-25T14:55"), NOW, L)).toBe(
      "2:10–2:55 PM",
    );
    expect(sessionRange(at("2026-09-25T14:10"), at("2026-09-25T14:10:30"), NOW, L)).toBe("2:10 PM");
    expect(sessionRange(at("2026-09-22T11:10"), at("2026-09-22T13:05"), NOW, L)).toBe(
      "Tue 11:10 AM–1:05 PM",
    );
    expect(sessionRange(at("2026-09-24T09:00"), null, NOW, L)).toBe("Yesterday 9:00 AM – now");
    expect(sessionRange(at("2026-09-02T23:40"), at("2026-09-03T01:05"), NOW, L)).toBe(
      "Sep 2 11:40 PM – Sep 3 1:05 AM",
    );
  });

  test("summaries count saves and name collaborators, not the user", () => {
    const s = session({ sid: "a", app: "text", writes: 14 });
    expect(sessionSummary(s)).toBe("14 saves");
    expect(sessionSummary({ ...s, writes: 1 })).toBe("1 save");
    expect(sessionSummary({ ...s, writes: 0 })).toBe("opened");
    const shared = {
      ...s,
      participants: [
        { name: "Eric", pubkey: "me" },
        { name: "Ada", pubkey: "ada" },
      ],
    };
    expect(sessionSummary(shared, "me")).toBe("14 saves · with Ada");
    expect(sessionSummary({ ...s, participants: [{ name: "Eric", pubkey: "me" }] })).toBe(
      "14 saves",
    );
  });
});

describe("groupHistory", () => {
  const v = (vid: number, ts: string, extra: Partial<VersionInput> = {}): VersionInput => ({
    vid,
    ts: at(ts),
    size: 10,
    ...extra,
  });

  test("sessions newest first; collapsed to start, named, end; overlap shows in both", () => {
    const versions = [
      v(1, "2026-09-22T11:00", { session: null }), // before Wrench opened (a script's)
      v(2, "2026-09-22T11:20", { session: "w" }),
      v(3, "2026-09-22T11:40", { session: "w", label: "Works!" }),
      v(4, "2026-09-22T12:00", { session: "w" }),
      v(5, "2026-09-25T14:10", { session: "w" }), // Text opened on Wrench's last state
      v(6, "2026-09-25T14:40", { session: "t" }),
      v(9, "2020-01-01T00:00"), // from before sessions
    ];
    const sessions = [
      session({
        sid: "w",
        app: "wrench",
        startedAt: at("2026-09-22T11:05"),
        endedAt: at("2026-09-22T12:30"),
        writes: 14,
        openVid: 1,
        closeVid: 5,
      }),
      session({ sid: "t", app: "text", startedAt: at("2026-09-25T14:05"), writes: 3, openVid: 5 }),
    ];
    const g = groupHistory(versions, sessions, { now: NOW, apps, locale: L });
    expect(g.sessions.map((s) => [s.appName, s.range, s.summary, s.open])).toEqual([
      ["Text", "2:05 PM – now", "3 saves", true],
      ["Wrench", "Tue 11:05 AM–12:30 PM", "14 saves", false],
    ]);
    const wrench = g.sessions[1];
    expect(wrench.startVid).toBe(1);
    expect(wrench.versions.map((x) => [x.vid, x.role])).toEqual([
      [1, "start"],
      [2, "step"],
      [3, "step"],
      [4, "step"],
      [5, "end"],
    ]);
    expect(wrench.collapsed.map((x) => x.vid)).toEqual([1, 3, 5]);
    // Text's start is Wrench's end: the same version, in both groups.
    expect(g.sessions[0].versions.map((x) => [x.vid, x.role])).toEqual([
      [5, "start"],
      [6, "step"],
    ]);
    expect(g.named.map((x) => [x.vid, x.name])).toEqual([[3, "Works!"]]);
    expect(g.loose.map((x) => x.vid)).toEqual([9]);
  });

  test("implicit sources get names, and end at their last write", () => {
    const g = groupHistory(
      [v(1, "2026-09-25T10:00", { session: "s" })],
      [
        session({
          sid: "s",
          app: "script",
          implicit: true,
          startedAt: at("2026-09-25T09:59"),
          lastWriteAt: at("2026-09-25T10:05"),
          writes: 2,
        }),
      ],
      { now: NOW, apps, locale: L },
    );
    expect(g.sessions[0].appName).toBe("Script");
    expect(g.sessions[0].range).toBe("9:59–10:05 AM");
    expect(g.sessions[0].open).toBe(false);
  });

  test("a session that kept nothing has no group", () => {
    const g = groupHistory([], [session({ sid: "s", app: "text" })], { now: NOW, apps });
    expect(g.sessions).toEqual([]);
  });
});
