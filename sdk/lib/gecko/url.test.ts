import { describe, expect, test } from "bun:test";
import {
  LOCAL_FILE_HOST,
  parseDisplayUrl,
  yoreToEngineUrl,
  fileToEngineUrl,
  toEngineUrl,
  fromEngineUrl,
  isYoreSite,
} from "./url.ts";

const KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const A = KEY.slice(0, 32);
const B = KEY.slice(32);
const ZONE = "yore.internal";

describe("parseDisplayUrl", () => {
  test("yore:// splits host and path", () => {
    expect(parseDisplayUrl("yore://Alice/blog/hi")).toEqual({
      kind: "yore",
      hostname: "alice",
      path: "/blog/hi",
    });
    expect(parseDisplayUrl("yore://bob")).toEqual({
      kind: "yore",
      hostname: "bob",
      path: "/",
    });
  });

  test("file:// → absolute VFS path", () => {
    expect(parseDisplayUrl("file:///Home/Sites/index.md")).toEqual({
      kind: "file",
      path: "/Home/Sites/index.md",
    });
    expect(parseDisplayUrl("file:///")).toEqual({ kind: "file", path: "/" });
  });

  test("http(s) identity", () => {
    expect(parseDisplayUrl("https://example.com/x")).toEqual({
      kind: "http",
      url: "https://example.com/x",
    });
  });
});

describe("yoreToEngineUrl / fileToEngineUrl", () => {
  test("yore → split-key host under zone", () => {
    expect(yoreToEngineUrl({ hostname: "Buttercup", pubkey: KEY, path: "/hi", zone: ZONE })).toBe(
      `http://buttercup-${A}.${B}.${ZONE}/hi`,
    );
  });

  test("yore with empty name falls back to .pk form", () => {
    expect(yoreToEngineUrl({ hostname: "!!!", pubkey: KEY, path: "/", zone: ZONE })).toBe(
      `http://${A}.${B}.pk.${ZONE}/`,
    );
  });

  test("file → local.<zone>", () => {
    expect(fileToEngineUrl({ path: "/Home/x.md", zone: ZONE })).toBe(
      `http://${LOCAL_FILE_HOST}.${ZONE}/Home/x.md`,
    );
  });
});

describe("toEngineUrl / fromEngineUrl round-trip", () => {
  test("yore round-trip", () => {
    const engine = toEngineUrl("yore://Buttercup/posts/1", { zone: ZONE, pubkey: KEY });
    expect(engine).toBe(`http://buttercup-${A}.${B}.${ZONE}/posts/1`);
    const back = fromEngineUrl(engine, [ZONE]);
    expect(back).toEqual({
      kind: "yore",
      url: "yore://buttercup/posts/1",
      hostname: "buttercup",
      path: "/posts/1",
      pubkey: KEY,
    });
  });

  test("file round-trip", () => {
    const engine = toEngineUrl("file:///Home/Sites/index.html", { zone: ZONE });
    expect(engine).toBe(`http://local.${ZONE}/Home/Sites/index.html`);
    const back = fromEngineUrl(engine, [ZONE]);
    expect(back).toEqual({
      kind: "file",
      url: "file:///Home/Sites/index.html",
      path: "/Home/Sites/index.html",
    });
  });

  test("a page of the user's own site is a file as well", () => {
    expect(fromEngineUrl(`http://site.${ZONE}/Home/Sites/index.html?a=1`, [ZONE])).toEqual({
      kind: "file",
      url: "file:///Home/Sites/index.html?a=1",
      path: "/Home/Sites/index.html?a=1",
    });
  });

  test("https identity both ways", () => {
    const u = "https://example.com/a?b=1";
    expect(toEngineUrl(u, { zone: ZONE })).toBe(u);
    expect(fromEngineUrl(u, [ZONE])).toEqual({ kind: "http", url: u });
  });

  test("unknown zone host stays http", () => {
    expect(fromEngineUrl("http://other.example/x", [ZONE])).toEqual({
      kind: "http",
      url: "http://other.example/x",
    });
  });
});

test("a visit to a YoreNet site is told from any other connection", () => {
  const zones = ["yore.internal"];
  const a = "a".repeat(32);
  const b = "b".repeat(32);
  for (const host of [`friend-${a}.${b}.yore.internal`, `${a}.${b}.pk.yore.internal`]) {
    expect(isYoreSite(host, 80, zones)).toBe(true);
    expect(isYoreSite(host, 443, zones)).toBe(true);
    expect(isYoreSite(host, 8080, zones)).toBe(false);
  }
  for (const host of [
    "example.com",
    `friend-${a}.${b}.example.com`,
    "local.yore.internal",
    "site.yore.internal",
    "yore.internal",
    "10.0.2.1",
    "fdcb:0:9:2:ffee:ddcc:bbaa:9988",
    "localhost",
    "",
  ])
    expect([host, isYoreSite(host, 80, zones)]).toEqual([host, false]);
});
