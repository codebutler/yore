import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { waitForCameraPermission } from "./camera-permission.ts";

test("an unanswered native permission request ends instead of holding the camera forever", async () => {
  let elapsed = 0;
  let polls = 0;
  const clock = {
    now: () => elapsed,
    wait: (milliseconds: number) => {
      return fixturePromise(() => {
        elapsed += milliseconds;
      });
    },
  };
  {
    expect(
      waitForCameraPermission(
        () => {
          polls++;
          return 0;
        },
        () => "",
        200,
        clock,
      ),
    ).rejects.toMatchObject({
      name: "NotAllowedError",
      message: expect.stringContaining("did not deliver a camera permission answer"),
    });
    await Promise.resolve();
  }
  expect(elapsed).toBe(200);
  expect(polls).toBe(5);
});

test("the camera wait accepts approval and distinguishes refusal from native errors", async () => {
  const states = [0, 0, 1];
  {
    expect(
      waitForCameraPermission(
        () =>
          requireFixture(states.shift(), "camera-permission.test.ts:35: expected states.shift()"),
        () => "",
        200,
        { now: () => 0, wait: async () => {} },
      ),
    ).resolves.toBeUndefined();
    await Promise.resolve();
  }
  {
    expect(
      waitForCameraPermission(
        () => -3,
        () => "",
      ),
    ).rejects.toMatchObject({
      name: "NotAllowedError",
      message: expect.stringContaining("will not ask"),
    });
    await Promise.resolve();
  }
  {
    expect(
      waitForCameraPermission(
        () => -2,
        () => "NotFoundError: camera disappeared",
      ),
    ).rejects.toMatchObject({ name: "NotFoundError", message: "camera disappeared" });
    await Promise.resolve();
  }
});
