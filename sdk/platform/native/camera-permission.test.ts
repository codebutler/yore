import { expect, test } from "bun:test";
import { waitForCameraPermission } from "./camera-permission.ts";

test("an unanswered native permission request ends instead of holding the camera forever", async () => {
  let elapsed = 0;
  let polls = 0;
  const clock = {
    now: () => elapsed,
    wait: async (milliseconds: number) => {
      elapsed += milliseconds;
    },
  };
  await expect(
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
  expect(elapsed).toBe(200);
  expect(polls).toBe(5);
});

test("the camera wait accepts approval and distinguishes refusal from native errors", async () => {
  const states = [0, 0, 1];
  await expect(
    waitForCameraPermission(
      () => states.shift()!,
      () => "",
      200,
      { now: () => 0, wait: async () => {} },
    ),
  ).resolves.toBeUndefined();
  await expect(
    waitForCameraPermission(
      () => -3,
      () => "",
    ),
  ).rejects.toMatchObject({
    name: "NotAllowedError",
    message: expect.stringContaining("will not ask"),
  });
  await expect(
    waitForCameraPermission(
      () => -2,
      () => "NotFoundError: camera disappeared",
    ),
  ).rejects.toMatchObject({ name: "NotFoundError", message: "camera disappeared" });
});
