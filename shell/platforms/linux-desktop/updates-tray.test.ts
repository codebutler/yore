import { expect, test } from "bun:test";
import type { UpdateRun } from "../../../sdk/platform/system-updates.ts";
import { updatesLook } from "./updates-tray.ts";

const one = { name: "mesa", version: "2-1", from: "1-1", size: 5 };
const run: UpdateRun = {
  kind: "update",
  phase: "preparing",
  step: "",
  done: 0,
  total: 0,
  packages: [],
  question: null,
  outcome: null,
  error: "",
};

test("there is an icon only while an update waits or goes on", () => {
  expect(updatesLook({ checkError: "", waiting: [], run: null })).toBeNull();
  expect(updatesLook({ checkError: "", waiting: [], run: { ...run, outcome: "done" } })).toBeNull();
  expect(updatesLook({ checkError: "", waiting: [one], run: null })?.label).toBe(
    "1 update available",
  );
  expect(updatesLook({ checkError: "", waiting: [one], run })?.label).toBe("Updating…");
});

test("a question wants the user's attention", () => {
  const question = { id: 1, text: "Remove it?", kind: "yes-no", preset: "n" } as const;
  expect(
    updatesLook({ checkError: "", waiting: [one], run: { ...run, question } })?.attention,
  ).toBe(true);
});

test("that pacman takes no key any more is said, a server that does not answer is not", () => {
  const look = (checkError: string) =>
    updatesLook({ waiting: [one], run: null, checkError })?.label;
  expect(look(`yore: signature from "A <a@b>" is unknown trust`)).toBe("Updates are blocked");
  expect(look("failed retrieving file 'yore.db' from yore.computer : Could not resolve host")).toBe(
    "1 update available",
  );
});
