import { expect, test } from "bun:test";
import type { HistoryFile } from "../../sdk/system/files/history.ts";
import { fileLine, usageLine, wordsLine } from "./history-tab.ts";

const file: HistoryFile = {
  id: "1",
  path: "/home/ada/Letter.txt",
  state: "here",
  versions: 12,
  named: 2,
  bytes: 3e6,
};

test("the space says what counts to the limit, and what has a name beside it", () => {
  const usage = { bytes: 312e6, limit: 2e9, namedBytes: 40e6, files: [file] };
  expect(usageLine(usage)).toBe("312 MB of 2 GB, and 40 MB of versions with a name");
  expect(usageLine({ ...usage, limit: null, namedBytes: 0 })).toBe("312 MB");
  expect(usageLine({ ...usage, files: [] })).toBe("No older versions are kept yet.");
  expect(usageLine(null)).toBe("No versions are kept here.");
});

test("a file says how many versions it has, and that its disk is away", () => {
  expect(fileLine(file)).toBe("12 versions, 2 named · 3 MB");
  expect(fileLine({ ...file, versions: 1, named: 0, state: "away" })).toBe(
    "disk not connected · 1 version · 3 MB",
  );
});

test("what is kept for looking inside files, and what is still to come", () => {
  const state = { isOn: true, files: 1200, left: 0, bytes: 5e6, waits: "" } as const;
  expect(wordsLine(state)).toBe("1,200 files, 5 MB");
  expect(wordsLine({ ...state, files: 1, left: 30 })).toBe("1 file, 5 MB; 30 still to read");
  expect(wordsLine({ ...state, isOn: false })).toBe("Off: nothing is kept.");
});
