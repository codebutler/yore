import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { beginSpeechSession, ownVoice } from "./lifetime.ts";
test("session awaits already-started disposal and stale owners cannot retire replacements", async () => {
  const end = beginSpeechSession();
  let finish!: () => void;
  const close = ownVoice(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const pending = close();
  let ended = false;
  const ending = end().then(() => {
    ended = true;
  });
  await Promise.resolve();
  expect(ended).toBe(false);
  expect(() => ownVoice(async () => {})).toThrow("closing");
  finish();
  await pending;
  await ending;
  const next = beginSpeechSession();
  await end();
  await close();
  let cleaned = false;
  ownVoice(() => {
    return fixturePromise(() => {
      cleaned = true;
    });
  });
  await next();
  expect(cleaned).toBe(true);
});
test("session attempts all owners and retains teardown failure identity", async () => {
  const end = beginSpeechSession(),
    error = new Error("cleanup failed");
  ownVoice(() => {
    return fixturePromise(() => {
      throw error;
    });
  });
  let cleaned = false;
  ownVoice(() => {
    return fixturePromise(() => {
      cleaned = true;
    });
  });
  const failure = await end().catch((error: unknown) => error);
  expect(failure.errors).toEqual([error]);
  expect(cleaned).toBe(true);
});
