import { expect, test } from "bun:test";
import { Select } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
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
