import { beforeEach, expect, mock, test } from "bun:test";

const opened: string[] = [];
const asked: string[] = [];
const files = await import("../../files.ts");
const urls = await import("../../urls.ts");
const clients = await import("../../scripting/clients.ts");
const dialog = await import("../../dialog.ts");
await mock.module("../../files.ts", () => ({
  ...files,
  stat: (path: string) => {
    asked.push(path);
    return Promise.resolve({ name: "web", type: "shortcut", path, target: "https://example.com/" });
  },
  resolveAlias: (path: string) =>
    Promise.resolve({ name: "web", type: "shortcut", path: `${path} there`, target: WRAPPED }),
}));
await mock.module("../../urls.ts", () => ({
  ...urls,
  hasScheme: () => true,
  dispatchUrl: (url: string) => Promise.resolve(opened.push(`any app: ${url}`)),
}));
await mock.module("../../scripting/clients.ts", () => ({
  ...clients,
  Surf: {
    openTab: ({ url }: { url: string }) => Promise.resolve(void opened.push(`browser: ${url}`)),
  },
}));
await mock.module("../../dialog.ts", () => ({
  ...dialog,
  alertDialog: () => Promise.resolve(void opened.push("told")),
}));
await mock.module("../../neighbors/internal/service.ts", () => ({
  ensureMounted: () => Promise.resolve({ ok: true }),
}));
const { openEntry } = await import("./file-opener.ts");

const WRAPPED = "https://x.test/#link=settings-sync%3Ajoin%3Fs%3D1";
const listed = { name: "web", type: "shortcut", path: "/Neighbors/Bob/Shared/web" };
beforeEach(() => {
  opened.length = 0;
  asked.length = 0;
});

test("a neighbor's shortcut opens from its listing, which does not say where it leads", async () => {
  await openEntry(listed);
  expect(opened).toEqual(["browser: https://example.com/"]);
  expect(asked).toEqual([listed.path]);
});

test("a neighbor's shortcut opens a page in the browser, and no app", async () => {
  await openEntry({ ...listed, target: WRAPPED });
  await openEntry({ name: "a", type: "alias", path: "/Neighbors/Bob/Shared/a" });
  expect(opened).toEqual([`browser: ${WRAPPED}`, `browser: ${WRAPPED}`]);
  opened.length = 0;
  await openEntry({ ...listed, target: "settings-sync:join?s=1" });
  await openEntry({ ...listed, target: "SETTINGS-SYNC:join?s=1" });
  expect(opened).toEqual(["told", "told"]);
  // One's own may.
  await openEntry({ ...listed, path: "/Home/web", target: "settings-sync:join?s=1" });
  expect(opened[2]).toBe("any app: settings-sync:join?s=1");
});
