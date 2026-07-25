import { expect, test } from "bun:test";
import type { AwarenessSnapshot } from "../../awareness-state.ts";
import { now } from "../../time.ts";
import { matchCannedTip } from "./proactive-tips.ts";
import { gateReason } from "./proactive.ts";
import { parseProactiveReply } from "./proactive-parse.ts";
import { shouldAskModel } from "./proactive-context.ts";

function base(over: Partial<AwarenessSnapshot> = {}): AwarenessSnapshot {
  return {
    focus: null,
    document: null,
    activity: { music: null, game: null },
    mail: { unread: 0 },
    calendar: { eventsToday: 0, nextEvent: null },
    tasks: { dueToday: 0 },
    network: "online",
    idleMs: 20_000,
    screensaver: false,
    modalOpen: false,
    updatedAt: Date.now(),
    ...over,
  };
}

test("gateReason blocks gaming / screensaver / cooldown", () => {
  expect(
    gateReason(base({ activity: { music: null, game: { id: "doom", label: "Doom" } } }), {
      mode: "tips",
      busy: false,
      lastFireAt: 0,
    }),
  ).toBe("gaming");
  expect(
    gateReason(base({ screensaver: true }), { mode: "tips", busy: false, lastFireAt: 0 }),
  ).toBe("screensaver");
  expect(
    gateReason(base(), { mode: "tips", busy: false, lastFireAt: Date.now(), now: Date.now() }),
  ).toBe("cooldown");
  expect(gateReason(base(), { mode: "off", busy: false, lastFireAt: 0 })).toBe("off");
  expect(gateReason(base({ idleMs: 1000 }), { mode: "tips", busy: false, lastFireAt: 0 })).toBe(
    "idle",
  );
  expect(gateReason(base(), { mode: "tips", busy: false, lastFireAt: 0 })).toBe("ok");
});

test("meeting-soon matches when event is within 15 minutes", () => {
  const start = now().getTime() + 10 * 60_000;
  const tip = matchCannedTip(
    base({
      calendar: { eventsToday: 1, nextEvent: { title: "Standup", dtStart: start } },
      idleMs: 10_000,
    }),
  );
  expect(tip?.id).toBe("meeting-soon");
  expect(tip?.text).toContain("Standup");
});

test("offline-networked matches mail focus while offline", () => {
  const tip = matchCannedTip(
    base({
      network: "offline",
      focus: { appId: "mail", windowId: null, title: "Mail" },
      idleMs: 15_000,
    }),
  );
  expect(tip?.id).toBe("offline-networked");
  expect(tip?.action).toEqual({ kind: "open_network_status" });
});

test("parseProactiveReply accepts tip and silent", () => {
  expect(parseProactiveReply('{"action":"silent"}')).toEqual({ kind: "silent" });
  const tip = parseProactiveReply(
    'Sure. {"action":"tip","text":"Looks like a letter — add a greeting?","openApp":null}',
  );
  expect(tip.kind).toBe("tip");
  if (tip.kind === "tip") {
    expect(tip.tip.text).toContain("greeting");
    expect(tip.tip.action).toEqual({ kind: "none" });
  }
  expect(parseProactiveReply("not json").kind).toBe("invalid");
});

test("shouldAskModel requires focused meaty text/page doc", () => {
  expect(shouldAskModel(base())).toBe(false);
  expect(
    shouldAskModel(
      base({
        focus: { appId: "text", windowId: "1", title: "a.txt" },
        document: {
          appId: "text",
          path: "/Home/a.txt",
          title: "a.txt",
          dirty: true,
          text: "too short",
          selection: null,
        },
        idleMs: 25_000,
      }),
    ),
  ).toBe(false);
  expect(
    shouldAskModel(
      base({
        focus: { appId: "text", windowId: "1", title: "a.txt" },
        document: {
          appId: "text",
          path: "/Home/a.txt",
          title: "a.txt",
          dirty: true,
          text: "Hi Mom, I hope you are well.",
          selection: null,
        },
        idleMs: 25_000,
      }),
    ),
  ).toBe(true);
});

test("doc-getting-started matches short focused Text buffer", () => {
  const tip = matchCannedTip(
    base({
      focus: { appId: "text", windowId: "1", title: "a.txt" },
      document: {
        appId: "text",
        path: "/Home/a.txt",
        title: "a.txt",
        dirty: true,
        text: "hello there",
        selection: null,
      },
      idleMs: 20_000,
    }),
  );
  expect(tip?.id).toBe("doc-getting-started");
});
