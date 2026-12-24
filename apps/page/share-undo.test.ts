import { expect, test } from "bun:test";
import type { RichTextHistoryStep, RichTextTreePoint } from "../../sdk/gui/rich-text-codec.ts";
import { pageEditorHistory } from "./editor-history.ts";
import type { PageContent } from "./share-binding.ts";
import { after, countedLetters, HeadlessPage, people, randomFrom } from "./testing/people.ts";

const PAGE = "<h1>Title</h1><p>one two</p><p>three four</p>";

/** Undo and Redo as the editor asks for them: with the step it is in. */
const ownerOf = ({ historyOwner, step }: HeadlessPage) => {
  if (!historyOwner) throw new Error("Nobody does Undo");
  return {
    history: () => historyOwner.history(),
    act: (action: "undo" | "redo", last = step) => historyOwner.act(action, last ?? undefined),
  };
};

async function two(html = PAGE) {
  const shared = await people(html, 2);
  const [ours, theirs] = shared.all;
  if (!ours || !theirs) throw new Error("There are not two");
  let id = 0;
  return {
    ...shared,
    ours: ours.page,
    theirs: theirs.page,
    /** One of them changes the page in a step of its own, and both see it. */
    async change(page: HeadlessPage, part: string, by: string, label = "Typing") {
      page.step = { id: ++id, label };
      page.replace(part, by);
      await shared.settle();
    },
  };
}

test("Undo takes back what was done here, where it is by then, and Redo does it again", async () => {
  const { ours, theirs, change, settle, end } = await two();
  await change(ours, "two", "two more");
  await change(theirs, "<p>one", "<p>new</p><p>zero one");
  await change(theirs, "more", "more yet");
  await ownerOf(ours).act("undo");
  expect(ours.html).toBe("<h1>Title</h1><p>new</p><p>zero one two yet</p><p>three four</p>");
  await settle();
  expect(theirs.html).toBe(ours.html);
  await ownerOf(ours).act("redo");
  expect(ours.html).toBe("<h1>Title</h1><p>new</p><p>zero one two more yet</p><p>three four</p>");
  // The other's own is there for the other.
  await settle();
  await ownerOf(theirs).act("undo");
  await settle();
  expect(ours.html).toBe("<h1>Title</h1><p>new</p><p>zero one two more</p><p>three four</p>");
  await end();
});

test("a step whose words somebody else has deleted since is passed over", async () => {
  const { ours, theirs, change, end } = await two();
  await change(ours, "one", "first one");
  await change(ours, "four", "four five", "Paste");
  await change(theirs, "<p>three four five</p>", "");
  await ownerOf(ours).act("undo");
  expect(ours.html).toBe("<h1>Title</h1><p>one two</p>");
  const { undo, redo } = ownerOf(ours).history();
  expect([undo, redo.map(({ label }) => label)]).toEqual([[], ["Typing"]]);
  // With nothing left it is done at once.
  await ownerOf(ours).act("undo");
  expect(ours.html).toBe("<h1>Title</h1><p>one two</p>");
  await end();
});

test("History has the steps made here, one for what the editor holds to be one", async () => {
  const { ours, theirs, change, settle, end } = await two();
  let told = 0;
  ours.historyOwner?.onChange(() => told++);
  await change(ours, "one", "one a");
  ours.replace("one a", "one ab");
  await settle();
  await change(theirs, "Title", "A Title");
  await change(ours, "two", "<b>two</b>", "Bold");
  expect(told).toBeGreaterThan(0);
  const { undo, redo } = ownerOf(ours).history();
  expect([undo.map(({ label }) => label), redo]).toEqual([["Typing", "Bold"], []]);
  await ownerOf(ours).act("undo");
  await ownerOf(ours).act("undo");
  expect(ours.html).toBe("<h1>A Title</h1><p>one two</p><p>three four</p>");
  expect(ownerOf(ours).history()).toEqual({ undo: [], redo: undo });
  await end();
});

test("what is typed after the key was pressed stays, and the step before it is undone", async () => {
  const { ours, change, end } = await two();
  await change(ours, "one", "one a");
  const undone = ownerOf(ours).act("undo");
  ours.step = { id: 100, label: "Typing" };
  ours.replace("four", "four b");
  await undone;
  expect(ours.html).toBe("<h1>Title</h1><p>one two</p><p>three four b</p>");
  const { undo, redo } = ownerOf(ours).history();
  expect([undo.length, redo]).toEqual([1, []]);
  await ownerOf(ours).act("undo");
  expect(ours.html).toBe(PAGE);

  const redone = ownerOf(ours).act("redo");
  ours.step = { id: 101, label: "Typing" };
  ours.replace("one", "one c");
  await redone;
  expect(ours.html).toBe("<h1>Title</h1><p>one c two</p><p>three four b</p>");
  await end();
});

test("an editor that is opened anew, and counts from the start, still undoes what is older", async () => {
  const { ours, change, settle, end } = await two();
  ours.step = { id: 100, label: "Typing" };
  ours.replace("one", "one a");
  await settle();
  ours.step = { id: 200, label: "Typing" };
  ours.replace("two", "two b");
  await settle();
  // Nothing is done in it yet.
  ours.step = null;
  await ownerOf(ours).act("undo");
  expect(ours.html).toBe("<h1>Title</h1><p>one a two</p><p>three four</p>");
  await change(ours, "four", "four c");
  await ownerOf(ours).act("undo");
  await ownerOf(ours).act("undo");
  expect(ours.html).toBe(PAGE);
  await end();
});

test("the caret goes to what was undone", async () => {
  const { ours, change, end } = await two();
  const given: PageContent[] = [];
  let caret: RichTextTreePoint = { path: [0, 0], offset: 0 };
  const { collabCheckpointDocument, collabReceive } = ours;
  ours.collabCheckpointDocument = async () => ({
    ...(await collabCheckpointDocument()),
    selection: { anchor: caret, focus: caret },
  });
  ours.collabReceive = (content, over) => {
    given.push(content);
    return collabReceive(content, over);
  };
  const cases: readonly (readonly [part: string, by: string, mark: string])[] = [
    ["two", "two more", "two"],
    ["three four", "three", "three four"],
    ["two</p><p>three", "twothree", "one two"],
    ["<p>three four</p>", "", "three four"],
    ["one", "<b>one</b>", "one"],
  ];
  for (const [part, by, mark] of cases) {
    given.length = 0;
    await change(ours, part, by);
    caret = after(ours.tree, "Ti");
    await ownerOf(ours).act("undo");
    const place = after(ours.tree, mark);
    expect([by, given]).toMatchObject([
      by,
      [{ selection: { from: { focus: caret }, to: { anchor: place, focus: place } } }],
    ]);
  }
  await end();
});

test("three people undo and redo at random: one page for all, and nobody takes from another", async () => {
  for (let seed = 1; seed <= 12; seed++) {
    const random = randomFrom(seed);
    const { all, net, pages, settle, end } = await people(
      "<h1>Title</h1><p>one two three four</p><p>five <b>six</b> seven</p><ul><li>a item</li></ul>",
      3,
    );
    const letters = countedLetters();
    const writers = new Map<string, HeadlessPage>();
    let id = 0;
    for (let turn = 0; turn < 40; turn++) {
      const one = all[Math.floor(random() * all.length)];
      if (!one || random() < 0.4) {
        net.deliverNext(random);
        continue;
      }
      const { page, push } = one;
      if (random() < 0.7) {
        page.step = { id: ++id, label: "Typing" };
        page.edit(random, () => {
          const letter = letters.next();
          writers.set(letter, page);
          return letter;
        });
        await push();
        continue;
      }
      await push();
      const others = () =>
        letters.all.filter((by) => writers.get(by) !== page && page.html.includes(by));
      const before = others();
      await ownerOf(page).act(random() < 0.6 ? "undo" : "redo");
      expect([seed, turn, others()]).toEqual([seed, turn, before]);
    }
    await settle();
    // In the end everybody takes back all that is theirs.
    for (const { page } of all) {
      while (ownerOf(page).history().undo.length) await ownerOf(page).act("undo");
      await settle();
    }
    const [host = "", ...guests] = pages.map(({ html }) => html);
    expect(guests).toEqual([host, host]);
    expect(letters.all.filter((letter) => host.includes(letter))).toEqual([]);
    await end();
  }
}, 30_000);

test("the editor has its history back when the sharing ends, and an Undo that was too late does nothing", async () => {
  const { ours, theirs, change, end } = await two();
  await change(ours, "one", "one a");
  const { historyOwner, html: shared } = ours;
  const undone = ownerOf(ours).act("undo");
  await end();
  await undone;
  expect([ours.html, theirs.html]).toEqual([shared, shared]);
  expect(ours.historyOwner).toBeNull();
  await expect(historyOwner?.act("undo")).rejects.toThrow("retired");
});

test("History goes to a step also when an Undo passes over others", async () => {
  const steps = (count: number): RichTextHistoryStep[] =>
    Array.from({ length: count }, (_, id) => ({ id, label: "Typing" }));
  let undo = 5;
  let redo = 0;
  const done: string[] = [];
  const jumped = Promise.withResolvers<undefined>();
  const history = pageEditorHistory(
    {
      history: () => ({ undo: steps(undo), redo: steps(redo) }),
      historyAction: async (action) => {
        await Promise.resolve();
        done.push(action);
        // The fifth and the fourth no longer show.
        undo = undo === 5 ? 2 : undo - 1;
        redo++;
        return "";
      },
    },
    () => true,
    jumped.reject,
  );
  history.subscribe(() => {
    jumped.resolve(undefined);
  });
  history.jumpTo(1);
  await jumped.promise;
  expect([done, undo]).toEqual([["undo", "undo"], 1]);
});
