import { expect, test } from "bun:test";
import { recordingEnvironment } from "../test-environment.ts";
import { isAsked, noteQuestion } from "./open-questions.ts";
import { Window } from "./widgets/window.ts";

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("a window is asked until whoever asked has gone on with the answer", async () => {
  const win = new Window();
  const other = new Window();
  const answer = Promise.withResolvers<string>();
  noteQuestion(win, answer.promise);
  expect([isAsked(win), isAsked(other)]).toEqual([true, false]);
  const asker = answer.promise.then(() => {
    expect(isAsked(win)).toBe(true);
  });
  answer.resolve("OK");
  await asker;
  await turn();
  expect(isAsked(win)).toBe(false);
});

test("one on no window is before every window, and one that is given up is over", async () => {
  const win = new Window();
  const given = new AbortController();
  noteQuestion(null, new Promise(() => {}), { signal: given.signal });
  expect(isAsked(win)).toBe(true);
  given.abort();
  await turn();
  expect(isAsked(win)).toBe(false);
  noteQuestion(win, Promise.reject(new Error("not shown")));
  await turn();
  await turn();
  expect(isAsked(win)).toBe(false);
});

test("a window that is shown as a dialog asks on its owner", async () => {
  const { environment } = recordingEnvironment();
  const owner = new Window();
  const dialog = new Window();
  const answer = dialog.showDialog(null, owner, environment);
  expect(isAsked(owner)).toBe(true);
  await turn();
  expect(isAsked(owner)).toBe(true);
  await dialog.close(true);
  await answer;
  await turn();
  expect(isAsked(owner)).toBe(false);
});
