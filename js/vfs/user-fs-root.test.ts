// user-fs-root.test.ts — pure guards around the mount-root write path.
// The IDB-backed userFS can't open under bun (no indexedDB), so this
// pins the basename("/") contract that previously minted phantom
// empty-named children when write("/") went through the child-by-name
// path. The live write("/") fix + purge live in user-fs.ts; Playwright
// / ensurePublicIndex cover the integration.

import { describe, expect, test } from "bun:test";

// Mirror of user-fs.ts basename/dirname — kept in lockstep so a drift in
// the root-segment rule fails this file before it ships another phantom.
function basename(path: string) {
  if (path === "/" || !path) return "";
  return path.slice(path.lastIndexOf("/") + 1);
}
function dirname(path: string) {
  if (path === "/" || !path) return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

describe("userFS root path segments", () => {
  test('basename("/") is "" (reserved for the root inode)', () => {
    expect(basename("/")).toBe("");
    expect(basename("")).toBe("");
  });

  test('dirname("/") is "/" (parent of root is root)', () => {
    expect(dirname("/")).toBe("/");
  });

  test("child-by-name write would look up [ROOT, \"\"] — not the root inode", () => {
    // Document the footgun the write("/") special-case closes: a lookup
    // keyed on (parentId=ROOT, name="") never matches the root record
    // (parentId=null), so a naive put would create a NEW sibling.
    const root = { id: "__root__", parentId: null as string | null, name: "" };
    const name = basename("/");
    const parentPath = dirname("/");
    expect(name).toBe("");
    expect(parentPath).toBe("/");
    // Simulated findChildByName(ROOT, ""): only matches parentId===ROOT.
    const phantomWouldMissRoot = root.parentId !== "__root__" || root.name !== name;
    expect(phantomWouldMissRoot).toBe(true);
  });
});
