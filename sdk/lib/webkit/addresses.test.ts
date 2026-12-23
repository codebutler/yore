import { expect, test } from "bun:test";
import type { WebDocumentHost } from "../../platform/web-document-host.ts";
import { answerAddress, engineAddress, placeOf, shownAddress } from "./addresses.ts";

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
  expect(placeOf("not an address")).toEqual({ kind: "unknown", url: "not an address" });
});

const documents: WebDocumentHost = {
  prepare: (html) => html,
  rewriteLinks: (html) => html,
  serveAsset: (path) => Promise.resolve({ status: 200, body: `asset ${path}` }),
};
const ask = (address: string, method = "GET") =>
  answerAddress({ address, method, headers: {}, body: new Uint8Array() }, documents, (path) =>
    Promise.resolve(new TextEncoder().encode(`file ${path}`)),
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
