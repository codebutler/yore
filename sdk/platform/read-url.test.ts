import { expect, test } from "bun:test";
import { createReadUrl, urlKind } from "./read-url.ts";

test("pages and SVGs are never at an address of the desktop's origin", async () => {
  for (const type of [
    "text/html",
    "TEXT/HTML; charset=utf-8",
    "application/xhtml+xml",
    "image/svg+xml",
    "text/xml",
    "application/xml",
    "application/rss+xml",
    "text/xsl",
  ]) {
    expect(urlKind(type)).toBe("page");
    const lease = await createReadUrl(new Blob(["<p>é</p>"], { type }));
    expect(lease.url).toStartWith("data:");
    expect(await (await fetch(lease.url)).text()).toBe("<p>é</p>");
    lease.release();
  }
});

test("pictures, sounds and text keep an object URL and their type", async () => {
  for (const type of ["image/png", "audio/mpeg", "video/mp4", "text/plain;charset=utf-8"]) {
    const lease = await createReadUrl(new Blob(["x"], { type }));
    expect(lease.url).toStartWith("blob:");
    expect((await fetch(lease.url)).headers.get("content-type")).toBe(type);
    lease.release();
  }
});

test("bytes of no known kind are only bytes", async () => {
  for (const type of ["", "unknown/unknown", "multipart/related", "text/javascript"]) {
    let made = "";
    await createReadUrl(new Blob(["<p>"], { type }), (blob) => {
      made = blob.type;
      return { url: "blob:x", release() {} };
    });
    expect(made).toBe("application/octet-stream");
  }
});
