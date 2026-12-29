import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { applyTextDiff } from "../../sdk/net/yorelink/internal/text-diff.ts";
import { Y } from "../../vendor/yjs/yjs.mjs";
import { encodeRichTextDocument, richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";
import { parseRichHtml } from "../../sdk/platform/renderer/rich-text-html.ts";
import { admittedPagePeerTree, receivePagePeerStructuralSnapshot } from "./peer-snapshot.ts";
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

test("the page hears of each binding as it begins", async () => {
  const doc = new Y.Doc();
  const calls: string[] = [];
  const entry = {
    collabStarted: () => void calls.push("started"),
    collabRead: () => {
      calls.push("read");
      return "";
    },
    collabCheckpoint: () => Promise.resolve(""),
    collabWrite: () => {},
  };
  for (let share = 0; share < 2; share++)
    await createPageBinding(doc, entry, applyTextDiff).unobserve();
  expect(calls).toEqual(["started", "read", "started", "read"]);
  doc.destroy();
});

test("failed seed preserves checkpoint failure and publishes no stale HTML", async () => {
  const doc = new Y.Doc();
  const failure = { kind: "editor checkpoint failed" };
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => "stale",
      collabCheckpoint: () => {
        return fixturePromise(() => {
          // oxlint-disable-next-line typescript/only-throw-error -- Verify the original non-Error checkpoint rejection is preserved.
          throw failure;
        });
      },
      collabWrite: () => {},
    },
    applyTextDiff,
  );
  try {
    expect(await binding.seed().catch((error: unknown) => error)).toBe(failure);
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
    const pending = binding.push().catch((error: unknown) => error);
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
    const pending = binding.push().catch((error: unknown) => error);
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
      collabCheckpoint: () => {
        return fixturePromise(() => {
          // oxlint-disable-next-line typescript/only-throw-error -- Preserve a non-Error rejection across the checkpoint retry.
          if (attempt++ === 0) throw failure;
          return "retry";
        });
      },
      collabWrite: () => {},
    },
    applyTextDiff,
  );
  try {
    const rejected = binding.push().catch((error: unknown) => error);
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
      collabCheckpoint: () => fixturePromise(() => current),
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
      collabCheckpoint: () => fixturePromise(() => "stale local"),
      collabWrite: () => {
        return fixturePromise(() => {
          writes++;
          // oxlint-disable-next-line typescript/only-throw-error -- Verify the original non-Error checkpoint rejection is preserved.
          throw failure;
        });
      },
    },
    applyTextDiff,
  );
  try {
    binding.observe();
    doc.getText("html").insert(0, "remote");
    expect(await binding.push().catch((error: unknown) => error)).toBe(failure);
    doc.getText("html").insert(6, " later");
    expect(await binding.unobserve().catch((error: unknown) => error)).toBe(failure);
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
      collabCheckpoint: () => {
        return fixturePromise(() => {
          throw new Error("new Page must capture HTML and tree together");
        });
      },
      collabCheckpointDocument: () =>
        fixturePromise(() => ({ html: current, treeBody: `tree:${current}` })),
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
      collabCheckpoint: () => fixturePromise(() => current),
      collabCheckpointDocument: () =>
        fixturePromise(() => ({ html: current, treeBody: `tree:${current}` })),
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
      collabCheckpoint: () => fixturePromise(() => current),
      collabCheckpointDocument: () => {
        return fixturePromise(() => {
          // oxlint-disable-next-line typescript/only-throw-error -- Preserve a non-Error structural checkpoint rejection.
          if (captures++ > 0) throw failure;
          return { html: current, treeBody: `tree:${current}` };
        });
      },
      collabWrite: () => {},
    },
    applyTextDiff,
  );
  try {
    await binding.seed();
    binding.observe();
    current = "<p>Unpublished</p>";
    expect(await binding.push().catch((error: unknown) => error)).toBe(failure);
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

test("new peers receive matching tree, while old-peer edits and malformed trees use HTML", async () => {
  const host = new Y.Doc();
  const receiver = new Y.Doc();
  const policy = richTextDocumentPolicy(() => true);
  const writes: string[] = [];
  let current = "";
  const binding = createPageBinding(
    receiver,
    {
      collabRead: () => current,
      collabCheckpoint: () => fixturePromise(() => current),
      collabWrite: (html) => {
        current = html;
        writes.push(`html:${html}`);
      },
      collabWriteTree: (snapshot) => {
        const admitted = admittedPagePeerTree(snapshot, snapshot.html, policy);
        current = snapshot.html;
        writes.push(admitted ? `tree:${snapshot.html}` : `html:${snapshot.html}`);
      },
    },
    applyTextDiff,
  );
  const publish = (html: string, treeBody?: string) => {
    host.transact(() => {
      const text = host.getText("html");
      text.delete(0, text.length);
      text.insert(0, html);
      if (treeBody !== undefined) host.getMap("page-tree-v1").set("snapshot", { html, treeBody });
    });
    Y.applyUpdate(receiver, Y.encodeStateAsUpdate(host, Y.encodeStateVector(receiver)));
  };
  try {
    binding.observe();
    const rich = parseRichHtml("<p>New <strong>peer</strong></p>", policy);
    publish(rich.html, encodeRichTextDocument(rich.root, policy));
    await binding.push();
    expect(writes).toEqual([`tree:${rich.html}`]);

    // A legacy edit can touch Y.Text without changing its final HTML. Its
    // unchanged sibling is not a fresh structural publication.
    current = "<p>Local diverged</p>";
    publish(rich.html);
    await binding.push();
    expect(writes.at(-1)).toBe(`html:${rich.html}`);

    // An older peer changes only Y.Text, leaving the tree identity stale.
    publish("<p>Old peer</p>");
    await binding.push();
    expect(writes.at(-1)).toBe("html:<p>Old peer</p>");

    publish("<p>Malformed</p>", "YORE-RICH-TEXT\n{bad json");
    await binding.push();
    expect(writes.at(-1)).toBe("html:<p>Malformed</p>");

    // Same-HTML structural-only updates await a separate revision contract.
    const before = writes.length;
    host.getMap("page-tree-v1").set("snapshot", {
      html: "<p>Malformed</p>",
      treeBody: "another structure",
    });
    Y.applyUpdate(receiver, Y.encodeStateAsUpdate(host, Y.encodeStateVector(receiver)));
    await binding.push();
    expect(writes).toHaveLength(before);
  } finally {
    await binding.unobserve();
    host.destroy();
    receiver.destroy();
  }
});

test("map-only structural revisions reach the editor while old HTML edits leave the tree alone", async () => {
  const doc = new Y.Doc();
  const policy = richTextDocumentPolicy(() => true);
  const html = "<p>ab</p>";
  doc.getText("html").insert(0, html);
  const admitted = parseRichHtml(html, policy);
  const paragraph = admitted.root.childNodes[0];
  const text = paragraph.childNodes[0];
  const split = {
    ...admitted.root,
    childNodes: [
      {
        ...paragraph,
        childNodes: [
          { ...text, data: "a" },
          { ...text, data: "b" },
        ],
      },
    ],
  };
  const receipts: string[] = [];
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => html,
      collabCheckpoint: () => fixturePromise(() => html),
      collabWrite: () => {
        throw new Error("equal HTML must not be reloaded");
      },
      collabWriteStructuralTree: (snapshot) =>
        receivePagePeerStructuralSnapshot(snapshot, policy, {
          receiveTree: (root, options) => {
            return fixturePromise(() => {
              receipts.push(
                `${String(options.adoptEquivalentStructure)}:${String(root.childNodes[0].childNodes.length)}`,
              );
              return html;
            });
          },
        }).then(() => {}),
    },
    applyTextDiff,
  );
  try {
    binding.observe();
    doc.getMap("page-tree-v1").set("snapshot", {
      html,
      treeBody: encodeRichTextDocument(split, policy),
    });
    await binding.push();
    expect(receipts).toEqual(["true:2"]);

    // Invalid and mismatched map revisions cannot touch the editor.
    doc.getMap("page-tree-v1").set("snapshot", { html, treeBody: "YORE-RICH-TEXT\n{bad" });
    await binding.push();
    doc.getMap("page-tree-v1").set("snapshot", {
      html: "<p>stale</p>",
      treeBody: encodeRichTextDocument(split, policy),
    });
    await binding.push();
    expect(receipts).toEqual(["true:2"]);

    // A legacy peer can change Y.Text without publishing a tree revision.
    doc.transact(() => {
      const text = doc.getText("html");
      text.delete(0, text.length);
      text.insert(0, html);
    });
    await binding.push();
    expect(receipts).toEqual(["true:2"]);
  } finally {
    await binding.unobserve();
    doc.destroy();
  }
});

test("map-only revisions serialize receipts and supersede a pending local capture", async () => {
  const doc = new Y.Doc();
  const html = "<p>same</p>";
  doc.getText("html").insert(0, html);
  const receipts: string[] = [];
  let releaseReceipt!: () => void;
  let releaseCapture!: (snapshot: { html: string; treeBody: string }) => void;
  const binding = createPageBinding(
    doc,
    {
      collabRead: () => html,
      collabCheckpoint: () => fixturePromise(() => html),
      collabCheckpointDocument: () =>
        new Promise((resolve) => {
          releaseCapture = resolve;
        }),
      collabWrite: () => {},
      collabWriteStructuralTree: async ({ treeBody }) => {
        receipts.push(treeBody);
        if (treeBody === "one") await new Promise<void>((resolve) => (releaseReceipt = resolve));
      },
    },
    applyTextDiff,
  );
  try {
    binding.observe();
    const pending = binding.push();
    doc.getMap("page-tree-v1").set("snapshot", { html, treeBody: "one" });
    doc.getMap("page-tree-v1").set("snapshot", { html, treeBody: "two" });
    await Promise.resolve();
    expect(receipts).toEqual(["one"]);
    releaseCapture({ html, treeBody: "local" });
    releaseReceipt();
    expect(await pending.catch((error: unknown) => (error as Error).message)).toBe(
      "Page sharing snapshot superseded by remote edit",
    );
    expect(receipts).toEqual(["one", "two"]);
  } finally {
    await binding.unobserve();
    doc.destroy();
  }
});
