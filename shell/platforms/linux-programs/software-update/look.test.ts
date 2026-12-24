import { expect, test } from "bun:test";
import type {
  SystemUpdatesState,
  UpdateRun,
  WayBack,
} from "../../../../sdk/platform/system-updates.ts";
import { ago, explained, notShown, progressOf, updateLook } from "./look.ts";

const NOW = 1_000_000_000;
const state = (changes: Partial<SystemUpdatesState>): SystemUpdatesState => ({
  checked: NOW - 3 * 60 * 60_000,
  checking: false,
  checkError: "",
  waiting: [],
  passedOver: null,
  run: null,
  installed: "2-1",
  previous: null,
  wayBack: null,
  restart: "none",
  ...changes,
});
const run = (changes: Partial<UpdateRun>): UpdateRun => ({
  kind: "update",
  phase: "preparing",
  step: "",
  done: 0,
  total: 0,
  packages: [],
  question: null,
  outcome: null,
  error: "",
  ...changes,
});
const one = { name: "mesa", version: "2-1", from: "1-1", size: 5 };

test("what waits, and when it was looked for", () => {
  expect(updateLook(state({}), false, NOW)).toEqual({
    headline: "Everything is up to date",
    detail: "Checked 3 hours ago",
  });
  expect(updateLook(state({ waiting: [one] }), false, NOW).headline).toBe("1 update available");
  expect(updateLook(state({ waiting: [one, one] }), false, NOW).headline).toBe(
    "2 updates available",
  );
  // One that was gone back from is not hidden from the user.
  expect(updateLook(state({ passedOver: "3-1" }), false, NOW).detail).toBe(
    "Checked 3 hours ago. Skipping Yore 3-1, because you went back from it.",
  );
  expect(updateLook(state({ checked: null }), false, NOW).headline).toBe("Check for updates");
});

test("the offer says when there will be nothing to go back to", () => {
  const offer = (from: WayBack["from"], size = 0, older: string | null = null) => {
    const wayBack = { version: "2-1", from, older, size };
    return updateLook(state({ waiting: [one], wayBack }), false, NOW).detail;
  };
  expect(offer("here")).toBe("Checked 3 hours ago");
  expect(offer("nowhere")).toBe(
    "Checked 3 hours ago. After this update you can't go back to the Yore you have now.",
  );
  expect(offer("nowhere", 0, "1-1")).toBe(
    "Checked 3 hours ago. After this update you can only go back to Yore 1-1, not 2-1.",
  );
  expect(offer("repository")).toBe(
    "Checked 3 hours ago. Also downloads Yore 2-1, so you can go back.",
  );
  expect(offer("repository", 5_000_000)).toContain("2-1 (");
  // And so does the end of one that kept none after all.
  const done = run({ outcome: "done", packages: ["yore-desktop-3-1"] });
  expect(updateLook(state({ run: done }), false, NOW).detail).toContain("can't go back");
  expect(updateLook(state({ run: done, previous: "2-1" }), false, NOW).detail).toBe("");
  expect(updateLook(state({ run: { ...done, packages: ["mesa-2-1"] } }), false, NOW).detail).toBe(
    "",
  );
});

test("a run is said before what waits, its end until the user has seen it", () => {
  const waiting = [one];
  const downloading = run({
    phase: "downloading",
    done: 1500,
    total: 3000,
    step: "downloading mesa",
  });
  expect(updateLook(state({ waiting, run: downloading }), true, NOW).headline).toBe("Downloading…");
  expect(progressOf(downloading)).toBe(0.5);
  expect(progressOf(run({ phase: "checking", total: 3 }))).toBeNull();
  const unsized = run({ phase: "downloading", done: 1500 });
  expect(updateLook(state({ run: unsized }), true, NOW).detail).not.toContain(" of ");
  expect(progressOf(unsized)).toBeNull();
  const failed = run({ outcome: "failed", error: "no" });
  expect(updateLook(state({ waiting, run: failed }), false, NOW).headline).toBe(
    "The update failed",
  );
  expect(updateLook(state({ waiting, run: failed }), true, NOW).headline).toBe(
    "1 update available",
  );
});

test("how long ago", () => {
  expect(
    [0, 60_000, 59 * 60_000, 61 * 60_000, 50 * 60 * 60_000].map((ms) => ago(NOW - ms, NOW)),
  ).toEqual(["just now", "1 minute ago", "59 minutes ago", "1 hour ago", "2 days ago"]);
});

test("a question says what it would do beside what was agreed to", () => {
  const plan = (...packages: string[]) => notShown(run({ packages }), [one]);
  expect(plan("mesa-2-1")).toBe("");
  expect(plan("mesa-2-1", "old-1-1 [removal]", "new-1-1")).toBe(
    "Also changes: old-1-1 (removed), new-1-1",
  );
  // Nobody is asked to agree to nothing at all.
  const asks = (text: string) =>
    notShown(run({ question: { id: 1, text, kind: "yes-no", preset: "y" } }), [one]);
  expect(asks("Proceed with installation?")).toContain("Couldn't read");
  expect(asks("Replace old with t/repl?")).toBe("");
});

test("an update that a library of Yore's holds back says what it waits for", () => {
  const breaks =
    ":: installing ffmpeg (2:9-1) breaks dependency 'libavcodec.so=63-64' required by yore-desktop";
  const error = `failed to prepare transaction\n${breaks}`;
  expect(explained(error)).toEqual({
    says: "These updates need a newer Yore, which isn't out yet. Try again in a few days.",
    more: error,
    hasHelp: false,
  });
  const others = breaks.replace("yore-desktop", "mpv");
  expect(explained(others)).toEqual({ says: others, more: "", hasHelp: false });
});

test("a key of Yore's that is not taken any more says what stops, and what helps", () => {
  const unknown = `yore: key "8314F0E7902C627065D6EEA2B23EEF03BD96E899" is unknown`;
  const all = "failed to synchronize all databases (invalid or corrupted database (PGP signature))";
  expect(explained(`${unknown}\n${all}`)).toMatchObject({
    more: `${unknown}\n${all}`,
    hasHelp: true,
  });
  expect(explained(`${unknown.replace("yore", "extra")}\n${all}`).hasHelp).toBe(false);
});

test("the end of a run says what was changed, and what was not", () => {
  const detail = (changes: Partial<UpdateRun>) =>
    updateLook(state({ run: run(changes) }), false, NOW).detail;
  const some = { done: 1, total: 3 };
  expect(detail({ outcome: "cancelled" })).toBe("Nothing was changed.");
  expect(detail({ outcome: "failed", phase: "downloading", ...some })).toBe("Nothing was changed.");
  expect(detail({ outcome: "failed", phase: "installing", ...some })).toBe(
    "1 of 3 packages changed.",
  );
  // pacman may still be at work.
  expect(detail({ outcome: "lost", phase: "installing", ...some })).toBe("");
});
