import { expect, test } from "bun:test";
import {
  askToRun,
  changeByScript,
  changeFromElsewhere,
  noteSave,
  type Provenance,
} from "./provenance.ts";

const fresh = (): Provenance => ({
  saved: "mine",
  changedElsewhere: false,
  ownText: null,
  scripts: [],
});

test("an edit made here is noted, and an unchanged save is not", () => {
  const entry = fresh();
  expect(noteSave(entry, "mine", false)).toBeNull();
  expect(noteSave(entry, "mine 2", false)).toEqual({ from: "mine", to: "mine 2" });
});

test("what a script put in is noted only once the user saves by hand", () => {
  const entry = fresh();
  changeByScript(entry, "Tidy");
  expect(noteSave(entry, "mine + script", false)).toBeNull();
  changeByScript(entry, "Tidy");
  expect(noteSave(entry, "mine + script 2", false)).toBeNull();
  // An edit after it starts from text that was never noted.
  expect(noteSave(entry, "mine + script 3", false)).toEqual({
    from: "mine + script 2",
    to: "mine + script 3",
  });
  // The file is as it was saved already; the user's Save still counts.
  expect(noteSave(entry, "mine + script 3", true)).toEqual({ from: "mine", to: "mine + script 3" });
  expect(noteSave(entry, "mine + script 3", true)).toBeNull();
});

test("a peer's change is not taken by a save, before or after a script's", () => {
  for (const change of [
    [changeFromElsewhere, changeByScript],
    [changeByScript, changeFromElsewhere],
  ]) {
    const entry = fresh();
    for (const step of change) step(entry, "Tidy");
    expect(noteSave(entry, "theirs", true)).toBeNull();
    expect(entry.ownText).toBeNull();
  }
});

test("the scripts that changed it are known until the user saves by hand", () => {
  const entry = fresh();
  for (const script of ["Tidy", "", "Tidy"]) changeByScript(entry, script);
  noteSave(entry, "mine + script", false);
  noteSave(entry, "mine + script, typed", false);
  changeFromElsewhere(entry);
  expect(entry.scripts).toEqual(["Tidy", ""]);
  noteSave(entry, "mine + script, typed", true);
  expect(entry.scripts).toEqual([]);
});

test("a run asks about a text that is not the user's, and again when it changed meanwhile", async () => {
  let text = "mine";
  const asked: string[] = [];
  let during = () => {};
  const run = () =>
    askToRun(
      () => text,
      (now) => Promise.resolve(now === "mine"),
      (now) => {
        asked.push(now);
        during();
        return Promise.resolve();
      },
    );
  await run();
  expect(asked).toEqual([]);
  text = "one";
  during = () => {
    text = "two";
  };
  await run();
  expect(asked).toEqual(["one", "two"]);
});

test("a run that is refused does not start", async () => {
  const refused = new Error("no");
  const run = askToRun(
    () => "theirs",
    () => Promise.resolve(false),
    () => Promise.reject(refused),
  );
  expect(await run.catch((error: unknown) => error)).toBe(refused);
});
