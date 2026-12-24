import { expect, spyOn, test } from "bun:test";
import { endUnseen } from "./unseen-start.ts";

/** A host that deletes the saved state once the machine runs from it. */
function host(save: () => Promise<unknown>) {
  const done: string[] = [];
  return {
    done,
    machine: {
      persist: async () => {
        await save();
        done.push("saved");
      },
      destroy: () => {
        done.push("off");
        return Promise.resolve();
      },
    },
  };
}

test("a machine closed while it started is saved, to the end, before it is turned off", async () => {
  const write = Promise.withResolvers<null>();
  const { machine, done } = host(() => write.promise);
  const ended = endUnseen(machine);
  await Promise.resolve();
  expect(done).toEqual([]);
  write.resolve(null);
  await ended;
  expect(done).toEqual(["saved", "off"]);
});

test("one that cannot be saved is turned off all the same", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { machine, done } = host(() => Promise.reject(new Error("disk full")));
    await endUnseen(machine);
    expect(done).toEqual(["off"]);
    expect(logged).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
  }
});

test("a machine whose state Yore stores is only turned off", async () => {
  let isOff = false;
  await endUnseen({
    destroy: () => {
      isOff = true;
      return Promise.resolve();
    },
  });
  expect(isOff).toBe(true);
});
