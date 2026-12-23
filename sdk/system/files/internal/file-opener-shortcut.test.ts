import { expect, mock, test } from "bun:test";

const opened: string[] = [];
const asked: string[] = [];
const files = await import("../../files.ts");
const urls = await import("../../urls.ts");
await mock.module("../../files.ts", () => ({
  ...files,
  stat: (path: string) => {
    asked.push(path);
    return Promise.resolve({ name: "web", type: "shortcut", path, target: "https://example.com/" });
  },
}));
await mock.module("../../urls.ts", () => ({
  ...urls,
  hasScheme: (scheme: string) => scheme === "https",
  dispatchUrl: (url: string) => Promise.resolve(opened.push(url)),
}));
await mock.module("../../neighbors/internal/service.ts", () => ({
  ensureMounted: () => Promise.resolve({ ok: true }),
}));
const { openEntry } = await import("./file-opener.ts");

test("a neighbor's shortcut opens from its listing, which does not say where it leads", async () => {
  const listed = { name: "web", type: "shortcut", path: "/Neighbors/Bob/Shared/web" };
  await openEntry(listed);
  expect(opened).toEqual(["https://example.com/"]);
  expect(asked).toEqual([listed.path]);
  // One that says so is not looked up.
  await openEntry({ ...listed, target: "https://example.com/b" });
  expect(opened[1]).toBe("https://example.com/b");
  expect(asked).toHaveLength(1);
});
