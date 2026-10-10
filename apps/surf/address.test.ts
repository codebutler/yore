import { describe, expect, test } from "bun:test";
import { canonicalUrl, displayUrl, normalizeInput } from "./address.ts";
import { fromEngineUrl, yoreToEngineUrl } from "../../sdk/lib/gecko/url.ts";

const key = "0123456789abcdef".repeat(4);

describe("Surf addresses", () => {
  test.each([
    ["google.com", "https://google.com"],
    ["  google.com/search?q=yore#results  ", "https://google.com/search?q=yore#results"],
    ["example.com:8443/path", "https://example.com:8443/path"],
    ["localhost:8000", "https://localhost:8000"],
    ["127.0.0.1:8000/path", "https://127.0.0.1:8000/path"],
    ["[::1]:8000/path", "https://[::1]:8000/path"],
    ["//example.com/page", "https://example.com/page"],
    ["http://example.com", "http://example.com"],
    ["https://example.com", "https://example.com"],
    ["alice", "yore://alice/"],
    ["alice/docs", "yore://alice/docs"],
    [key, `yore://${key}/`],
    ["yore://alice/", "yore://alice/"],
    ["/Home/Site/index.html", "file:///Home/Site/index.html"],
    ["file:///Home/Site/index.html", "file:///Home/Site/index.html"],
    ["about:flags", "about:flags"],
    ["", ""],
  ])("%s → %s", (input, expected) => {
    expect(normalizeInput(input)).toBe(expected);
  });

  test("Gecko's friendly URL still reveals the full key on focus", () => {
    const engineUrl = yoreToEngineUrl({
      hostname: "alice",
      pubkey: key,
      path: "/docs?q=yore#top",
      zone: "yore.internal",
    });
    const location = fromEngineUrl(engineUrl, ["yore.internal"]);
    expect(location.kind).toBe("yore");
    expect(displayUrl(location)).toBe("yore://alice/docs?q=yore#top");
    expect(canonicalUrl(location)).toBe(`yore://${key}/docs?q=yore#top`);
    // The canonical history URL and the friendly presentation stay separate.
    const current = { ...location, url: canonicalUrl(location) };
    expect(displayUrl(current)).toBe("yore://alice/docs?q=yore#top");
    expect(canonicalUrl(current)).toBe(`yore://${key}/docs?q=yore#top`);
  });

  test("HTTP, local, and blank pages have no alternate identity", () => {
    for (const current of [null, { url: "https://google.com" }, { url: "file:///Home/Site" }]) {
      expect(canonicalUrl(current)).toBe(displayUrl(current));
    }
  });
});
