import { expect, test } from "bun:test";
import { createSeen, createShown, drawsInTheDark, type SeenStatus } from "./seen.ts";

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

test("whoever looks from elsewhere sees on while the screens light up", () => {
  const { now, seen } = desktop({});
  const shown = createShown({ ownScreens: true });
  /** What programs are told, as the surface tells it. */
  const told = (status: { hidden: boolean; inFlight: number; presentedFrame: number }) => {
    shown.look(status);
    return shown.since() !== null || seen.isWatched();
  };
  const off = { hidden: true, inFlight: 0, presentedFrame: 7 };
  const lighting = { ...off, hidden: false };
  expect([told(off), told(lighting)]).toEqual([false, false]);
  const leave = seen.watch();
  expect([told(off), told(lighting), told({ ...lighting, presentedFrame: 8 })]).toEqual([
    true,
    true,
    true,
  ]);
  now.elsewhere = true;
  expect(told(off)).toBe(false);
  now.elsewhere = false;
  leave();
  expect(told(off)).toBe(false);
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

test("lit screens have a picture once a new one is on them", () => {
  let at = 10;
  const said: (number | null)[] = [];
  const shown = createShown({ ownScreens: true, now: () => at });
  const look = (hidden: boolean, presentedFrame: number, inFlight = 0) => {
    shown.look({ hidden, presentedFrame, inFlight });
    at += 10;
    return shown.since();
  };
  const stop = shown.onChange(() => void said.push(shown.since()));
  expect([look(false, 0), look(false, 1), look(false, 9)]).toEqual([null, 20, 20]);
  expect(look(true, 9)).toBeNull();
  // One that was on its way before they were lit is an old one.
  expect([look(false, 9, 1), look(false, 10)]).toEqual([null, null]);
  expect([look(false, 11), look(false, 12)]).toEqual([70, 70]);
  expect(said).toEqual([20, null, 70]);
  stop();
  look(true, 12);
  expect(said).toHaveLength(3);
});

test("in a window of another desktop's the picture is there with the window", () => {
  const shown = createShown({ ownScreens: false, now: () => 5 });
  shown.look({ hidden: true, presentedFrame: 3, inFlight: 0 });
  expect(shown.since()).toBeNull();
  shown.look({ hidden: false, presentedFrame: 3, inFlight: 0 });
  expect(shown.since()).toBe(5);
});
