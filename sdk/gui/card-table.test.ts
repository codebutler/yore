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

// ── Drag: the game answers which cards lift, and commits or refuses a drop ──

type Phase = "down" | "move" | "up";
function pointer(phase: Phase, x: number, y = 20) {
  return {
    type: "pointer",
    id: "t",
    phase,
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: phase === "up" ? 0 : 1,
    clientX: x,
    clientY: y,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  } as never;
}
/** The table's own handlers, driven directly (a card's press, then the
 *  table's moves and release). */
function drive(host: ReturnType<typeof fixture>) {
  const { table } = host;
  const t = table as unknown as Record<string, (...args: unknown[]) => unknown>;
  const board = { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 };
  return {
    down: (x: number) => t["pointerDown"]!.call(table, card.id, pointer("down", x)),
    move: (x: number) => t["pointerMove"]!.call(table, pointer("move", x)),
    up: (x: number) => {
      // The release measures the board to find the pile under the pointer.
      host.renderer.commandResults.push({ type: "rect", rect: board });
      return t["pointerUp"]!.call(table, pointer("up", x));
    },
  };
}

test("a drop is a proposal: moveCards commits it with the place cue", async () => {
  const host = fixture(true);
  try {
    await host.table.place("from", [card]);
    const cues: string[] = [];
    const moves: unknown[] = [];
    host.table
      .onDragRequest((tap) => host.table.dragCards([tap.card]))
      .onMove((move) => {
        moves.push(move);
        void host.table.moveCards(move.cards, move.to);
      })
      .onSound((cue) => cues.push(cue));
    const d = drive(host);
    d.down(10);
    d.move(40);
    d.up(150);
    expect(moves).toEqual([{ cards: [card.id], from: "from", to: "to" }]);
    expect(host.table.cardsIn("to").map((c) => c.id)).toEqual([card.id]);
    expect(cues).toEqual(["place"]);
  } finally {
    host.environment.dispose();
  }
});

test("rejectMove snaps the cards back with the invalid cue; the model is untouched", async () => {
  const host = fixture(true);
  try {
    await host.table.place("from", [card]);
    const cues: string[] = [];
    host.table
      .onDragRequest((tap) => host.table.dragCards([tap.card]))
      .onMove(() => host.table.rejectMove())
      .onSound((cue) => cues.push(cue));
    const d = drive(host);
    d.down(10);
    d.move(40);
    d.up(150);
    expect(host.table.cardsIn("from").map((c) => c.id)).toEqual([card.id]);
    expect(cues).toEqual(["invalid"]);
  } finally {
    host.environment.dispose();
  }
});

test("a late answer lifts the cards where the pointer is; no answer is a tap", async () => {
  const host = fixture(true);
  try {
    await host.table.place("from", [card]);
    const taps: string[] = [];
    const moves: unknown[] = [];
    host.table
      .onDragRequest(() => {})
      .onTap((tap) => taps.push(tap.card))
      .onMove((move) => moves.push(move));
    const d = drive(host);
    // No answer, no movement: a tap.
    d.down(10);
    d.up(10);
    expect(taps).toEqual([card.id]);
    // The answer arrives after the pointer moved: the drag goes on from there.
    d.down(10);
    d.move(60);
    host.table.dragCards([card.id]);
    d.up(150);
    expect(moves).toEqual([{ cards: [card.id], from: "from", to: "to" }]);
  } finally {
    host.environment.dispose();
  }
});
