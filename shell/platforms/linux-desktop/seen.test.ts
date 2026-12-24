import { expect, test } from "bun:test";
import { createSeen, drawsInTheDark, type SeenStatus } from "./seen.ts";

const LIT: SeenStatus = { hidden: false, unseen: false, inFlight: 0 };
const HIDDEN: SeenStatus = { ...LIT, hidden: true };

/** A desktop with screens of its own, or (null) in a window of another one's. */
function desktop(display: object | null) {
  const now = { elsewhere: false, changes: 0 };
  const seen = createSeen({
    inTheDark: () => drawsInTheDark(display, now.elsewhere),
    changed: () => {
      now.changes++;
    },
  });
  return { now, seen };
}

test("with the screens off it draws only while somebody looks from elsewhere", () => {
  const { now, seen } = desktop({});
  expect([seen.canDraw(LIT), seen.canDraw(HIDDEN), seen.isSeen(HIDDEN)]).toEqual([
    true,
    false,
    false,
  ]);
  const [first, second] = [seen.watch(), seen.watch()];
  expect([seen.canDraw(HIDDEN), seen.isSeen(HIDDEN)]).toEqual([true, true]);
  // A frame that no screen ever answered for is not waited for in the dark.
  expect(seen.canDraw({ ...HIDDEN, inFlight: 2 })).toBe(true);
  expect(seen.canDraw({ ...LIT, inFlight: 2 })).toBe(false);
  first();
  first();
  expect(seen.canDraw(HIDDEN)).toBe(true);
  second();
  expect(seen.canDraw(HIDDEN)).toBe(false);
  expect(now.changes).toBe(4);
});

test("in a window of another desktop's it draws nothing while that is hidden", () => {
  const { seen } = desktop(null);
  seen.watch();
  expect([seen.canDraw(HIDDEN), seen.isInTheDark(HIDDEN), seen.isSeen(HIDDEN)]).toEqual([
    false,
    false,
    false,
  ]);
  expect(seen.canDraw(LIT)).toBe(true);
});

test("with another session on the screens it draws for nobody", () => {
  const { now, seen } = desktop({});
  seen.watch();
  now.elsewhere = true;
  expect([seen.canDraw(HIDDEN), seen.isSeen(HIDDEN)]).toEqual([false, false]);
});
