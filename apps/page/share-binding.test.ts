import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { Y } from "../../vendor/yjs/yjs.mjs";
import { applyWordDiff } from "../../sdk/net/yorelink/collab.ts";
import {
  createPageBinding,
  type PageCheckpoint,
  type PageReceipt,
  type PageShareEntry,
} from "./share-binding.ts";

/** An editor as the binding sees one: it holds HTML, and takes a document in
 *  only over the text it was made from. */
class Editor implements PageShareEntry {
  /** Put before the HTML it is the tree of, when that says more. */
  tree = "";
  /** Every document it was given, as `tree:` or `html:`. */
  readonly given: string[] = [];
  /** Runs once, while the next document is on its way in. */
  meanwhile: (() => void) | null = null;
  fault: { readonly error: unknown } | null = null;

  constructor(public html: string) {}

  type(at: string, text: string): void {
    const offset = this.html.indexOf(at) + at.length;
    this.html = this.html.slice(0, offset) + text + this.html.slice(offset);
  }

  collabRead = (): string => this.html;

  collabCheckpointDocument = (): Promise<PageCheckpoint> =>
    fixturePromise(() => ({
      source: this.html,
      html: this.html,
      treeBody: `${this.tree}${this.html}`,
    }));

  collabReceive = async (content: PageReceipt, over: string): Promise<string | null> => {
    const { meanwhile } = this;
    this.meanwhile = null;
    meanwhile?.();
    await Promise.resolve();
    if (this.fault) throw this.fault.error;
    if (this.html !== over) return null;
    this.given.push(`${content.treeBody === undefined ? "html" : "tree"}:${content.html}`);
    this.html = content.html;
    return this.html;
  };
}

/** Two shared documents joined by hand: what one side sends waits for
 *  `deliver`, as it does on a network. */
function wire(a: Y.Doc, b: Y.Doc) {
  const queue: (() => void)[] = [];
  const join = (from: Y.Doc, to: Y.Doc) => {
    from.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote") queue.push(() => Y.applyUpdate(to, update, "remote"));
    });
  };
  join(a, b);
  join(b, a);
  return {
    deliver() {
      for (const send of queue.splice(0)) send();
    },
    get waiting() {
      return queue.length;
    },
  };
}

/** A host and a guest that share `html`. */
async function pair(html: string) {
  const docs = [new Y.Doc(), new Y.Doc()] as const;
  const host = new Editor(html);
  const guest = new Editor("<p></p>");
  const net = wire(...docs);
  const hostBinding = createPageBinding(docs[0], host, applyWordDiff);
  const guestBinding = createPageBinding(docs[1], guest, applyWordDiff);
  await hostBinding.seed();
  hostBinding.observe();
  guestBinding.observe();
  const settle = async () => {
    do {
      net.deliver();
      await hostBinding.push();
      await guestBinding.push();
    } while (net.waiting);
  };
  await settle();
  return {
    docs,
    host,
    guest,
    hostBinding,
    guestBinding,
    net,
    settle,
    async end() {
      await hostBinding.unobserve();
      await guestBinding.unobserve();
      for (const doc of docs) doc.destroy();
    },
  };
}

test("both type at the same time: neither loses a letter", async () => {
  const both = await pair("<p>One: </p><p>Two: </p>");
  expect(both.guest.html).toBe("<p>One: </p><p>Two: </p>");
  for (const letter of "hello there") {
    both.host.type("One: ", letter);
    both.guest.type("Two: ", letter);
    // Each sends before it has heard of the other's letter.
    await Promise.all([both.hostBinding.push(), both.guestBinding.push()]);
    both.net.deliver();
  }
  await both.settle();
  const typed = [..."hello there"].reverse().join("");
  expect(both.host.html).toBe(`<p>One: ${typed}</p><p>Two: ${typed}</p>`);
  expect(both.guest.html).toBe(both.host.html);
  await both.end();
});

test("a letter typed while a change is on its way in stays, and the change comes in again", async () => {
  const both = await pair("<p>One: </p><p>Two: </p>");
  both.guest.type("Two: ", "guest");
  both.host.meanwhile = () => {
    both.host.type("One: ", "host");
  };
  await both.settle();
  expect(both.host.html).toBe("<p>One: host</p><p>Two: guest</p>");
  expect(both.guest.html).toBe(both.host.html);
  await both.end();
});

test("one side's format does not undo what the other types inside it", async () => {
  const both = await pair("<p>some words here</p>");
  both.host.html = "<p><b>some words here</b></p>";
  both.guest.type("words", " of mine");
  await Promise.all([both.hostBinding.push(), both.guestBinding.push()]);
  await both.settle();
  expect(both.host.html).toBe("<p><b>some words of mine here</b></p>");
  expect(both.guest.html).toBe(both.host.html);
  await both.end();
});

test("a change that was shown is not sent back", async () => {
  const both = await pair("<p>One</p>");
  both.guest.tree = "another tree:";
  await both.settle();
  both.host.type("One", " two");
  await both.hostBinding.push();
  both.net.deliver();
  await both.guestBinding.push();
  await both.guestBinding.push();
  expect(both.guest.html).toBe("<p>One two</p>");
  expect(both.net.waiting).toBe(0);
  await both.end();
});

test("what is typed as the sharing ends is sent, and what was received is shown", async () => {
  const both = await pair("<p>One: </p><p>Two: </p>");
  both.guest.type("Two: ", "guest");
  await both.guestBinding.push();
  both.net.deliver();
  both.host.type("One: ", "host");
  await both.hostBinding.unobserve();
  expect(both.host.html).toBe("<p>One: host</p><p>Two: guest</p>");
  both.net.deliver();
  await both.guestBinding.push();
  expect(both.guest.html).toBe(both.host.html);
  const late = await both.hostBinding.push().catch((error: unknown) => error);
  expect((late as Error).message).toContain("retired");
  await both.end();
});

test("a checkpoint that failed is no end: the next one sends", async () => {
  const doc = new Y.Doc();
  const page = new Editor("<p>One</p>");
  const failure = { kind: "checkpoint failed" };
  let isFailing = true;
  const binding = createPageBinding(
    doc,
    {
      ...page,
      collabCheckpointDocument: () =>
        fixturePromise(() => {
          // oxlint-disable-next-line typescript/only-throw-error -- The original failure, not an Error, reaches the caller.
          if (isFailing) throw failure;
          return { source: "<p>One two</p>", html: "<p>One two</p>" };
        }),
    },
    applyWordDiff,
  );
  expect(await binding.seed().catch((error: unknown) => error)).toBe(failure);
  expect(doc.getText("html").toString()).toBe("");
  binding.observe();
  expect(await binding.push().catch((error: unknown) => error)).toBe(failure);
  isFailing = false;
  await binding.push();
  expect(doc.getText("html").toString()).toBe("<p>One two</p>");
  await binding.unobserve();
  doc.destroy();
});

test("a change that cannot be shown ends the binding with its own failure", async () => {
  const both = await pair("<p>One</p>");
  const failure = { kind: "the document cannot be shown" };
  both.host.fault = { error: failure };
  both.guest.type("One", " two");
  await both.guestBinding.push();
  both.net.deliver();
  expect(await both.hostBinding.push().catch((error: unknown) => error)).toBe(failure);
  expect(await both.hostBinding.unobserve().catch((error: unknown) => error)).toBe(failure);
  expect(both.host.html).toBe("<p>One</p>");
  await both.guestBinding.unobserve();
  for (const doc of both.docs) doc.destroy();
});

test("the page hears of each binding as it begins", async () => {
  const doc = new Y.Doc();
  let started = 0;
  const entry = { ...new Editor(""), collabStarted: () => void started++ };
  for (let share = 0; share < 2; share++)
    await createPageBinding(doc, entry, applyWordDiff).unobserve();
  expect(started).toBe(2);
  doc.destroy();
});

test("an older Yore, which knows only the HTML, writes with a newer one", async () => {
  const doc = new Y.Doc();
  const older = new Y.Doc();
  const page = new Editor("<p>Host</p>");
  const binding = createPageBinding(doc, page, applyWordDiff);
  await binding.seed();
  binding.observe();
  const tree = doc.getMap<{ html: string; treeBody: string }>("page-tree-v1");
  expect(tree.get("snapshot")).toEqual({ html: "<p>Host</p>", treeBody: "<p>Host</p>" });

  Y.applyUpdate(older, Y.encodeStateAsUpdate(doc));
  const text = older.getText("html");
  expect(text.toString()).toBe("<p>Host</p>");
  text.insert(text.length, "<p>Older</p>");
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(older, Y.encodeStateVector(doc)), "remote");
  await binding.push();
  expect(page.html).toBe("<p>Host</p><p>Older</p>");
  // Its edit left the tree of the document before it.
  expect(page.given).toEqual(["html:<p>Host</p><p>Older</p>"]);

  page.type("Host", " types");
  await binding.push();
  expect(tree.get("snapshot")?.html).toBe("<p>Host types</p><p>Older</p>");
  Y.applyUpdate(older, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(older)));
  expect(text.toString()).toBe("<p>Host types</p><p>Older</p>");
  await binding.unobserve();
  doc.destroy();
  older.destroy();
});

test("the text and its tree arrive together, and a tree alone is shown too", async () => {
  const both = await pair("<p>One</p>");
  const seen: boolean[] = [];
  const [, doc] = both.docs;
  const tree = doc.getMap<{ html: string }>("page-tree-v1");
  doc
    .getText("html")
    .observe((event) => seen.push(tree.get("snapshot")?.html === event.target.toString()));
  both.guest.given.length = 0;
  both.host.type("One", " two");
  await both.settle();
  expect(seen).toEqual([true]);
  expect(both.guest.given).toEqual(["tree:<p>One two</p>"]);

  // The same words in another tree.
  both.host.tree = "split:";
  await both.settle();
  expect(both.guest.given).toEqual(["tree:<p>One two</p>", "tree:<p>One two</p>"]);
  await both.end();
});
