import { expect, test } from "bun:test";
import { CardTable, type CardSpec } from "./card-table.ts";
import { RecordingRenderer } from "./widget-kernel.ts";

test("an in-flight card motion settles harmlessly after the cards are cleared", async () => {
  const previousMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = (() => ({ matches: false })) as typeof matchMedia;
  try {
    const renderer = new RecordingRenderer();
    const table = new CardTable();
    table.setPiles([
      { id: "from", type: "tableau", x: 0, y: 0 },
      { id: "to", type: "tableau", x: 120, y: 0 },
    ]);
    table.mount(renderer, "card-motion-test");
    const card: CardSpec = { id: "A♠", suit: "♠", rank: 1, faceUp: true };
    await table.place("from", [card]);

    const moving = table.place("to", [card], { animate: true });
    table.clearCards();
    await expect(moving).resolves.toBeUndefined();
    expect(table.allCards()).toEqual([]);
    table.dispose();
  } finally {
    globalThis.matchMedia = previousMatchMedia;
  }
});
