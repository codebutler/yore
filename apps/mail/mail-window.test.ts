import { itemAt } from "../../sdk/std/array.ts";
import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { Box, Widget } from "../../sdk/gui/toolkit.ts";
import { registerPreviewRenderer } from "../../sdk/system/mail/previews.ts";
import { createMailPreview } from "./mail-window.ts";

function previewText(host: Box): string | undefined {
  const child = itemAt(host.childNodes, 0);
  if (!child) return undefined;
  if (!(child instanceof Widget))
    throw new Error("Mail preview fixture requires a text-capable widget");
  return child.getText();
}

const secret = "23a3fa744532ed3be18814074ed93f0a";
const envelope = (kind: string) => ({
  kind,
  body: JSON.stringify({
    eventId: "preview-event",
    sequence: 0,
    title: "A meeting",
    dtStart: 1_800_000_000_000,
    dtEnd: 1_800_003_600_000,
    meeting: { kind: "buzz-room", room: "cal-preview", password: secret },
  }),
});

test("an unknown custom-kind letter never displays its raw payload", async () => {
  const host = new Box();
  await createMailPreview(host).setBody(envelope("mail-preview-unknown-test"));
  const text = previewText(host) || "";
  expect(text).toContain("Open");
  expect(text).not.toContain(secret);
});

test("a failed custom renderer never displays its raw payload", async () => {
  const kind = "mail-preview-throws-test";
  registerPreviewRenderer(kind, () => {
    throw new Error("failed");
  });
  const host = new Box();
  await createMailPreview(host).setBody(envelope(kind));
  const text = previewText(host) || "";
  expect(text).toContain("Open");
  expect(text).not.toContain(secret);
});

test("an owning app can register its renderer when Mail opens first", async () => {
  const kind = "mail-preview-lazy-test";
  const host = new Box();
  const preview = createMailPreview(host, (requested) => {
    return fixturePromise(() => {
      expect(requested).toBe(kind);
      registerPreviewRenderer(kind, () => new Box().text("Invitation card"));
    });
  });
  await preview.setBody(envelope(kind));
  expect(previewText(host)).toBe("Invitation card");
});

test("a late renderer cannot replace a newer selection", async () => {
  const kind = "mail-preview-late-test";
  const host = new Box();
  let complete!: () => void;
  const loading = new Promise<void>((resolve) => (complete = resolve));
  const preview = createMailPreview(host, async () => {
    await loading;
    registerPreviewRenderer(kind, () => new Box().text("Old invitation"));
  });
  const pending = preview.setBody(envelope(kind));
  await preview.setBody({ body: "New ordinary letter" });
  complete();
  await pending;
  expect(previewText(host)).toBe("New ordinary letter");
});
