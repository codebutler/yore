import { expect, spyOn, test } from "bun:test";
import { startAgain } from "./starting-again.ts";

const forever = () => new Promise<void>(() => {});

/** What happens, in order, when the user is `now` and the screen ends so. */
function leaving(
  now: "here" | "gone" | "unknown",
  steps: { networkShares?: () => void; screen?: () => Promise<void> } = {},
) {
  const order: string[] = [];
  const exited = new Promise<void>((done) => {
    startAgain(now, {
      given: {
        networkShares() {
          order.push("network");
          steps.networkShares?.();
        },
        neighborShares: () => order.push("neighbors"),
        screen() {
          order.push("screen");
          return steps.screen?.() ?? Promise.resolve();
        },
        shells: () => order.push("shells"),
      },
      end: () => order.push("the rest"),
      exit() {
        order.push("exit");
        done();
      },
      longest: 5,
    });
  });
  return { order, exited };
}

test("what others have goes before anything else ends", () => {
  for (const now of ["gone", "unknown"] as const) {
    const { order } = leaving(now);
    expect(order.at(-1)).toBe("the rest");
    expect(order.slice(0, -1).sort()).toEqual(["neighbors", "network", "screen", "shells"]);
  }
});

test("one step that hangs or fails keeps none of the others, and the end comes", async () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (const steps of [
      { screen: forever },
      { screen: () => Promise.reject(new Error("The desktop is gone")) },
      {
        networkShares() {
          throw new Error("The disk is full");
        },
      },
    ]) {
      const { order, exited } = leaving("gone", steps);
      expect([...order].sort()).toEqual(["neighbors", "network", "screen", "shells", "the rest"]);
      await exited;
      expect(order.at(-1)).toBe("exit");
    }
    expect(warned).toHaveBeenCalledTimes(2);
  } finally {
    warned.mockRestore();
  }
});

test("one who logs in has nothing taken away", () => {
  expect(leaving("here").order).toEqual(["the rest"]);
});
