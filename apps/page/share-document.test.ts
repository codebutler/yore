import { expect, test } from "bun:test";
import { checkedRichTextTree, richInnerHtml } from "../../sdk/gui/rich-text-codec.ts";
import { Y } from "../../vendor/yjs/yjs.mjs";
import { sharedPage } from "./share-document.ts";
import { sequenceOf, treeOf } from "./share-sequence.ts";
import {
  countedLetters,
  edited,
  HeadlessPage,
  network,
  pageOf,
  randomFrom,
} from "./testing/people.ts";

/** `count` people who share the page `html`. */
function share(html: string, count = 2) {
  const [first, ...others] = Array.from({ length: count }, () => new Y.Doc());
  if (!first) throw new Error("Nobody shares the page");
  sharedPage(first).seed(sequenceOf(pageOf(html)));
  for (const doc of others) Y.applyUpdate(doc, Y.encodeStateAsUpdate(first));
  const docs = [first, ...others];
  const net = network(docs);
  const people = docs.map((doc) => {
    const page = sharedPage(doc);
    const tree = () => treeOf(page.read());
    return {
      html: () => richInnerHtml(tree()),
      tree,
      change(next: ReturnType<typeof pageOf>) {
        const shown = page.shownAs(tree());
        doc.transact(() => {
          page.write(shown, sequenceOf(next, shown.sequence));
        }, "local");
      },
    };
  });
  return { docs, net, people };
}

/** What becomes of `html` when one makes `mine` of it and another `theirs`. */
function merged(html: string, mine: string, theirs: string): string {
  const { net, people } = share(html);
  const [one, other] = people;
  one?.change(pageOf(mine));
  other?.change(pageOf(theirs));
  net.deliverAll();
  expect(other?.html()).toBe(one?.html());
  return one?.html() ?? "";
}

test("bold by one and italic by another over some of the same words are both there, whole", () => {
  const page = merged(
    "<p>one two three</p>",
    "<p><b>one two</b> three</p>",
    "<p>one <i>two three</i></p>",
  );
  expect(page).toBe(richInnerHtml(pageOf(page)));
  expect([
    "<p><b>one <i>two</i></b><i> three</i></p>",
    "<p><b>one </b><i><b>two</b> three</i></p>",
  ]).toContain(page);
});

test("of two colours for one word one is taken, whole", () => {
  const colored = (color: string) => `<p><span style="color:${color}">word</span></p>`;
  expect([colored("blue"), colored("green")]).toContain(
    merged(colored("red"), colored("blue"), colored("green")),
  );
});

test("a colour and a size for one word are both there", () => {
  const page = merged(
    '<p><span style="color:red">word</span></p>',
    '<p><span style="color:blue">word</span></p>',
    '<p><span style="color:red;font-size:20px">word</span></p>',
  );
  expect(page).toContain("color:blue");
  expect(page).toContain("font-size:20px");
});

test("Enter by one in a paragraph another types in", () => {
  expect(merged("<p>one two</p>", "<p>one</p><p> two</p>", "<p>one two!</p>")).toBe(
    "<p>one</p><p> two!</p>",
  );
});

test("Enter by both in one paragraph makes three", () => {
  expect(
    merged("<p>one two three</p>", "<p>one</p><p> two three</p>", "<p>one two</p><p> three</p>"),
  ).toBe("<p>one</p><p> two</p><p> three</p>");
});

test("a heading by one and its alignment by another", () => {
  expect(merged("<p>Title</p>", "<h1>Title</h1>", '<p style="text-align:center">Title</p>')).toBe(
    '<h1 style="text-align:center">Title</h1>',
  );
});

test("a paragraph joined to the one before keeps what another types in it", () => {
  expect(merged("<p>one</p><p>two</p>", "<p>onetwo</p>", "<p>one</p><p>two!</p>")).toBe(
    "<p>onetwo!</p>",
  );
});

test("two cells of a table are changed at once, and a row put between", () => {
  const table = (...cells: string[]) =>
    `<table><tbody>${cells.map((cell) => `<tr><td>${cell}</td></tr>`).join("")}</tbody></table>`;
  expect(merged(table("a", "b"), table("a1", "new", "b"), table("a", "b2"))).toBe(
    table("a1", "new", "b2"),
  );
});

test("three people edit at random: one page for all, whole, with everything typed", () => {
  for (let seed = 1; seed <= 25; seed++) {
    const random = randomFrom(seed);
    const letters = countedLetters();
    const { net, people } = share(
      `<h1>Title</h1><p>one two three four</p><p>five <b>six</b> seven</p><ul><li>a item</li>
       <li>b item</li></ul><table><tbody><tr><td>cell</td><td>dell</td></tr></tbody></table>`,
      3,
    );
    for (let step = 0; step < 40; step++) {
      const one = people[Math.floor(random() * people.length)];
      if (random() < 0.4) net.deliverAny(random);
      else one?.change(edited(one.tree(), random, letters.next));
    }
    net.deliverAll();
    const [page = "", ...others] = people.map(({ html }) => html());
    expect(others).toEqual([page, page]);
    // Read as HTML it is the same: no element is crossed or left open.
    expect(richInnerHtml(pageOf(page))).toBe(page);
    expect(letters.all.filter((letter) => page.split(letter).length !== 2)).toEqual([]);
  }
});

test("a letter in a long page is a small change", () => {
  const long = "<p>Some <b>words</b> in a paragraph.</p>".repeat(1000);
  const { net, people } = share(long);
  people[0]?.change(pageOf(long.replace("words", "wor!ds")));
  expect(net.waiting.map(({ update }) => update.length < 100)).toEqual([true]);
});

test("what somebody else broke is left out, and reading it mends nothing", () => {
  const break_ = { line: 1 };
  const long = "x ".repeat(300).trim();
  const bad: Record<string, (text: Y.Text, nodes: Y.Map<unknown>) => void> = {
    "a block nobody knows": (text) => {
      text.insertEmbed(0, break_, { in: "nobody nothing" });
    },
    "a break without a block": (text) => {
      text.insertEmbed(0, break_, {});
    },
    "blocks that are no text": (text) => {
      text.insertEmbed(0, break_, { in: 7 });
    },
    "an object nobody knows": (text) => {
      text.insertEmbed(0, { node: "gone" }, {});
    },
    "an object of no kind": (text) => {
      text.insertEmbed(0, { other: { deep: [] } }, {});
    },
    "an element that is none": (text) => {
      text.insertEmbed(0, { tag: "<b onclick=x" }, {});
    },
    "an object that is no JSON": (text, nodes) => {
      nodes.set("odd", "{no");
      text.insertEmbed(0, { node: "odd" }, {});
    },
    "an object of another shape": (text, nodes) => {
      nodes.set("odd", '{"nodeType":1,"tagName":"SVG","namespace":null,"childNodes":7}');
      text.insertEmbed(0, { node: "odd" }, {});
    },
    "an object that is too deep": (text, nodes) => {
      const open = '{"nodeType":1,"tagName":"G","namespace":"x","attributes":{},"childNodes":[';
      nodes.set("odd", `${open.repeat(5000)}${"]}".repeat(5000)}`);
      text.insertEmbed(0, { node: "odd" }, {});
    },
    "a text that is an object with attributes": (text, nodes) => {
      nodes.set("odd", '{"nodeType":3,"namespace":null,"childNodes":[],"data":"x"}');
      nodes.set("odd title", "0|x");
      text.insertEmbed(0, { node: "odd" }, {});
    },
    "a page as an object": (text, nodes) => {
      nodes.set("odd", '{"nodeType":11,"namespace":null,"childNodes":[]}');
      text.insertEmbed(0, { node: "odd" }, {});
    },
    "an object with a name that no HTML has": (text, nodes) => {
      nodes.set("odd", '{"nodeType":1,"tagName":"a<b","namespace":"x","childNodes":[]}');
      text.insertEmbed(0, { node: "odd" }, {});
    },
    "looks that are none": (text) => {
      text.format(0, 1, { "<b": "0|", B: 7, "SPAN on click=x": "0|0|y", "b c": "0|" });
    },
    "a look without a place": (text) => {
      text.format(0, 1, { B: "", I: "Infinity|", "SPAN style.color": "NaN|x" });
    },
    "an attribute that is none": (_text, nodes) => {
      for (const key of [...nodes.keys()])
        if (!key.includes(" ") && key !== "form") nodes.set(`${key} onclick=x`, "0|x");
    },
    "a value that is no text": (_text, nodes) => {
      for (const key of [...nodes.keys()]) nodes.set(key, { deep: true });
    },
    "too many blocks around a letter": (text) => {
      text.insertEmbed(0, break_, { in: long });
    },
    "too many looks on a letter": (text) => {
      const looks = long.split(" ").map((_, index) => [`B#${String(index + 2)}`, "0|"]);
      text.format(0, 1, Object.fromEntries(looks));
    },
  };
  for (const [kind, breakIt] of Object.entries(bad)) {
    const { docs, people } = share("<p>one</p>");
    const [doc] = docs;
    if (!doc) throw new Error("Nobody shares the page");
    breakIt(doc.getText("page-text-1"), doc.getMap("page-nodes-1"));
    let updates = 0;
    doc.on("update", () => updates++);
    const page = new HeadlessPage("");
    const admitted = page.collabAdmit({ tree: checkedRichTextTree(people[0]?.tree()) });
    expect([kind, richInnerHtml(admitted).replaceAll(/<[^>]*>/gu, "")]).toEqual([kind, "one"]);
    expect(richInnerHtml(admitted)).not.toContain("onclick");
    expect(updates).toBe(0);
  }
});

test("elements and addresses that no page may have do not reach the editor", () => {
  const { docs, people } = share("<p>one</p>");
  const text = docs[0]?.getText("page-text-1");
  text?.format(0, 1, { "A href": "0|0|javascript:alert(1)", "B onclick": "0|0|x" });
  text?.insertEmbed(0, { tag: "SCRIPT" }, {});
  text?.insertEmbed(0, { tag: "IFRAME" }, {});
  const page = new HeadlessPage("");
  const html = richInnerHtml(page.collabAdmit({ tree: people[0]?.tree() ?? pageOf("") }));
  expect(html).toContain("ne</p>");
  expect(html).not.toMatch(/javascript|onclick|script|iframe/iu);
});

test("a drawing keeps to its page when somebody takes one of its attributes away", () => {
  const drawing =
    '<svg xmlns="http://www.w3.org/2000/svg" class="fancytext"><path d="M0 0"/></svg>';
  const { docs, people } = share(`<p>one${drawing}</p>`);
  const nodes = docs[0]?.getMap("page-nodes-1");
  for (const key of nodes?.keys() ?? []) if (key.endsWith(" xmlns")) nodes?.delete(key);
  const html = richInnerHtml(checkedRichTextTree(people[0]?.tree()));
  expect(html).toContain('<path d="M0 0">');
  expect(html).not.toContain("xmlns");
});
