import { expect, test } from "bun:test";
import { rejectPendingCommands } from "./pending-commands.ts";

test("engine death rejects every outstanding command before its timeout", async () => {
  const error = new Error("Gecko engine stopped (pthread failed)");
  const commands = new Map<
    number,
    { reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
  >();
  let timeouts = 0;
  const pending = [1, 2].map((id) =>
    new Promise<void>((_resolve, reject) => {
      const timer = setTimeout(() => {
        timeouts++;
        reject(new Error("timed out"));
      }, 20);
      commands.set(id, { reject, timer });
    }).catch((reason: unknown) => reason),
  );

  rejectPendingCommands(commands, error);
  expect(commands.size).toBe(0);
  expect(await Promise.all(pending)).toEqual([error, error]);
  await Bun.sleep(30);
  expect(timeouts).toBe(0);
});
