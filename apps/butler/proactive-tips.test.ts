import { expect, test } from "bun:test";
import type { AwarenessSnapshot } from "../../../sdk/system/awareness/internal/awareness-state.ts";
import { now } from "../../../sdk/std/time.ts";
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
    idleMs: 8_000,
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
  expect(gateReason(base({ idleMs: 500 }), { mode: "tips", busy: false, lastFireAt: 0 })).toBe(
    "idle",
  );
  expect(gateReason(base(), { mode: "tips", busy: false, lastFireAt: 0 })).toBe("ok");
});

test("meeting-soon tip has Open Calendar choice", () => {
  const start = now().getTime() + 10 * 60_000;
  const tip = matchCannedTip(
    base({
      calendar: { eventsToday: 1, nextEvent: { title: "Standup", dtStart: start } },
      idleMs: 10_000,
    }),
  );
  expect(tip?.id).toBe("meeting-soon");
  expect(tip?.choices.some((c) => c.action.kind === "open_app")).toBe(true);
  expect(tip?.choices.some((c) => c.action.kind === "dismiss")).toBe(true);
});

test("offline-networked has Network Status choice", () => {
  const tip = matchCannedTip(
    base({
      network: "offline",
      focus: { appId: "mail", windowId: null, title: "Mail" },
      idleMs: 15_000,
    }),
  );
  expect(tip?.id).toBe("offline-networked");
  expect(tip?.choices[0]?.action).toEqual({ kind: "open_network_status" });
});

test("parseProactiveReply builds Clippy choices from help/dismiss", () => {
  expect(parseProactiveReply('{"action":"silent"}')).toEqual({ kind: "silent" });
  const tip = parseProactiveReply(
    JSON.stringify({
      action: "tip",
      text: "It looks like you're writing a letter. Would you like help?",
      choices: [
        {
          label: "Get help with writing the letter",
          do: "help",
          prompt: "Help me finish this letter using tools.",
        },
        { label: "Just type the letter without help", do: "dismiss" },
      ],
    }),
  );
  expect(tip.kind).toBe("tip");
  if (tip.kind === "tip") {
    expect(tip.tip.text).toContain("letter");
    expect(tip.tip.choices).toHaveLength(2);
    expect(tip.tip.choices[0]?.action).toEqual({
      kind: "help",
      prompt: "Help me finish this letter using tools.",
    });
    expect(tip.tip.choices[1]?.action).toEqual({ kind: "dismiss" });
  }
});

test("parseProactiveReply synthesizes choices for legacy openApp", () => {
  const tip = parseProactiveReply('{"action":"tip","text":"Meeting soon?","openApp":"calendar"}');
  expect(tip.kind).toBe("tip");
  if (tip.kind === "tip") {
    expect(tip.tip.choices[0]?.action).toEqual({ kind: "open_app", app: "calendar" });
    expect(tip.tip.choices.some((c) => c.action.kind === "dismiss")).toBe(true);
  }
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

test("doc-getting-started matches short focused Text buffer with help choice", () => {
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
      idleMs: 8_000,
    }),
  );
  expect(tip?.id).toBe("doc-getting-started");
  expect(tip?.choices[0]?.action.kind).toBe("help");
});
