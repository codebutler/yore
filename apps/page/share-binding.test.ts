import { expect, test } from "bun:test";
import { applyTextDiff } from "../../sdk/net/yorelink/internal/text-diff.ts";
import { Y } from "../../vendor/yjs/yjs.mjs";
import { createPageBinding } from "./share-binding.ts";

test("host seed awaits the captured checkpoint and subsequent push diffs from that snapshot", async () => {
  const doc = new Y.Doc();
  let release!: (html: string) => void;
  const checkpoint = new Promise<string>((resolve) => {
    release = resolve;
  });
  let current = "old";
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => current,
      collabCheckpoint: () => checkpoint,
      collabWrite: (html) => {
        current = html;
      },
    },
    applyTextDiff,
  );
  try {
    const seeding = binding.seed();
    expect(doc.getText("html").toString()).toBe("");
    current = "accepted plus later";
    release("accepted");
    await seeding;
    expect(doc.getText("html").toString()).toBe("accepted");
    binding.observe();
    binding.push();
    expect(doc.getText("html").toString()).toBe(current);
    doc.transact(() => {
      doc.getText("html").insert(0, "remote ");
    }, "remote");
    expect(current).toBe("remote accepted plus later");
  } finally {
    binding.unobserve();
    doc.destroy();
  }
});

test("failed seed preserves checkpoint failure and publishes no stale HTML", async () => {
  const doc = new Y.Doc();
  const failure = { kind: "editor checkpoint failed" };
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => "stale",
      collabCheckpoint: async () => {
        throw failure;
      },
      collabWrite: () => {},
    },
    applyTextDiff,
  );
  try {
    expect(await binding.seed().catch((error) => error)).toBe(failure);
    expect(doc.getText("html").toString()).toBe("");
  } finally {
    doc.destroy();
  }
});
