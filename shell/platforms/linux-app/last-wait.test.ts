import { expect, spyOn, test } from "bun:test";
import { lastWait } from "./last-wait.ts";

test("quitting waits for the last things, but not for ever", async () => {
  const log = spyOn(console, "warn").mockImplementation(() => {});
  try {
    let isDone = false;
    const work = Bun.sleep(5).then(() => {
      isDone = true;
    });
    await lastWait(work, "a notice", 5000);
    expect(isDone).toBe(true);
    expect(log).not.toHaveBeenCalled();
    await lastWait(new Promise(() => {}), "a notice", 5);
    await lastWait(Promise.reject(new Error("no bus")), "another", 5000);
    expect(log.mock.calls.map(([said]) => String(said))).toEqual([
      "[quit] did not wait longer for a notice",
      "[quit] another failed: Error: no bus",
    ]);
  } finally {
    log.mockRestore();
  }
});
