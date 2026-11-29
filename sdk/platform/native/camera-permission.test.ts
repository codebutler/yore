import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { waitForCameraPermission } from "./camera-permission.ts";

async function expectPermissionError(
  pending: Promise<unknown>,
  expectedName: string,
  expectedMessage: string,
): Promise<void> {
  const error: unknown = await pending.catch((reason: unknown) => reason);
  if (!(error instanceof Error)) throw error;
  expect(error.name).toBe(expectedName);
  expect(error.message).toContain(expectedMessage);
}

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
    await expectPermissionError(
      waitForCameraPermission(
        () => {
          polls++;
          return 0;
        },
        () => "",
        200,
        clock,
      ),
      "NotAllowedError",
      "did not deliver a camera permission answer",
    );
  }
  expect(elapsed).toBe(200);
  expect(polls).toBe(5);
});

test("the camera wait accepts approval and distinguishes refusal from native errors", async () => {
  const states = [0, 0, 1];
  {
    await waitForCameraPermission(
      () => requireFixture(states.shift(), "camera-permission.test.ts:35: expected states.shift()"),
      () => "",
      200,
      { now: () => 0, wait: async () => {} },
    ).then((approval) => {
      expect(approval).toBeUndefined();
    });
    await Promise.resolve();
  }
  {
    await expectPermissionError(
      waitForCameraPermission(
        () => -3,
        () => "",
      ),
      "NotAllowedError",
      "will not ask",
    );
  }
  {
    await expectPermissionError(
      waitForCameraPermission(
        () => -2,
        () => "NotFoundError: camera disappeared",
      ),
      "NotFoundError",
      "camera disappeared",
    );
  }
});
