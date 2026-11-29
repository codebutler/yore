import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { ResponsivenessPrompt } from "./responsiveness-prompt.ts";

function fixture() {
  let answer!: (value: string | null) => void;
  let signal!: AbortSignal;
  const shown: unknown[] = [],
    quit: string[] = [];
  let waits = 0,
    visible = true;
  const prompt = new ResponsivenessPrompt({
    title: () => "notes.txt",
    app: () => "text",
    visible: () => visible,
    show: (message, title, buttons, lifetime) => {
      shown.push({ message, title, buttons });
      signal = lifetime;
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
    quit: (app) => {
      return fixturePromise(() => {
        quit.push(app);
      });
    },
    wait: () => waits++,
  });
  return {
    prompt,
    shown,
    quit,
    answer: (value: string | null) => {
      answer(value);
    },
    signal: () => signal,
    waits: () => waits,
    hide: () => {
      visible = false;
      prompt.cancel();
    },
  };
}
test("recovery question names its window and Quit routes the owning app", async () => {
  const f = fixture();
  const pending = f.prompt.offer();
  expect(f.shown).toEqual([
    {
      message:
        "“notes.txt” (text) is not responding. Keep waiting or quit the app and all its windows?",
      title: "notes.txt — Not Responding",
      buttons: ["Wait", "Quit App"],
    },
  ]);
  f.answer("Quit App");
  await pending;
  expect(f.quit).toEqual(["text"]);
  expect(f.waits()).toBe(0);
});
test("Wait retries; recovery or window close aborts late answers", async () => {
  const f = fixture();
  let pending = f.prompt.offer();
  f.answer("Wait");
  await pending;
  expect(f.waits()).toBe(1);
  for (let i = 0; i < 2; i++) {
    pending = f.prompt.offer();
    f.prompt.cancel();
    expect(f.signal().aborted).toBe(true);
    f.answer("Quit App");
    await pending;
  }
  expect(f.quit).toEqual([]);
});
test("hidden/minimized/off-desktop owners cancel the prompt and cannot reopen it", async () => {
  const f = fixture();
  const pending = f.prompt.offer();
  f.hide();
  expect(f.signal().aborted).toBe(true);
  f.answer("Wait");
  await pending;
  await f.prompt.offer();
  expect(f.shown).toHaveLength(1);
  expect(f.waits()).toBe(0);
});
