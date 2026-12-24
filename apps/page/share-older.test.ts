import { expect, test } from "bun:test";
import { richInnerHtml } from "../../sdk/gui/rich-text-codec.ts";
import { awarenessProtocol, Y } from "../../vendor/yjs/yjs.mjs";
import { createPageBinding } from "./share-binding.ts";
import { choosePageForm } from "./share-form.ts";
import { htmlForm } from "./share-html.ts";
import { sayNewer, serveOlderGuests } from "./share-older.ts";
import { countedLetters, HeadlessPage, network, pageOf, randomFrom } from "./testing/people.ts";

/** A host, a guest with this Yore and one with an older, who knows only HTML. */
async function trio(html: string) {
  const docs = [new Y.Doc(), new Y.Doc(), new Y.Doc()] as const;
  const net = network(docs);
  const pages = [new HeadlessPage(html), new HeadlessPage(""), new HeadlessPage("")] as const;
  const [host, newer, older] = pages;
  const bindings = [
    createPageBinding({ ydoc: docs[0], entry: host, forms: choosePageForm }),
    createPageBinding({ ydoc: docs[1], entry: newer, forms: choosePageForm }),
    createPageBinding({ ydoc: docs[2], entry: older, forms: htmlForm }),
  ] as const;
  const awareness = new awarenessProtocol.Awareness(docs[0]);
  sayNewer(awareness);
  await bindings[0].seed();
  const refused: unknown[] = [];
  const service = serveOlderGuests({
    ydoc: docs[0],
    awareness,
    entry: host,
    trace: (what) => {
      if (String(what).includes("not taken")) refused.push(what);
    },
  });
  for (const binding of bindings) binding.observe();
  return {
    html: docs[0].getText("html"),
    host,
    newer,
    older,
    pages,
    bindings,
    net,
    refused,
    /** Says who is there: the newer guest, and perhaps the older. */
    presence(isOlderThere: boolean) {
      awareness.states.set(5, { page: 1 });
      if (isOlderThere) awareness.states.set(77, { user: { name: "Older" } });
      else awareness.states.delete(77);
      awareness.emit("change", [{ added: [], updated: [], removed: [] }, "remote"]);
    },
    /** The HTML is written a little later than the page. */
    async settle() {
      for (let round = 0; round < 3 || net.waiting.length; round++) {
        net.deliverAll();
        for (const binding of bindings) await binding.push();
        await Bun.sleep(210);
      }
    },
    async end() {
      service.stop();
      for (const binding of bindings) await binding.unobserve();
      awareness.destroy();
      for (const doc of docs) doc.destroy();
    },
  };
}

test("HTML is written only while a guest with an older Yore is there", async () => {
  const all = await trio("<p>One</p>");
  all.presence(false);
  await all.settle();
  expect(all.html.length).toBe(0);
  expect(all.newer.html).toBe("<p>One</p>");
  all.presence(true);
  await all.settle();
  expect(all.html.toString()).toBe("<p>One</p>");
  expect(all.older.html).toBe("<p>One</p>");
  all.presence(false);
  all.host.replace("One", "One two");
  await all.settle();
  expect(all.newer.html).toBe("<p>One two</p>");
  expect(all.html.toString()).toBe("<p>One</p>");
  await all.end();
});

test("an older guest writes with the others, and theirs stays", async () => {
  const all = await trio("<p>one two three</p><p>four</p>");
  all.presence(true);
  await all.settle();
  // All three at once, before they hear of one another.
  all.host.replace("one two", "<b>one two</b>");
  all.newer.replace("two three", "<i>two three</i> and");
  all.older.replace("four", "four, five");
  await all.settle();
  expect(all.newer.html).toBe(all.host.html);
  expect(all.older.html).toBe(all.host.html);
  for (const part of ["<b>one ", " three</i> and", "four, five"])
    expect(all.host.html).toContain(part);
  expect(all.refused).toEqual([]);
  await all.end();
});

test("an older guest goes on typing while the others' changes cross its own", async () => {
  const all = await trio("<p>Host: </p><p>Older: </p>");
  all.presence(true);
  await all.settle();
  for (const letter of "abcdef") {
    all.host.replace("Host: ", `Host: ${letter}`);
    all.older.replace("Older: ", `Older: ${letter}`);
    await Promise.all([all.bindings[0].push(), all.bindings[2].push()]);
    all.net.deliverAll();
    await Bun.sleep(120);
  }
  await all.settle();
  expect(all.host.html).toBe("<p>Host: fedcba</p><p>Older: fedcba</p>");
  expect(all.older.html).toBe(all.host.html);
  await all.end();
});

test("whatever an older guest does at random, no newer work is lost and the page is whole", async () => {
  for (const seed of [1, 2, 3]) {
    const random = randomFrom(seed);
    const all = await trio("<h1>Title</h1><p>one two three</p><p>four <b>five</b></p>");
    all.presence(true);
    await all.settle();
    const [ours, others] = [countedLetters(), countedLetters()];
    // Letters of its own kind, so that the two are not taken for each other.
    const theirs = () => String.fromCharCode(others.next().charCodeAt(0) + 0x1000);
    for (let step = 0; step < 30; step++) {
      const index = Math.floor(random() * 3);
      if (random() < 0.5) all.net.deliverNext(random);
      else {
        all.pages[index]?.edit(random, index === 2 ? theirs : ours.next);
        await all.bindings[index]?.push();
      }
      if (random() < 0.1) await Bun.sleep(210);
    }
    await all.settle();
    const { html } = all.host;
    expect([all.newer.html, all.older.html]).toEqual([html, html]);
    expect(richInnerHtml(pageOf(html))).toBe(html);
    expect(ours.all.filter((letter) => html.split(letter).length !== 2)).toEqual([]);
    await all.end();
  }
}, 60_000);
