import { expect, test } from "bun:test";
import type { WebDocumentHost } from "../../platform/web-document-host.ts";
import {
  answerAddress,
  engineAddress,
  engineAddressByKey,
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
  const page = await ask(engineAddress("file:///System/Web/Welcome%20to%20YoreNet.html"));
  expect(page).toMatchObject({
    status: 200,
    body: new TextEncoder().encode("file web/welcome-to-yorenet.html"),
  });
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
