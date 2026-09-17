import { expect, test } from "bun:test";
import { CardTable, type CardSpec } from "./card-table.ts";
import { recordingEnvironment } from "./test-environment.ts";

const card: CardSpec = { id: "A♠", suit: "♠", rank: 1, faceUp: true };
function fixture(reducedMotion = false) {
  const host = recordingEnvironment(320, reducedMotion);
  const table = new CardTable();
  table.setPiles([
    { id: "from", type: "tableau", x: 0, y: 0 },
    { id: "to", type: "tableau", x: 120, y: 0 },
  ]);
  host.environment.mount(table);
  return { ...host, table };
}

test("an in-flight card motion settles harmlessly after the cards are cleared", async () => {
  const host = fixture();
  try {
    await host.table.place("from", [card]);
    const moving = host.table.place("to", [card], { animate: true });
    host.table.clearCards();
    host.scheduler.advance(0);
    await expect(moving).resolves.toBeUndefined();
    expect(host.table.allCards()).toEqual([]);
  } finally {
    host.environment.dispose();
  }
});

test("card motion cancellation settles its promise and releases every owned timer", async () => {
  const host = fixture();
  await host.table.place("from", [card]);
  const moving = host.table.place("to", [card], { animate: true });
  host.scheduler.flush();
  expect(host.scheduler.pending).toBe(1);
  host.environment.dispose();
  await expect(moving).resolves.toBeUndefined();
  expect(host.scheduler.pending).toBe(0);
});

test("card animations respect each environment's reduced-motion preference", async () => {
  const a = fixture(true);
  const b = fixture(false);
  try {
    await a.table.place("from", [card]);
    await b.table.place("from", [card]);
    await a.table.place("to", [card], { animate: true });
    a.scheduler.flush();
    expect(a.scheduler.pending).toBe(0);
    const moving = b.table.place("to", [card], { animate: true });
    b.scheduler.flush();
    expect(b.scheduler.pending).toBe(1);
    b.environment.dispose();
    await moving;
  } finally {
    a.environment.dispose();
    b.environment.dispose();
  }
});
