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
    await binding.push();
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

test("remote replacements are ordered and retirement awaits their receipts", async () => {
  const doc = new Y.Doc();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes: string[] = [];
  let current = "";
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => current,
      collabCheckpoint: async () => current,
      collabWrite: async (html) => {
        writes.push(html);
        if (writes.length === 1) await held;
        current = html;
      },
    },
    applyTextDiff,
  );
  try {
    binding.observe();
    doc.getText("html").insert(0, "one");
    doc.getText("html").insert(3, " two");
    await Promise.resolve();
    expect(writes).toEqual(["one"]);
    let done = false;
    const retirement = binding.unobserve().then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    release();
    await retirement;
    expect(writes).toEqual(["one", "one two"]);
    expect(current).toBe("one two");
  } finally {
    release();
    doc.destroy();
  }
});

test("remote failure retains identity through push and awaited retirement", async () => {
  const doc = new Y.Doc();
  const failure = { kind: "remote admission failed" };
  let writes = 0;
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => "",
      collabCheckpoint: async () => "stale local",
      collabWrite: async () => {
        writes++;
        throw failure;
      },
    },
    applyTextDiff,
  );
  try {
    binding.observe();
    doc.getText("html").insert(0, "remote");
    expect(await binding.push().catch((error) => error)).toBe(failure);
    doc.getText("html").insert(6, " later");
    expect(await binding.unobserve().catch((error) => error)).toBe(failure);
    expect(writes).toBe(1);
    expect(doc.getText("html").toString()).toBe("remote later");
  } finally {
    doc.destroy();
  }
});

test("a new host publishes paired HTML and tree while an old peer edits only HTML", async () => {
  const host = new Y.Doc();
  const oldPeer = new Y.Doc();
  let current = "<p>Host</p>";
  const binding = createPageBinding(
    host,
    {
      collabRead: () => current,
      collabCheckpoint: async () => {
        throw new Error("new Page must capture HTML and tree together");
      },
      collabCheckpointDocument: async () => ({ html: current, treeBody: `tree:${current}` }),
      collabWrite: (html) => {
        current = html;
      },
    },
    applyTextDiff,
  );
  try {
    await binding.seed();
    const html = host.getText("html");
    const tree = host.getMap<{ html: string; treeBody: string }>("page-tree-v1");
    expect(html.toString()).toBe("<p>Host</p>");
    expect(tree.get("snapshot")).toEqual({ html: "<p>Host</p>", treeBody: "tree:<p>Host</p>" });

    // An older peer has no tree capability and sees the unchanged HTML root.
    Y.applyUpdate(oldPeer, Y.encodeStateAsUpdate(host));
    expect(oldPeer.getText("html").toString()).toBe("<p>Host</p>");
    binding.observe();
    oldPeer.getText("html").delete(0, oldPeer.getText("html").length);
    oldPeer.getText("html").insert(0, "<p>Old edit</p>");
    Y.applyUpdate(host, Y.encodeStateAsUpdate(oldPeer, Y.encodeStateVector(host)));
    await binding.push(); // await the remote receipt
    expect(current).toBe("<p>Old edit</p>");
    expect(tree.get("snapshot")?.html).toBe("<p>Host</p>");
    expect(tree.get("snapshot")?.html).not.toBe(html.toString());

    // A later new-client publication refreshes both roots; old peers still
    // receive the HTML edit through the original Y.Text field.
    current = "<p>New edit</p>";
    await binding.push();
    expect(tree.get("snapshot")).toEqual({
      html: "<p>New edit</p>",
      treeBody: "tree:<p>New edit</p>",
    });
    Y.applyUpdate(oldPeer, Y.encodeStateAsUpdate(host, Y.encodeStateVector(oldPeer)));
    expect(oldPeer.getText("html").toString()).toBe("<p>New edit</p>");
  } finally {
    await binding.unobserve();
    host.destroy();
    oldPeer.destroy();
  }
});

test("HTML observers see the matching tree snapshot in the same Yjs transaction", async () => {
  const doc = new Y.Doc();
  let current = "<p>Before</p>";
  const pairs: Array<{ html: string; treeHtml: string | undefined }> = [];
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => current,
      collabCheckpoint: async () => current,
      collabCheckpointDocument: async () => ({ html: current, treeBody: `tree:${current}` }),
      collabWrite: () => {},
    },
    applyTextDiff,
  );
  try {
    await binding.seed();
    const html = doc.getText("html");
    const tree = doc.getMap<{ html: string; treeBody: string }>("page-tree-v1");
    html.observe(() => pairs.push({ html: html.toString(), treeHtml: tree.get("snapshot")?.html }));
    binding.observe();
    current = "<p>After</p>";
    await binding.push();
    expect(pairs).toEqual([{ html: "<p>After</p>", treeHtml: "<p>After</p>" }]);
  } finally {
    await binding.unobserve();
    doc.destroy();
  }
});

test("failed paired capture leaves both peer channels at the previous revision", async () => {
  const doc = new Y.Doc();
  const failure = { kind: "tree checkpoint failed" };
  let current = "<p>Initial</p>";
  let captures = 0;
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => current,
      collabCheckpoint: async () => current,
      collabCheckpointDocument: async () => {
        if (captures++ > 0) throw failure;
        return { html: current, treeBody: `tree:${current}` };
      },
      collabWrite: () => {},
    },
    applyTextDiff,
  );
  try {
    await binding.seed();
    binding.observe();
    current = "<p>Unpublished</p>";
    expect(await binding.push().catch((error) => error)).toBe(failure);
    expect(doc.getText("html").toString()).toBe("<p>Initial</p>");
    expect(doc.getMap("page-tree-v1").get("snapshot")).toEqual({
      html: "<p>Initial</p>",
      treeBody: "tree:<p>Initial</p>",
    });
  } finally {
    await binding.unobserve();
    doc.destroy();
  }
});
