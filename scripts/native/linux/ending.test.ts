import { expect, test } from "bun:test";
import type { DesktopEnd } from "../../../shell/platforms/linux-desktop/session-end.ts";
import { watchEnding } from "./ending.ts";

test("a desktop that does not finish ending still ends as what it was asked for", async () => {
  const status = (end: DesktopEnd) =>
    new Promise<number>((done) => {
      watchEnding(end, () => "a release", done, 1);
      // Its timer keeps no process alive.
      setTimeout(() => {
        done(-1);
      }, 1000);
    });
  expect(await status("restart")).toBe(75);
  expect(await status("logoff")).toBe(0);
});
