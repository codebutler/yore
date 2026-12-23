import { expect, test } from "bun:test";
import { changeByScript, changeFromElsewhere, noteSave, type Provenance } from "./provenance.ts";

const fresh = (): Provenance => ({ saved: "mine", changedElsewhere: false, ownText: null });

test("an edit made here is noted, and an unchanged save is not", () => {
  const entry = fresh();
  expect(noteSave(entry, "mine", false)).toBeNull();
  expect(noteSave(entry, "mine 2", false)).toEqual({ from: "mine", to: "mine 2" });
});

test("what a script put in is noted only once the user saves by hand", () => {
  const entry = fresh();
  changeByScript(entry);
  expect(noteSave(entry, "mine + script", false)).toBeNull();
  changeByScript(entry);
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
    for (const step of change) step(entry);
    expect(noteSave(entry, "theirs", true)).toBeNull();
    expect(entry.ownText).toBeNull();
  }
});
