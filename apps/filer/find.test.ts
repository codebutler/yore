import { expect, test } from "bun:test";
import { findRows, findStatus } from "./store.ts";

test("a match's row marks the query in its name and says which folder it is in", () => {
  const rows = findRows(
    [
      { path: "/Home/Documents", type: "folder", name: "Documents" },
      { path: "/Home/Documents/Work/To Do.txt", type: "note", name: "To Do.txt" },
      { path: "/Home/Pictures/odd", type: "image", label: "Shown Name" },
    ],
    "/Home",
    " DO ",
  );
  expect(rows.map((row) => [row.id, row.name, row.match, row.location])).toEqual([
    ["/Home/Documents", "Documents", [0, 2], "Home"],
    ["/Home/Documents/Work/To Do.txt", "To Do.txt", [3, 5], "Documents/Work"],
    ["/Home/Pictures/odd", "Shown Name", null, "Pictures"],
  ]);
});

test("matches under the computer root are placed from the root", () => {
  const [top, deep] = findRows(
    [
      { path: "/Apps", type: "folder", name: "Apps" },
      { path: "/Apps/Games/DOOM", type: "app", name: "DOOM" },
    ],
    "/",
    "o",
  );
  expect(top!.location).toBe("Yore Computer");
  expect(deep!.location).toBe("Apps/Games");
});

test("the status line counts the matches and names the searched folder", () => {
  const idle = { searching: false, capped: false };
  expect(findStatus("/", null, { searching: true, capped: false })).toBe(
    "Searching Yore Computer…",
  );
  expect(findStatus("/Home", 0, { searching: true, capped: false })).toBe("Searching Home…");
  expect(findStatus("/Home", 0, idle)).toBe("No matches in Home");
  expect(findStatus("/Home", 1, idle)).toBe("1 match in Home");
  expect(findStatus("/Home", 3, { searching: true, capped: false })).toBe("3 matches in Home");
  expect(findStatus("/Home", 500, { searching: false, capped: true })).toBe("500+ matches in Home");
});
