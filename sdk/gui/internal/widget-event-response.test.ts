import { expect, test } from "bun:test";
import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import { isWidgetEventResponse } from "./widget-event-response.ts";

test("closed replies admit complete payloads including shared file entries", () => {
  const file = { name: "note.txt", mime: "text/plain", bytes: new Uint8Array([1]) };
  const replies: WidgetEventResponse[] = [
    { type: "ignored" },
    { type: "prevent-default" },
    { type: "stop-propagation" },
    { type: "consume" },
    { type: "rich-text-url-policy", allowed: false },
    { type: "rich-text-paste", verdict: { insertText: "paste" } },
    { type: "rich-text-paste", verdict: { insertHtml: "<b>paste</b>" } },
    { type: "rich-text-paste", verdict: "cancel" },
    { type: "rich-text-paste", verdict: "default" },
    { type: "file-drag-start", paths: ["/Home/note.txt"], export: null },
    {
      type: "file-drag-start",
      paths: [],
      itemId: "row",
      exportRefused: true,
      export: { files: [file, { name: "folder", children: [file] }], download: file },
    },
    { type: "file-drop-over", accepted: true, effect: "move", targetRevision: 3 },
  ];
  for (const reply of replies) expect(isWidgetEventResponse(reply)).toBe(true);
});

test("incidental values, bogus kinds and missing reply payloads are ignored", () => {
  const malformed: unknown[] = [
    undefined,
    null,
    false,
    1,
    "consume",
    {},
    { type: "bogus" },
    { type: "rich-text-paste" },
    { type: "rich-text-paste", verdict: { insertText: 1 } },
    { type: "rich-text-url-policy" },
    { type: "rich-text-url-policy", allowed: "yes" },
    { type: "file-drop-over", accepted: true },
    { type: "file-drop-over", accepted: true, effect: "delete" },
    { type: "file-drag-start", paths: [], export: {} },
    { type: "file-drag-start", paths: [1], export: null },
  ];
  for (const value of malformed) expect(isWidgetEventResponse(value)).toBe(false);
});

test("a cyclic folder payload fails validation without recursing indefinitely", () => {
  const folder: { name: string; children: unknown[] } = { name: "loop", children: [] };
  folder.children.push(folder);
  const file = { name: "note.txt", mime: "text/plain", bytes: new Uint8Array() };
  expect(
    isWidgetEventResponse({
      type: "file-drag-start",
      paths: [],
      export: { files: [folder], download: file },
    }),
  ).toBe(false);
});
