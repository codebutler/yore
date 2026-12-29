import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { createNativeWebDocumentHost } from "./web-document-host.ts";

const host = createNativeWebDocumentHost((path) => {
  return fixturePromise(() => {
    if (path.endsWith("fonts.css"))
      return new TextEncoder().encode('src: url("../../../../../fonts/ui.woff2")');
    if (path === "fonts/ui.woff2") return new Uint8Array([1, 2, 3]);
    throw new Error("missing");
  });
});

test("native web documents carry the same CSP, fonts, title fallback and app-link routing", async () => {
  const html = await host.prepare(
    '<html><head><title> </title></head><body><h1>Local <em>page</em></h1><h1>Later</h1><a href="text:note">Open</a><form action="text:save"><button formaction="text:other">Save</button></form></body></html>',
  );
  expect(html).toContain("<!doctype html>");
  expect(html).toContain('http-equiv="Content-Security-Policy"');
  expect(html).toContain('data-yore-fonts href="/.yore/fonts.css"');
  expect(html).toContain("<title>Local page</title>");
  expect(html).toContain('href="/.yore/open/text%3Anote"');
  expect(html).toContain('action="/.yore/submit/text%3Asave"');
  expect(html).toContain('formaction="/.yore/submit/text%3Aother"');
});

test("native web document link rewriting preserves an existing full document", async () => {
  const html = await host.rewriteLinks(
    '<!doctype html><html><head><title>Page</title></head><body><a href="https://example.com">External</a></body></html>',
  );
  expect(html).toContain("<title>Page</title>");
  expect(html).toContain('href="https://example.com"');
  expect(html.match(/<!doctype html>/gi)).toHaveLength(1);
});

test("native web document fragments gain a head without losing nested heading text", async () => {
  const html = await host.prepare("<h1>Hello <em>World</em></h1><p>Body</p>");
  expect(html).toContain("<head>");
  expect(html).toContain("<title>Hello World</title>");
  expect(html).toContain("<h1>Hello <em>World</em></h1><p>Body</p>");
});

test("native web assets serve only the bundled fonts and honour HEAD", async () => {
  expect(await host.serveAsset("/.yore/fonts.css", "GET")).toEqual({
    status: 200,
    headers: { "content-type": "text/css; charset=utf-8" },
    body: 'src: url("/.yore/fonts/ui.woff2")',
  });
  expect(await host.serveAsset("/.yore/fonts/ui.woff2", "GET")).toEqual({
    status: 200,
    headers: { "content-type": "font/woff2" },
    body: new Uint8Array([1, 2, 3]),
  });
  expect((await host.serveAsset("/.yore/fonts/ui.woff2", "HEAD")).body).toBe("");
  expect((await host.serveAsset("/.yore/fonts/../../private", "GET")).status).toBe(404);
});

test("an engine that follows app links itself gets a page's links as they are", async () => {
  const own = createNativeWebDocumentHost(() => Promise.reject(new Error("none")), {
    ownLinks: true,
  });
  const html = await own.prepare('<h1>Hello</h1><a href="yore://alice/">Alice</a>');
  expect(html).toContain('href="yore://alice/"');
  expect(html).toContain("<title>Hello</title>");
  expect(html.match(/<!doctype html>/gi)).toHaveLength(1);
});
