import { expect, test } from "bun:test";
import type { Leftover } from "../../sdk/system/files/leftovers.ts";
import { appFilesLine, leftoverLine, leftoversLine, wentLine } from "./leftovers-panel.ts";

const film: Leftover = {
  id: "1",
  name: "Holiday.mov",
  type: "movie",
  modifiedAt: 5,
  files: 1,
  bytes: 1.2e9,
};
const letters: Leftover = {
  id: "2",
  name: "Letters",
  type: "folder",
  modifiedAt: 7,
  files: 1213,
  bytes: 1e8,
};
const empty: Leftover = { ...letters, id: "3", files: 0, bytes: 0 };

test("the line counts the files, those in folders too, and what they take", () => {
  expect(leftoversLine([film, letters, empty])).toBe("1,214 files, 1.3 GB");
  expect(leftoversLine([film])).toBe("1 file, 1.2 GB");
  expect(leftoversLine([empty])).toBe("1 empty folder");
});

test("of an app's files only their number and size are said", () => {
  expect(appFilesLine([{ ...film, name: "", isApps: true }])).toBe("App files: 1 file, 1.2 GB");
});

test("an item says its size and its date, and a folder what is in it", () => {
  const date = (ms: number) => `day ${String(ms)}`;
  expect(leftoverLine(film, date)).toBe("1.2 GB · day 5");
  expect(leftoverLine(letters, date)).toBe("folder with 1,213 files · 100 MB · day 7");
  expect(leftoverLine(empty, date)).toBe("empty folder · day 7");
});

test("the panel says where they went", () => {
  expect(wentLine("/Home/Trash/Left over (2)")).toBe("They are in the Trash, in “Left over (2)”.");
});
