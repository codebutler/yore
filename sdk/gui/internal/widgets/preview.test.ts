// The Preview widget: the host's previews service draws the view; the value
// itself is never shown as text, and a late view for older content never
// replaces newer content. (These were Mail's own preview tests before Mail
// became a Wrench app: mail-window.test.ts.)

import { expect, test } from "bun:test";
import type { JsonValue } from "../../../std/json-value.ts";
import { itemAt } from "../../../std/array.ts";
import { memoryWidgetState, type PreviewHost } from "../host-services.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { Box } from "./box.ts";
import { Preview } from "./preview.ts";
import { Text } from "./text.ts";

const secret = "23a3fa744532ed3be18814074ed93f0a";
const letter = (kind: string) => ({
  kind,
  value: { body: JSON.stringify({ title: "A meeting", password: secret }) },
});

/** What the preview shows as text, its view's included. */
function shown(preview: Preview): string {
  const texts: string[] = [];
  const walk = (node: { childNodes: readonly unknown[] }): void => {
    for (const child of node.childNodes) {
      if (child instanceof Text) texts.push(child.getText());
      if (child instanceof Box || child instanceof Text) walk(child);
    }
  };
  walk(preview);
  return texts.join("|");
}

function mounted(previews?: PreviewHost) {
  const host = recordingEnvironment(320, true, {
    host: { widgetState: memoryWidgetState(), ...(previews ? { previews } : {}) },
  });
  const preview = new Preview();
  preview.mount(host.renderer, "root", host.environment);
  return { preview, dispose: () => host.environment.dispose() };
}

/** A previews service that draws `kind` as a Text of its value's title. */
function drawing(kind: string, gate?: Promise<void>): PreviewHost {
  return {
    mount: async (slot, k, value: JsonValue) => {
      await gate;
      if (k !== kind) return null;
      const card = new Text(`card for ${k}`);
      slot.replaceChildren([card]);
      return () => {
        slot.remove(card);
        card.dispose();
      };
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a kind no program draws shows the fallback, never its value", async () => {
  const { preview, dispose } = mounted(drawing("calendar-invite"));
  preview.preview(letter("unknown-kind"));
  await settle();
  expect(shown(preview)).toContain("Open that app");
  expect(shown(preview)).not.toContain(secret);
  dispose();
});

test("a failing view shows the fallback, never the value", async () => {
  const { preview, dispose } = mounted({
    mount: () => Promise.reject(new Error("failed")),
  });
  preview.preview(letter("calendar-invite"));
  await settle();
  expect(shown(preview)).toContain("Open that app");
  expect(shown(preview)).not.toContain(secret);
  dispose();
});

test("the owning program's view replaces the fallback", async () => {
  const { preview, dispose } = mounted(drawing("calendar-invite"));
  preview.preview(letter("calendar-invite"));
  expect(shown(preview)).toContain("Open that app");
  await settle();
  expect(shown(preview)).toBe("card for calendar-invite");
  preview.preview(null);
  expect(itemAt(preview.childNodes, 0)).toBeUndefined();
  dispose();
});

test("a late view cannot replace newer content", async () => {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const { preview, dispose } = mounted(drawing("calendar-invite", gate));
  preview.preview(letter("calendar-invite"));
  preview.preview(letter("atlas-directions"));
  open();
  await settle();
  expect(shown(preview)).not.toContain("card for calendar-invite");
  expect(shown(preview)).toContain("Open that app");
  dispose();
});

test("with no previews service, the fallback stays", async () => {
  const { preview, dispose } = mounted();
  preview.fallback("Open Calendar to see this invite.");
  preview.preview(letter("calendar-invite"));
  await settle();
  expect(shown(preview)).toBe("Open Calendar to see this invite.");
  dispose();
});
