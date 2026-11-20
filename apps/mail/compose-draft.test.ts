import { expect, test } from "bun:test";
import { composeDraft } from "./compose-draft.ts";

test("compose keeps a kind through send", () => {
  const fields = {
    msgId: "m1",
    to: "",
    subject: "Directions",
    body: "A  X",
    kind: "atlas-directions",
  };
  // Autosave's draft, then the letter Send queues (the draft with its recipient).
  const draft = composeDraft(fields);
  expect(draft.kind).toBe("atlas-directions");
  const letter = { ...composeDraft({ ...fields, to: "ab".repeat(32) }), to: "ab".repeat(32) };
  expect(letter).toEqual({
    msgId: "m1",
    to: "ab".repeat(32),
    subject: "Directions",
    body: "A  X",
    kind: "atlas-directions",
  });
  // An ordinary letter has no kind at all.
  expect("kind" in composeDraft({ ...fields, kind: null })).toBe(false);
});
