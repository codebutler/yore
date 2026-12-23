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
  expect(updatesLook({ waiting: [], run: null })).toBeNull();
  expect(updatesLook({ waiting: [], run: { ...run, outcome: "done" } })).toBeNull();
  expect(updatesLook({ waiting: [one], run: null })?.label).toBe("1 update waits");
  expect(updatesLook({ waiting: [one], run })?.label).toBe("Updating…");
});

test("a question wants the user's attention", () => {
  const question = { id: 1, text: "Remove it?", kind: "yes-no", preset: "n" } as const;
  expect(updatesLook({ waiting: [one], run: { ...run, question } })?.attention).toBe(true);
});
