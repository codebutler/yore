import { describe, expect, test } from "bun:test";
import {
  addressCrumbs,
  addressSuggestions,
  canonicalUrl,
  displayUrl,
  fileAddress,
  normalizeInput,
  sameAddress,
  sourceLanguage,
  viewSourceTarget,
} from "./address.ts";
import { fromEngineUrl, yoreToEngineUrl } from "../../sdk/lib/gecko/url.ts";

const key = "0123456789abcdef".repeat(4);

test("a file's address is of the whole name", () => {
  expect(fileAddress("/Home/My Page.html")).toBe("file:///Home/My Page.html");
  expect(fileAddress("/Home/a#b/50%?.html")).toBe("file:///Home/a%23b/50%25%3F.html");
});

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
    ["view-source:example.com", "view-source:https://example.com"],
    ["view-source:alice", "view-source:yore://alice/"],
    ["VIEW-SOURCE:/Home/a.html", "view-source:file:///Home/a.html"],
    ["view-source:", "view-source:"],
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

  test("a view-source address names the address it shows", () => {
    expect(viewSourceTarget("view-source:https://example.com/")).toBe("https://example.com/");
    expect(viewSourceTarget("view-source:")).toBeNull();
    expect(viewSourceTarget("view-source:view-source:https://example.com/")).toBeNull();
    expect(viewSourceTarget("https://example.com/")).toBeNull();
  });

  test.each([
    ["https://example.com/", "html"],
    ["yore://alice/index.html?x=1", "html"],
    ["file:///Home/data.json", "json"],
    ["https://example.com/app.js#top", "typescript"],
    ["yore://alice/README.md", "markdown"],
  ] as const)("the source of %s is coloured as %s", (url, language) => {
    expect(sourceLanguage(url)).toBe(language);
  });

  test("addresses that differ only in spelling are the same", () => {
    expect(sameAddress("https://a.test", "https://a.test/")).toBe(true);
    expect(sameAddress("HTTPS://A.test/x", "https://a.test/x")).toBe(true);
    expect(sameAddress("https://a.test/x", "https://a.test/y")).toBe(false);
    expect(sameAddress("not a url", "https://a.test/")).toBe(false);
  });
});

describe("address crumbs", () => {
  test("a web address is its origin, then each part of its path", () => {
    expect(addressCrumbs("https://example.test/docs/guide.html?x=1#top")).toEqual([
      { label: "https://example.test", address: "https://example.test/", pinned: true },
      { label: "docs", address: "https://example.test/docs/", joined: false },
      {
        label: "guide.html?x=1#top",
        address: "https://example.test/docs/guide.html?x=1#top",
        joined: false,
      },
    ]);
  });

  test("a YoreNet address keeps its friendly host", () => {
    expect(addressCrumbs("yore://neighbors/eric/Shared/")).toEqual([
      { label: "yore://neighbors", address: "yore://neighbors/", pinned: true },
      { label: "eric", address: "yore://neighbors/eric/", joined: false },
      { label: "Shared", address: "yore://neighbors/eric/Shared/", joined: false },
    ]);
    expect(addressCrumbs("yore://alice/")).toEqual([
      { label: "yore://alice", address: "yore://alice/", pinned: true },
    ]);
  });

  test("a crumb reads its part decoded", () => {
    expect(addressCrumbs("file:///System/Web/Welcome%20to%20YoreNet.html").at(-1)).toEqual({
      label: "Welcome to YoreNet.html",
      address: "file:///System/Web/Welcome%20to%20YoreNet.html",
      joined: false,
    });
  });

  test("a decoded crumb never fakes structure or hides text", () => {
    const crumbs = addressCrumbs("https://evil.test/bank.test%2Flogin%3Fx%23y%E2%80%AEtxt");
    expect(crumbs.at(-1)?.label).toBe("bank.test%2Flogin%3Fx%23y%E2%80%AEtxt");
    expect(crumbs[0]).toEqual({
      label: "https://evil.test",
      address: "https://evil.test/",
      pinned: true,
    });
  });

  test("userinfo before the host is not shown as the host", () => {
    expect(addressCrumbs("https://bank.test@evil.test/login")[0]?.label).toBe("https://evil.test");
    expect(addressCrumbs("https://a@bank.test@evil.test/")[0]?.label).toBe("https://evil.test");
    expect(addressCrumbs("https://evil.test\\bank.test/")[0]?.label).toBe("https://evil.test");
  });

  test("a file address reads like a path", () => {
    expect(addressCrumbs("file:///Home/Site/index.html")).toEqual([
      { label: "file:///", address: "file:///", pinned: true },
      { label: "Home", address: "file:///Home/", joined: true },
      { label: "Site", address: "file:///Home/Site/", joined: false },
      { label: "index.html", address: "file:///Home/Site/index.html", joined: false },
    ]);
  });

  test("a query on the origin is its own crumb; odd addresses are one crumb", () => {
    expect(addressCrumbs("https://example.test?q=a")).toEqual([
      { label: "https://example.test", address: "https://example.test/", pinned: true },
      { label: "?q=a", address: "https://example.test/?q=a" },
    ]);
    expect(addressCrumbs("view-source:https://a.test/")).toEqual([
      { label: "view-source:https://a.test/" },
    ]);
    expect(addressCrumbs("")).toEqual([]);
  });
});

describe("address suggestions", () => {
  const bookmarks = [{ url: "https://example.test/", title: "Example" }];
  test("bookmarks come first, then pages visited, each once", () => {
    expect(
      addressSuggestions("exa", bookmarks, ["https://example.test/", "https://example.test/a"]),
    ).toEqual([
      {
        address: "https://example.test/",
        label: "Example",
        detail: "https://example.test/",
        icon: "bookmark",
      },
      { address: "https://example.test/a", label: "https://example.test/a", icon: "clock" },
    ]);
  });
  test("nothing typed suggests nothing", () => {
    expect(addressSuggestions("  ", bookmarks, ["https://example.test/"])).toEqual([]);
  });
});
