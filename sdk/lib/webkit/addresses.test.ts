import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindFileSystem } from "../../system/files/internal/files-binding.ts";
import type { WebDocumentHost } from "../../platform/web-document-host.ts";
import {
  answerAddress,
  engineAddress,
  engineAddressByKey,
  mayReadFile,
  leadsToFiles,
  placeOf,
  refused,
  shownAddress,
} from "./addresses.ts";

const KEY = "ab".repeat(32);

const DISK: Readonly<Record<string, string>> = {
  "/home/u/page.html": "<!doctype html>page",
  "/home/u/drawing.svg": "<svg/>",
  "/home/u/near.js": "near()",
  "/home/u/Site/index.html": "<!doctype html>my site",
  "/home/u/Site/drawing.svg": "<svg/>",
  "/home/u/more/index.html": "<!doctype html>more",
  "/home/u/more/data.txt": "data",
  "/home/u/notes.txt": "notes",
};
let release = () => {};
beforeAll(() => {
  const entry = (path: string) => ({ type: "file", path, name: path.replace(/^.*\//, "") });
  const under = (path: string) => Object.keys(DISK).filter((each) => each.startsWith(`${path}/`));
  release = bindFileSystem({
    folder: () => "/home/u/Site",
    appDataFolder: (id: string) => `/home/u/data/${id}`,
    resolveAlias: (path: string) =>
      Promise.resolve(path === "/home/u/Site/alias" ? entry("/home/u/page.html") : null),
    stat: (path: string) =>
      Promise.resolve(
        path in DISK ? entry(path) : under(path).length > 0 ? { type: "folder", path } : null,
      ),
    list: (path: string) => Promise.resolve(under(path).map(entry)),
    readBlob: (path: string) => Promise.resolve(new Blob([DISK[path] ?? ""])),
  } as never);
});
afterAll(() => {
  release();
});

test("a site is loaded by its key, a file from an origin of its own, the web as it is", () => {
  expect(engineAddress("yore://alice/blog?p=1", KEY)).toBe(`yore://${KEY}/blog?p=1`);
  expect(engineAddress("yore://alice")).toBe("yore://alice/");
  expect(engineAddress("file:///home/a/My%20Page.html")).toBe(
    "yore-file://local/home/a/My%20Page.html",
  );
  expect(engineAddress("https://a.test/x")).toBe("https://a.test/x");
});

test("the user's own site has a host to itself", () => {
  for (const [url, address] of [
    ["file:///home/u/Site", "yore-file://site/home/u/Site"],
    ["file:///home/u/Site/a%20b.html?q=1#two", "yore-file://site/home/u/Site/a%20b.html?q=1#two"],
    ["file:///home/u/data/web/Public/", "yore-file://site/home/u/data/web/Public/"],
    ["file:///home/u/Site2/a.html", "yore-file://local/home/u/Site2/a.html"],
    ["file:///home/u/Site/../page.html", "yore-file://local/home/u/Site/../page.html"],
    ["file:///home/u/page.html?/home/u/Site/", "yore-file://local/home/u/page.html?/home/u/Site/"],
  ] as const)
    expect(engineAddress(url)).toBe(address);
  expect(shownAddress("yore-file://site/home/u/Site/a.html")).toBe("file:///home/u/Site/a.html");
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
  for (const [name, type] of [
    ["local/home/u/page.html", "text/html"],
    ["local/home/u/drawing.svg", "image/svg+xml"],
    ["local/home/u/near.js", "text/javascript"],
    ["site/home/u/Site/index.html", "text/html"],
    ["site/home/u/Site/drawing.svg", "image/svg+xml"],
  ] as const) {
    const { status, headers } = await ask(`yore-file://${name}`, "GET", {}, { next: true });
    expect([name, status, headers?.["content-type"]]).toEqual([name, 200, type]);
    expect(headers).not.toHaveProperty("content-security-policy");
  }
});

test("a page at the other host is sent to its own", async () => {
  const site = "yore-file://site/home/u/Site/index.html";
  const page = "yore-file://local/home/u/page.html";
  const goes = (to: string): string =>
    expect.stringContaining(`content="0;url=yore-file://${to}"`) as string;
  for (const [address, to] of [
    ["local/home/u/Site", "site/home/u/Site/index.html"],
    ["local/home/u/Site/index.html?q=1&x", "site/home/u/Site/index.html?q=1&amp;x"],
    ["site/home/u/page.html", "local/home/u/page.html"],
    ["site/home/u/Site/alias", "local/home/u/page.html"],
    ["site/home/u/more/", "local/home/u/more/"],
    // A folder to its address with a slash: what its page names is in it.
    ["site/home/u/Site", "site/home/u/Site/"],
    ["local/home/u/more?q=1", "local/home/u/more/?q=1"],
  ] as const) {
    const { status, body } = await ask(`yore-file://${address}`, "GET", {}, { next: true });
    expect([address, status, body]).toEqual([address, 200, goes(to)]);
  }
  // In a frame too.
  expect((await ask("yore-file://site/home/u/page.html", "GET", {}, { page: site })).body).toEqual(
    goes("local/home/u/page.html"),
  );

  // What else a page shows is answered, and is nobody's when it is a page itself.
  const script = await ask("yore-file://site/home/u/near.js", "GET", {}, { page: site });
  expect(new TextDecoder().decode(script.body as Uint8Array)).toBe("near()");
  const drawing = await ask("yore-file://site/home/u/drawing.svg", "GET", {}, { page: site });
  const policy = drawing.headers?.["content-security-policy"];
  expect(policy).toStartWith("sandbox ");
  expect(policy).not.toContain("allow-same-origin");
  const mine = await ask("yore-file://local/home/u/Site/drawing.svg", "GET", {}, { page });
  expect(mine.status).toBe(200);

  // Its pages read what is in the site, and no other page does.
  const readable = async (address: string, from: string) =>
    (await ask(address, "GET", {}, { page: from })).headers?.["access-control-allow-origin"];
  const near = "yore-file://site/home/u/Site/drawing.svg";
  // The site's home page too, opened at its folder.
  for (const from of [site, "yore-file://site/home/u/Site/", "yore-file://site/home/u/Site"]) {
    expect([from, await readable(near, from)]).toEqual([from, "yore-file://site"]);
    const headers = { origin: "yore-file://site" };
    const post = { address: site, method: "POST", headers, body: new Uint8Array() };
    expect([from, refused({ ...post, page: from, next: true })]).toEqual([from, null]);
  }
  expect(await readable(near, page)).toBeUndefined();
  expect(await readable("yore-file://site/home/u/near.js", site)).toBeUndefined();
  expect(await readable("yore-file://local/home/u/near.js", page)).toBeUndefined();

  // There are no more hosts.
  expect((await ask("yore-file://x/home/u/page.html", "GET", {}, { next: true })).status).toBe(403);
  expect(
    (
      await ask(
        "yore-file://local/home/u/near.js",
        "GET",
        {},
        { page: "yore-file://x/home/u/page.html" },
      )
    ).status,
  ).toBe(403);
});

test("only a page of the user's own site posts to it", () => {
  const to = "yore-file://site/home/u/Site/index.html";
  const page = to;
  const own = { origin: "yore-file://site" };
  // Past the refusal nobody here can sign.
  const post = (headers: Record<string, string>, from: string, address = to) =>
    refused({ address, method: "POST", headers, body: new Uint8Array(), page: from, next: true });
  expect(post(own, page)).toBeNull();
  expect(post({ origin: "yore-file://local" }, "yore-file://local/home/u/page.html")).toBe(403);
  expect(post(own, "yore-file://local/home/u/page.html")).toBe(403);
  expect(post(own, "https://evil.test/")).toBe(403);
  expect(post({ origin: "null" }, page)).toBe(403);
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

test("a folder opened without its slash has what is in it, not what is beside it", async () => {
  const from = async (page: string, asked: string) =>
    (await ask(`yore-file://local/home/u/${asked}`, "GET", {}, { page })).status;
  for (const page of ["yore-file://local/home/u/more", "yore-file://local/home/u/more?a=1"]) {
    expect([page, await from(page, "notes.txt")]).toEqual([page, 403]);
    expect([page, await from(page, "more/data.txt")]).toEqual([page, 200]);
    // Where it is sent on to.
    expect([page, await from(page, "more/")]).toEqual([page, 200]);
  }
  // A page that is a file has what is beside it.
  expect(await from("yore-file://local/home/u/page.html", "notes.txt")).toBe(200);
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
