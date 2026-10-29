import { expect, test } from "bun:test";
import { Button, Checkbox, Select } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { now } from "../../sdk/std/time.ts";
import { createEditorDriver } from "./calendar-editor-window.ts";

function calendarSelect(root: WidgetNode): Select {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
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
    const node = pending.pop()!;
    if (
      node instanceof Select &&
      node.getEntries().some((entry) => "value" in entry && entry.value === "buzz-room")
    )
      meetIn = node;
    pending.push(...node.childNodes);
  }
  expect(meetIn).not.toBeNull();
  meetIn!.value("buzz-room");
  expect(editor.collect().meeting).toBe("buzz-room");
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
    const node = pending.pop()!;
    if (node instanceof Checkbox && node.getText() === "Show title to buddies") showTitle = node;
    pending.push(...node.childNodes);
  }
  expect(showTitle).not.toBeNull();
  expect(showTitle!.isChecked()).toBe(false);
  showTitle!.checked(true);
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
      const node = pending.pop()!;
      if (node instanceof Button && node.getText() === "Join Room") join = node;
      pending.push(...node.childNodes);
    }
    expect(join).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(join!.getText()).toBe("Minutes");
  } finally {
    editor.dispose();
  }
});
