import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { renderFancyTextMarkup } from "../../sdk/lib/fancytext.ts";
import { Y } from "../../vendor/yjs/yjs.mjs";
import {
  createPageBinding,
  type PageCheckpoint,
  type PageContent,
  type PageShareEntry,
} from "./share-binding.ts";
import { choosePageForm } from "./share-form.ts";
import { htmlForm } from "./share-html.ts";
import { isTooLarge } from "./share-size.ts";
import { countedLetters, HeadlessPage, network, pageOf, randomFrom } from "./testing/people.ts";
import {
  richInnerHtml,
  type RichTextTreeNode,
  type RichTextTreePoint,
} from "../../sdk/gui/rich-text-codec.ts";

const NO_TREE = { nodeType: 11, namespace: null, attributes: {}, childNodes: [] };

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
    fixturePromise(() => ({ source: this.html, tree: NO_TREE }));
  collabWritten = ({ source }: PageCheckpoint) => ({
    html: source,
    treeBody: `${this.tree}${source}`,
  });
  collabAdmit = () => NO_TREE;

  collabReceive = async (content: PageContent, over: PageCheckpoint): Promise<string | null> => {
    const { meanwhile } = this;
    this.meanwhile = null;
    meanwhile?.();
    await Promise.resolve();
    if (this.fault) throw this.fault.error;
    if (this.html !== over.source) return null;
    if (!("html" in content)) throw new Error("The page is shared as HTML");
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
      if (origin !== "remote")
        queue.push(() => {
          Y.applyUpdate(to, update, "remote");
        });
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

/** A host and a guest that share `html` as such. */
async function pair(html: string, onFault = () => {}) {
  const docs = [new Y.Doc(), new Y.Doc()] as const;
  const host = new Editor(html);
  const guest = new Editor("<p></p>");
  const net = wire(...docs);
  const hostBinding = createPageBinding({
    ydoc: docs[0],
    entry: host,
    forms: htmlForm,
    onFault,
  });
  const guestBinding = createPageBinding({ ydoc: docs[1], entry: guest, forms: htmlForm });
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
  const typed = "hello there".split("").reverse().join("");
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
  const entry: PageShareEntry = {
    collabRead: page.collabRead,
    collabReceive: page.collabReceive,
    collabAdmit: page.collabAdmit,
    collabWritten: ({ source }) => ({ html: source }),
    collabCheckpointDocument: () =>
      fixturePromise(() => {
        // oxlint-disable-next-line typescript/only-throw-error -- The original failure, not an Error, reaches the caller.
        if (isFailing) throw failure;
        return { source: "<p>One two</p>", tree: NO_TREE };
      }),
  };
  const binding = createPageBinding({ ydoc: doc, entry, forms: htmlForm });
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
  let faults = 0;
  const both = await pair("<p>One</p>", () => faults++);
  const failure = { kind: "the document cannot be shown" };
  both.host.fault = { error: failure };
  both.guest.type("One", " two");
  await both.guestBinding.push();
  both.net.deliver();
  expect(await both.hostBinding.push().catch((error: unknown) => error)).toBe(failure);
  expect(await both.hostBinding.unobserve().catch((error: unknown) => error)).toBe(failure);
  expect(both.host.html).toBe("<p>One</p>");
  expect(faults).toBe(1);
  await both.guestBinding.unobserve();
  for (const doc of both.docs) doc.destroy();
});

test("an older Yore, which knows only the HTML, writes with a newer one", async () => {
  const doc = new Y.Doc();
  const older = new Y.Doc();
  const page = new Editor("<p>Host</p>");
  const binding = createPageBinding({ ydoc: doc, entry: page, forms: htmlForm });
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

/** People who share `html` as a page, the first of them the host. */
async function people(html: string, count: number, trace?: (...values: unknown[]) => void) {
  const docs = Array.from({ length: count }, () => new Y.Doc());
  const net = network(docs);
  const pages = docs.map((_, index) => new HeadlessPage(index ? "" : html));
  const all = docs.map((ydoc, index) => {
    const entry = pages[index] ?? new HeadlessPage("");
    const binding = createPageBinding({ ydoc, entry, forms: choosePageForm, trace });
    return { page: entry, push: () => binding.push(), binding };
  });
  await all[0]?.binding.seed();
  for (const { binding } of all) binding.observe();
  const settle = async () => {
    do {
      net.deliverAll();
      for (const { push } of all) await push();
    } while (net.waiting.length);
  };
  await settle();
  return {
    all,
    docs,
    net,
    pages,
    settle,
    end: async () => {
      for (const { binding } of all) await binding.unobserve();
      for (const doc of docs) doc.destroy();
    },
  };
}

test("two who give the same words other looks at once both keep theirs, and typing goes on", async () => {
  const { pages, settle, end } = await people("<p>one two three</p>", 2);
  const [host, guest] = pages;
  host?.replace("one two", "<b>one two</b>");
  guest?.replace("two three", "<i>two three</i>");
  await settle();
  expect(guest?.html).toBe(host?.html);
  expect(host?.html).toContain("<b>one ");
  guest?.replace("three", "three, four");
  await settle();
  expect(host?.html).toContain("three, four");
  await end();
});

test("a page that says the same is not shown again, and nothing shown is sent back", async () => {
  const { pages, net, settle, end } = await people("<p>One</p>", 2);
  const [host, guest] = pages;
  expect([host?.given, guest?.given]).toEqual([0, 1]);
  await settle();
  host?.replace("One", "One two");
  await settle();
  expect([host?.given, guest?.given]).toEqual([0, 2]);
  expect(net.waiting.length).toBe(0);
  await end();
});

test("an editor that refuses the edits is given the whole page, and the sharing goes on", async () => {
  const log: unknown[] = [];
  const { pages, settle, end } = await people("<p>One</p><p>Two</p>", 2, (what) => log.push(what));
  const [host, guest] = pages;
  if (!host || !guest) throw new Error("Two people were asked for");
  guest.isRefusing = true;
  host.replace("One", "One, more");
  await settle();
  expect(guest.html).toBe("<p>One, more</p><p>Two</p>");
  expect(guest.refused).toBe(1);
  expect(log.filter((what) => what === "edits refused")).toHaveLength(1);
  // Typed on while the page is on its way in: they meet again.
  host.replace("more", "and more");
  guest.meanwhile = () => {
    guest.replace("Two", "Two, too");
  };
  await settle();
  expect(guest.html).toBe("<p>One, and more</p><p>Two, too</p>");
  expect(host.html).toBe(guest.html);
  // Edits are made again as soon as it takes them.
  guest.isRefusing = false;
  const { refused } = guest;
  host.replace("too", "as well");
  await settle();
  expect(guest.html).toBe("<p>One, and more</p><p>Two, as well</p>");
  expect(guest.refused).toBe(refused);
  await end();
});

test("a page with nothing in it is shared as one", async () => {
  const { pages, docs, settle, end } = await people("", 2);
  const [host, guest] = pages;
  if (guest) guest.html = "<p>first</p>";
  await settle();
  expect(host?.html).toBe("<p>first</p>");
  expect(docs[0]?.getText("html").length).toBe(0);
  await end();
});

test("what is typed between the sharing's start and its first look at the others is sent", async () => {
  const docs = [new Y.Doc(), new Y.Doc()] as const;
  const net = network(docs);
  const [host, guest] = [new HeadlessPage("<p>One</p>"), new HeadlessPage("")];
  const [ours, theirs] = [
    createPageBinding({ ydoc: docs[0], entry: host, forms: choosePageForm }),
    createPageBinding({ ydoc: docs[1], entry: guest, forms: choosePageForm }),
  ];
  await ours.seed();
  host.replace("One", "One two");
  ours.observe();
  theirs.observe();
  while (net.waiting.length < 2) await Bun.sleep(1);
  net.deliverAll();
  await theirs.push();
  expect(guest.html).toBe("<p>One two</p>");
  await ours.unobserve();
  await theirs.unobserve();
});

test("three people edit at random, while pages are on their way in: one page for all", async () => {
  for (let seed = 1; seed <= 12; seed++) {
    const random = randomFrom(seed);
    const letters = countedLetters();
    const { all, net, pages, settle, end } = await people(
      "<h1>Title</h1><p>one two three four</p><p>five <b>six</b> seven</p><ul><li>a item</li></ul>",
      3,
    );
    for (let step = 0; step < 40; step++) {
      const one = all[Math.floor(random() * all.length)];
      if (!one || random() < 0.5) {
        net.deliverAny(random);
        continue;
      }
      const edit = () => {
        one.page.edit(random, letters.next);
      };
      if (random() < 0.3) one.page.meanwhile = edit;
      edit();
      if (random() < 0.7) await one.push();
    }
    await settle();
    const [page = "", ...others] = pages.map(({ html }) => html);
    expect(others).toEqual([page, page]);
    expect(richInnerHtml(pageOf(page))).toBe(page);
    expect(letters.all.filter((letter) => page.split(letter).length !== 2)).toEqual([]);
    await end();
  }
}, 30_000);

test("a page that cannot be said letter by letter is shared as HTML, and the log says so", async () => {
  const doc = new Y.Doc();
  const page = new HeadlessPage("<p>One</p>");
  const [paragraph] = page.tree.childNodes;
  // No HTML has words in a rule.
  if (paragraph) page.tree = { ...page.tree, childNodes: [{ ...paragraph, tagName: "HR" }] };
  const said: unknown[] = [];
  const binding = createPageBinding({
    ydoc: doc,
    entry: page,
    forms: choosePageForm,
    trace: (...values) => said.push(values[0]),
  });
  await binding.seed();
  expect(said).toEqual(["shared the old way, as HTML"]);
  expect(doc.getText("html").toString()).toBe(page.html);
  await binding.unobserve();
  doc.destroy();
});

test("a page made too large by another ends the sharing and leaves the one here as it is", async () => {
  const docs = [new Y.Doc(), new Y.Doc()] as const;
  const net = network(docs);
  const host = new HeadlessPage("<p>One</p>");
  let faults = 0;
  const binding = createPageBinding({
    ydoc: docs[0],
    entry: host,
    forms: choosePageForm,
    onFault: () => faults++,
  });
  await binding.seed();
  binding.observe();
  net.deliverAll();
  const text = docs[1].getText("page-text-1");
  docs[1].transact(() => {
    text.applyDelta(Array.from({ length: 100_001 }, () => ({ insert: { tag: "BR" } })));
  });
  net.deliverAll();
  const error = await binding.push().catch((reason: unknown) => reason);
  expect(error).toMatchObject({ code: "EFBIG" });
  expect(faults).toBe(1);
  expect(host.html).toBe("<p>One</p>");
  await binding.unobserve().catch(() => {});
  for (const doc of docs) doc.destroy();
});

test("a page that is too large is not shared, and one that becomes so is not sent", async () => {
  const large = `<p>${"<br>".repeat(100_001)}</p>`;
  const start = createPageBinding({
    ydoc: new Y.Doc(),
    entry: new HeadlessPage(large),
    forms: choosePageForm,
  });
  expect(await start.seed().catch(isTooLarge)).toBe(true);

  for (const forms of [choosePageForm, htmlForm]) {
    const docs = [new Y.Doc(), new Y.Doc()] as const;
    const net = network(docs);
    const page = new HeadlessPage("<p>One</p>");
    const faults: boolean[] = [];
    const binding = createPageBinding({
      ydoc: docs[0],
      entry: page,
      forms,
      onFault: (error) => faults.push(isTooLarge(error)),
    });
    await binding.seed();
    binding.observe();
    await binding.push();
    net.deliverAll();
    page.html = large;
    expect(await binding.push().catch(isTooLarge)).toBe(true);
    expect(faults).toEqual([true]);
    expect(net.waiting).toEqual([]);
    expect(page.html).toBe(large);
    await binding.unobserve().catch(() => {});
    for (const doc of docs) doc.destroy();
  }
});

test("Fancy Text that is put in while the page is shared is there for everybody, and stays", async () => {
  const docs = [new Y.Doc(), new Y.Doc()] as const;
  const net = network(docs);
  const pages = [new HeadlessPage("<p>One</p><p>Two</p>"), new HeadlessPage("")] as const;
  const [host, guest] = pages;
  const bindings = pages.map((entry, index) =>
    createPageBinding({ ydoc: docs[index] ?? docs[0], entry, forms: choosePageForm }),
  );
  await bindings[0]?.seed();
  for (const binding of bindings) binding.observe();
  const meet = async () => {
    do {
      net.deliverAll();
      for (const binding of bindings) await binding.push();
    } while (net.waiting.length);
  };
  await meet();
  const markup = renderFancyTextMarkup("Hello", 1) ?? "";
  expect(markup).toContain("xmlns");
  host.replace("One", `One${markup}`);
  const { html } = host;
  await meet();
  expect(guest.html).toBe(html);
  guest.replace("Two", "Two, and more");
  await meet();
  expect(host.html).toBe(html.replace("Two", "Two, and more"));
  expect(guest.html).toBe(host.html);
  for (const binding of bindings) await binding.unobserve();
  for (const doc of docs) doc.destroy();
});

test("a guest who first sees only the HTML for an older one waits for the page", async () => {
  const doc = new Y.Doc();
  const guest = new HeadlessPage("");
  const binding = createPageBinding({ ydoc: doc, entry: guest, forms: choosePageForm });
  binding.observe();
  doc.transact(() => {
    doc.getMap("page-tree-v1").set("snapshot", { html: null });
    doc.getText("html").insert(0, "<p>One</p>");
  }, "remote");
  await binding.push();
  const host = new HeadlessPage("<p>One</p>");
  const theirs = new Y.Doc();
  const sharing = createPageBinding({ ydoc: theirs, entry: host, forms: choosePageForm });
  await sharing.seed();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs), "remote");
  await binding.push();
  expect(guest.html).toBe("<p>One</p>");
  guest.replace("One", "One two");
  await binding.push();
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc), "remote");
  sharing.observe();
  await sharing.push();
  expect(host.html).toBe("<p>One two</p>");
  await Promise.all([binding.unobserve(), sharing.unobserve()]);
  for (const one of [doc, theirs]) one.destroy();
});

/** The text node and offset after `mark` in a page. */
function after(root: RichTextTreeNode, mark: string): RichTextTreePoint {
  const find = (node: RichTextTreeNode, path: readonly number[]): RichTextTreePoint | null => {
    const at = node.data?.indexOf(mark) ?? -1;
    if (at >= 0) return { path, offset: at + mark.length };
    for (const [index, child] of node.childNodes.entries()) {
      const found = find(child, [...path, index]);
      if (found) return found;
    }
    return null;
  };
  const found = find(root, []);
  if (!found) throw new Error(`The page has no ${mark}`);
  return found;
}

test("the caret stays behind its letter, whatever others do around it", async () => {
  const cases: Record<string, readonly [before: string, after: string]> = {
    "typed before it": ["<p>one two</p>", "<p>more one two</p>"],
    "typed at it": ["<p>one two</p>", "<p>one t-wo</p>"],
    "its word made bold": ["<p>one two</p>", "<p>one <b>two</b></p>"],
    "its paragraph cut in two": ["<p>one two</p>", "<p>one</p><p> two</p>"],
    "its paragraph joined with another": ["<p>a</p><p>one two</p>", "<p>aone two</p>"],
  };
  for (const [what, [html, next]] of Object.entries(cases)) {
    const docs = [new Y.Doc(), new Y.Doc()] as const;
    const net = network(docs);
    const host = new HeadlessPage(html);
    const guest = new HeadlessPage("");
    const contents: PageContent[] = [];
    const caret = () => ({ anchor: after(host.tree, "t"), focus: after(host.tree, "t") });
    const entry: PageShareEntry = {
      collabRead: host.collabRead,
      collabAdmit: host.collabAdmit,
      collabWritten: host.collabWritten,
      collabCheckpointDocument: async () => ({
        ...(await host.collabCheckpointDocument()),
        selection: caret(),
      }),
      collabReceive: (content, over) => {
        contents.push(content);
        return host.collabReceive(content, over);
      },
    };
    const bindings = [
      createPageBinding({ ydoc: docs[0], entry, forms: choosePageForm }),
      createPageBinding({ ydoc: docs[1], entry: guest, forms: choosePageForm }),
    ] as const;
    await bindings[0].seed();
    for (const binding of bindings) binding.observe();
    net.deliverAll();
    await bindings[1].push();
    const from = caret();
    guest.html = next;
    await bindings[1].push();
    net.deliverAll();
    await bindings[0].push();
    expect([what, host.html]).toEqual([what, next]);
    expect([what, contents]).toMatchObject([what, [{ selection: { from, to: caret() } }]]);
    for (const binding of bindings) await binding.unobserve();
    for (const doc of docs) doc.destroy();
  }
});
