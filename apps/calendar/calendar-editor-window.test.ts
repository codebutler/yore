import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { Button, Checkbox, Select } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { now } from "../../sdk/std/time.ts";
import { createEditorDriver } from "./calendar-editor-window.ts";
import { countsAsMeeting } from "./busy.ts";
import type { CalendarEventRecord } from "./store.ts";

function calendarSelect(root: WidgetNode): Select {
  const pending = [root];
  while (pending.length) {
    const node = requiredFixtureValue(
      pending.pop(),
      "apps/calendar/calendar-editor-window.test.ts requires pending.pop()",
    );
    if (
      node instanceof Select &&
      node.getEntries().some((entry) => "value" in entry && entry.value === "family")
    )
      return node;
    pending.push(...node.childNodes);
  }
  throw new Error("Calendar select missing");
}

test("a shared-calendar save cannot persist or send invitees", () => {
  const editor = createEditorDriver(
    {
      title: "Practice",
      dtStart: Date.now(),
      dtEnd: Date.now() + 3600000,
      attendees: [{ pubkey: "eli", name: "Eli" }],
      organizer: "me",
      organizerName: "Me",
    },
    {
      calendars: [
        { v: 1, id: "mine", name: "My Calendar", color: "accent", path: "/Calendar" },
        { v: 1, id: "family", name: "Family", color: "share", path: "/Calendar/Family" },
      ],
    },
  );
  expect((editor.collect().attendees as unknown[]).length).toBe(1);
  calendarSelect(editor.root).value("family");
  expect(editor.collect()).toMatchObject({
    calendarId: "family",
    attendees: [],
    organizer: "",
    organizerName: "",
  });
  expect(editor.getInvites()).toEqual([]);
  editor.dispose();
});

test("an invited event can request a Buzz room from the editor", () => {
  const editor = createEditorDriver({
    title: "Design review",
    dtStart: Date.now(),
    dtEnd: Date.now() + 3600000,
    attendees: [{ pubkey: "eli", name: "Eli" }],
  });
  const pending: WidgetNode[] = [editor.root];
  let meetIn: Select | null = null;
  while (pending.length) {
    const node = requiredFixtureValue(
      pending.pop(),
      "an invited event can request a Buzz room from the editor requires pending.pop()",
    );
    if (
      node instanceof Select &&
      node.getEntries().some((entry) => "value" in entry && entry.value === "buzz-room")
    )
      meetIn = node;
    pending.push(...node.childNodes);
  }
  expect(meetIn).not.toBeNull();
  requiredFixtureValue(
    meetIn,
    "an invited event can request a Buzz room from the editor requires meetIn",
  ).value("buzz-room");
  expect(editor.collect().meeting).toBe("buzz-room");
  editor.dispose();
});

test("removing the last invitee drops the room and stops meeting presence", () => {
  const editor = createEditorDriver({
    title: "Design review",
    dtStart: Date.now(),
    dtEnd: Date.now() + 3600000,
    attendees: [{ pubkey: "eli", name: "Eli" }],
    meeting: { kind: "buzz-room", room: "cal-review", password: "ab".repeat(16) },
  });
  const nodes: WidgetNode[] = [editor.root];
  let remove: Button | null = null;
  let meetIn: Select | null = null;
  while (nodes.length) {
    const node = requiredFixtureValue(
      nodes.pop(),
      "removing the last invitee drops the room and stops meeting presence requires nodes.pop()",
    );
    if (node instanceof Button && node.getTooltip() === "Remove") remove = node;
    if (
      node instanceof Select &&
      node.getEntries().some((entry) => "value" in entry && entry.value === "buzz-room")
    )
      meetIn = node;
    nodes.push(...node.childNodes);
  }
  expect(remove).not.toBeNull();
  const renderer = new RecordingRenderer();
  const mounted = editor.root.mount(renderer, "editor");
  renderer.emit({
    type: "press",
    id: requiredFixtureValue(
      remove,
      "removing the last invitee drops the room and stops meeting presence requires remove",
    ).id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(meetIn?.getValue()).toBe("none");
  expect(meetIn?.isEnabled()).toBe(false);
  const saved = editor.collect();
  expect(saved.meeting).toBeNull();
  expect(countsAsMeeting({ ...saved, calendarId: "mine" } as CalendarEventRecord, "me")).toBe(
    false,
  );
  mounted.unmount();
  editor.dispose();
});

test("event title sharing stays local and starts unchecked", () => {
  const editor = createEditorDriver({
    title: "Design review",
    dtStart: Date.now(),
    dtEnd: Date.now() + 3600000,
    attendees: [{ pubkey: "eli", name: "Eli" }],
  });
  const pending: WidgetNode[] = [editor.root];
  let showTitle: Checkbox | null = null;
  while (pending.length) {
    const node = requiredFixtureValue(
      pending.pop(),
      "event title sharing stays local and starts unchecked requires pending.pop()",
    );
    if (node instanceof Checkbox && node.getText() === "Show title to buddies") showTitle = node;
    pending.push(...node.childNodes);
  }
  expect(showTitle).not.toBeNull();
  expect(
    requiredFixtureValue(
      showTitle,
      "event title sharing stays local and starts unchecked requires showTitle",
    ).isChecked(),
  ).toBe(false);
  requiredFixtureValue(
    showTitle,
    "event title sharing stays local and starts unchecked requires showTitle",
  ).checked(true);
  expect(editor.collect().showTitleToBuddies).toBe(true);
  editor.dispose();
});

test("an open editor changes Join Room to Minutes when the event ends", async () => {
  const start = now();
  const editor = createEditorDriver({
    title: "Design review",
    dtStart: start - 60_000,
    dtEnd: start + 100,
    attendees: [{ pubkey: "eli", name: "Eli" }],
    meeting: { kind: "buzz-room", room: "cal-review", password: "ab".repeat(16) },
  });
  try {
    const pending: WidgetNode[] = [editor.root];
    let join: Button | null = null;
    while (pending.length) {
      const node = requiredFixtureValue(
        pending.pop(),
        "an open editor changes Join Room to Minutes when the event ends requires pending.pop()",
      );
      if (node instanceof Button && node.getText() === "Join Room") join = node;
      pending.push(...node.childNodes);
    }
    expect(join).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(
      requiredFixtureValue(
        join,
        "an open editor changes Join Room to Minutes when the event ends requires join",
      ).getText(),
    ).toBe("Minutes");
  } finally {
    editor.dispose();
  }
});
