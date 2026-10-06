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
  let captures = 0;
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => current,
      collabCheckpoint: () => (captures++ === 0 ? checkpoint : Promise.resolve(current)),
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
    await binding.push();
    expect(doc.getText("html").toString()).toBe(current);
    doc.transact(() => {
      doc.getText("html").insert(0, "remote ");
    }, "remote");
    expect(current).toBe("remote accepted plus later");
  } finally {
    await binding.unobserve();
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

test("local checkpoints publish in request order even when reads resolve backwards", async () => {
  const doc = new Y.Doc();
  const releases: ((value: string) => void)[] = [];
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => "",
      collabCheckpoint: () =>
        new Promise((resolve) => {
          releases.push(resolve);
        }),
      collabWrite: () => {
        throw new Error("local publication must not reapply remotely");
      },
    },
    applyTextDiff,
  );
  try {
    binding.observe();
    const first = binding.push(),
      second = binding.push();
    releases[1]("second");
    await Promise.resolve();
    expect(doc.getText("html").toString()).toBe("");
    releases[0]("first");
    await first;
    await second;
    expect(doc.getText("html").toString()).toBe("second");
  } finally {
    await binding.unobserve();
    doc.destroy();
  }
});

test("a remote edit invalidates a pending local checkpoint", async () => {
  const doc = new Y.Doc();
  let release!: (value: string) => void;
  let current = "";
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => current,
      collabCheckpoint: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      collabWrite: (html) => {
        current = html;
      },
    },
    applyTextDiff,
  );
  try {
    binding.observe();
    const pending = binding.push().catch((error) => error);
    doc.getText("html").insert(0, "remote");
    release("stale local");
    expect((await pending).message).toContain("superseded by remote edit");
    expect(doc.getText("html").toString()).toBe("remote");
    expect(current).toBe("remote");
  } finally {
    await binding.unobserve();
    doc.destroy();
  }
});

test("retirement awaits pending capture and prevents publication", async () => {
  const doc = new Y.Doc();
  let release!: (value: string) => void;
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => "",
      collabCheckpoint: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      collabWrite: () => {},
    },
    applyTextDiff,
  );
  try {
    const pending = binding.push().catch((error) => error);
    let retired = false;
    const retirement = binding.unobserve().then(() => {
      retired = true;
    });
    await Promise.resolve();
    expect(retired).toBe(false);
    release("late");
    expect((await pending).message).toContain("retired");
    await retirement;
    expect(doc.getText("html").toString()).toBe("");
  } finally {
    doc.destroy();
  }
});

test("capture failure retains identity and does not poison later publication", async () => {
  const doc = new Y.Doc();
  const failure = { kind: "checkpoint failed" };
  let attempt = 0;
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => "",
      collabCheckpoint: async () => {
        if (attempt++ === 0) throw failure;
        return "retry";
      },
      collabWrite: () => {},
    },
    applyTextDiff,
  );
  try {
    const rejected = binding.push().catch((error) => error);
    const retry = binding.push();
    expect(await rejected).toBe(failure);
    await retry;
    expect(doc.getText("html").toString()).toBe("retry");
  } finally {
    await binding.unobserve();
    doc.destroy();
  }
});
