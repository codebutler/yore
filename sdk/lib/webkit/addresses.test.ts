import { expect, test } from "bun:test";
import { bindFileSystem } from "../../system/files/internal/files-binding.ts";
import type { WebDocumentHost } from "../../platform/web-document-host.ts";
import {
  answerAddress,
  engineAddress,
  engineAddressByKey,
  mayReadFile,
  leadsToFiles,
  placeOf,
  shownAddress,
} from "./addresses.ts";

const KEY = "ab".repeat(32);

test("a site is loaded by its key, a file from an origin of its own, the web as it is", () => {
  expect(engineAddress("yore://alice/blog?p=1", KEY)).toBe(`yore://${KEY}/blog?p=1`);
  expect(engineAddress("yore://alice")).toBe("yore://alice/");
  expect(engineAddress("file:///home/a/My%20Page.html")).toBe(
    "yore-file://local/home/a/My%20Page.html",
  );
  expect(engineAddress("https://a.test/x")).toBe("https://a.test/x");
});

test("and shown as the address it was opened by", () => {
  expect(shownAddress("yore-file://local/home/a/My%20Page.html#two")).toBe(
    "file:///home/a/My%20Page.html#two",
  );
  expect(placeOf(`yore://${KEY}/blog`)).toMatchObject({
    kind: "yore",
    path: "/blog",
    pubkey: KEY,
  });
  expect(placeOf("https://a.test/x")).toEqual({ kind: "http", url: "https://a.test/x" });
  // Whatever else it is at is shown as it is, never the address before it.
  for (const url of ["about:blank", "blob:https://a.test/1", "data:text/html,x"])
    expect(placeOf(url)).toEqual({ kind: "other", url });
  // A name nobody can read is itself.
  expect(placeOf("yore://%zz/")).toMatchObject({ kind: "yore", url: "yore://%zz/" });
  expect(engineAddressByKey("yore://%zz/a")).toBe("yore://%zz/a");
  expect(placeOf("")).toEqual({ kind: "other", url: "about:blank" });
});

const documents: WebDocumentHost = {
  prepare: (html) => html,
  rewriteLinks: (html) => html,
  serveAsset: (path) => Promise.resolve({ status: 200, body: `asset ${path}` }),
};
const ask = (
  address: string,
  method = "GET",
  headers: Record<string, string> = {},
  { page = `yore://${KEY}/`, next = false } = {},
) =>
  answerAddress(
    { address, method, headers, body: new Uint8Array(), page, next },
    documents,
    (path) => Promise.resolve(new TextEncoder().encode(`file ${path}`)),
  );

test("a page's fonts are answered, and other methods refused", async () => {
  expect((await ask(`yore://${KEY}/.yore/fonts.css`)).body).toBe("asset /.yore/fonts.css");
  expect((await ask(`yore://${KEY}/`, "DELETE")).status).toBe(405);
});

test("the system's own page comes with the app", async () => {
  const address = engineAddress("file:///System/Web/Welcome%20to%20YoreNet.html");
  const page = await ask(address, "GET", {}, { next: true });
  expect(page).toMatchObject({
    status: 200,
    body: new TextEncoder().encode("file web/welcome-to-yorenet.html"),
  });
});

test("a file is answered without the policy that would keep it from what is beside it", async () => {
  const release = bindFileSystem({
    folder: () => "/home/u/Site",
    appDataFolder: (id: string) => `/home/u/data/${id}`,
    resolveAlias: () => Promise.resolve(null),
    stat: (path: string) => Promise.resolve({ type: "file", path, name: path.slice(8) }),
    readBlob: () => Promise.resolve(new Blob(["<!doctype html>"])),
  } as never);
  try {
    for (const [name, type] of [
      ["page.html", "text/html"],
      ["drawing.svg", "image/svg+xml"],
      ["near.js", "text/javascript"],
    ] as const) {
      const at = `yore-file://local/home/u/${name}`;
      const { status, headers } = await ask(at, "GET", {}, { next: true });
      expect([name, status, headers?.["content-type"]]).toEqual([name, 200, type]);
      expect(headers).not.toHaveProperty("content-security-policy");
    }
  } finally {
    release();
  }
});

test("only a site's own page posts to it", async () => {
  const other = "cd".repeat(32);
  const refused = [
    {},
    { origin: "null" },
    { origin: "null", referer: `yore://${KEY}/` },
    { origin: "https://evil.test", referer: "https://evil.test/" },
    { origin: `https://${KEY}` },
    { origin: `yore://${other}` },
    { origin: "yore://nobody-known" },
    { origin: "yore-file://local" },
    { referer: "https://evil.test/?yore://" + KEY },
    { referer: `yore://${other}/${KEY}` },
  ];
  for (const headers of refused) {
    const answer = await ask(`yore://${KEY}/vote`, "POST", headers);
    expect([JSON.stringify(headers), answer.status]).toEqual([JSON.stringify(headers), 403]);
  }
  const file = "yore-file://local/home/a/form.html";
  expect((await ask(file, "POST", { origin: `yore://${KEY}` })).status).toBe(403);
  expect((await ask(file, "POST")).status).toBe(403);
});

test("a site's own form, and its own script, get past that", async () => {
  // Nobody answers for the site here, which is past the refusal.
  for (const headers of [{ origin: `yore://${KEY}` }, { referer: `yore://${KEY}/page` }])
    expect((await ask(`yore://${KEY}/vote`, "POST", headers)).status).not.toBe(403);
});

test("a site's page posts to its own site only, whatever its process says", async () => {
  const headers = { origin: `yore://${KEY}` };
  for (const page of [`yore://${"cd".repeat(32)}/`, "yore-file://local/x.html"])
    expect((await ask(`yore://${KEY}/vote`, "POST", headers, { page })).status).toBe(403);
  // Nor to where it is on its way.
  const page = "https://evil.test";
  expect((await ask(`yore://${KEY}/vote`, "POST", headers, { page, next: true })).status).toBe(403);
});

test("a file is for the page that was opened, and what that is made of", async () => {
  const page = "/home/u/site/index.html";
  for (const asked of [
    "/home/u/site/data.txt",
    "/home/u/site/sub/x.json",
    "/home/u/site/",
    "/home/u/style.css",
    "/home/u/other/page.html",
    "/usr/share/doc/",
  ])
    expect([asked, mayReadFile(page, asked)]).toEqual([asked, true]);
  for (const asked of [
    "/home/u/notes.txt",
    "/home/u/site/.env",
    "/home/u/site/.git/a.css",
    "/home/u/.config/a.css",
    "/home/u/site/%2e%2e%2fnotes.txt",
    "/home/u/site/..%2f.ssh%2fid",
    "/home/u/site2/notes.txt",
    "/etc/passwd",
  ])
    expect([asked, mayReadFile(page, asked)]).toEqual([asked, false]);
  // A page in a hidden folder has its own.
  expect(mayReadFile("/home/u/.cache/doc/a.html", "/home/u/.cache/doc/b.txt")).toBe(true);
  expect(mayReadFile("/a.html", "/b.txt")).toBe(true);

  const secret = "yore-file://local/etc/passwd";
  for (const from of ["https://evil.test", `yore://${KEY}/`, "yore-file://", ""])
    expect((await ask(secret, "GET", {}, { page: from })).status).toBe(403);
});

test("an address of this computer's files is known however it is written", () => {
  for (const address of ["file:///etc/passwd", " FILE:///x", "yore-file://local/x"])
    expect(leadsToFiles(address)).toBe(true);
  for (const address of ["https://a.test/file:", `yore://${KEY}/`, "about:blank"])
    expect(leadsToFiles(address)).toBe(false);
});

test("a page that is no site's has nothing of one in it", async () => {
  const pixel = `yore://${KEY}/pixel?visitor=1`;
  for (const page of [
    "https://evil.test/",
    "https://a.test/yore:",
    "yore-file://local/x",
    "about:blank",
    "",
  ]) {
    expect([page, (await ask(pixel, "GET", {}, { page })).status]).toEqual([page, 403]);
    // The page the user goes to is another matter.
    expect((await ask(pixel, "GET", {}, { page, next: true })).status).not.toBe(403);
  }
  // A site may have another's in it.
  const page = `yore://${"cd".repeat(32)}/`;
  expect((await ask(pixel, "GET", {}, { page })).status).not.toBe(403);
});
