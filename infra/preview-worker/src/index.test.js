import { afterEach, expect, test } from "bun:test";
import worker from "./index.js";

const HOST = "https://previews.example";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Stubs the network: `answers` by address. Returns the addresses asked for. */
function network(answers) {
  const asked = [];
  globalThis.fetch = async (address, init) => {
    asked.push(address);
    expect(init?.redirect ?? "follow").toBe(address.includes("archive.org") ? "manual" : "follow");
    const answer = answers[address];
    return answer ? answer() : new Response("no", { status: 404 });
  };
  return asked;
}

const redirect = (to) => () => new Response(null, { status: 302, headers: { Location: to } });
const page = () => new Response("<p>page</p>", { headers: { "Content-Type": "text/html" } });

function bucket(files) {
  const get = async (key) =>
    key in files ? { body: files[key], httpEtag: '"e"', httpMetadata: {} } : null;
  return { get, head: get };
}
const env = {
  PACKAGES: bucket({ "omnia/3.iso": "disc", "omnia/latest.json": "{}", "xp/disk.img": "part" }),
  PREVIEWS: bucket({ "base/index.html": "<p>desktop</p>" }),
};
const get = (path, init) => worker.fetch(new Request(HOST + path, init), env);

function expectData(response) {
  expect(response.headers.get("Content-Security-Policy")).toBe("sandbox");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("cross-origin");
}

test("what is passed on is never a page of the previews", async () => {
  network({
    "https://archive.org/download/item/a.html": page,
    "https://wine-assembly.berrry.app/a.html": page,
    "https://nix-wasm.cachix.org/nix-cache-info?v=3": page,
  });
  for (const path of [
    "/archive/download/item/a.html",
    "/wine-assembly/a.html",
    "/cachix/1/nix-cache-info",
    "/packages/omnia/3.iso",
    "/packages/omnia/latest.json",
    "/packages/xp/0-4.img",
    "//archive/download/item/a.html",
    "/%61rchive/download/item/a.html",
  ]) {
    const response = await get(path);
    expect([path, response.status]).toEqual([path, 200]);
    expectData(response);
  }
  for (const path of ["/archive/", "/packages/none", "/wine-assembly/none"]) {
    const response = await get(path);
    expect([path, response.status]).toEqual([path, 404]);
    expectData(response);
  }
});

test("a preview itself is a page", async () => {
  const response = await get("/pr-1/");
  expect(await response.text()).toBe("<p>desktop</p>");
  expect(response.headers.get("Content-Security-Policy")).toBeNull();
});

test("an Archive download is followed to its file servers, with its name kept", async () => {
  const start = "https://archive.org/download/item/A%20game%20(v%201)%3F%23.swf";
  const server = "https://dn1.ca.archive.org/0/items/item/a.swf";
  const asked = network({
    [start]: redirect(server),
    [server]: () => new Response("swf", { headers: { "Content-Type": "application/x-swf" } }),
  });
  const response = await get("/archive/download/item/A%20game%20(v%201)%3F%23.swf");
  expect(asked).toEqual([start, server]);
  expect(response.headers.get("Content-Type")).toBe("application/x-swf");
  expect(await response.text()).toBe("swf");
});

test("an Archive download never leads to another host, or to another address", async () => {
  const start = "https://archive.org/download/item/a.swf";
  for (const to of [
    "https://other.example/a.html",
    "http://archive.org/a.html",
    "https://notarchive.org/a.html",
    "https://archive.org.other.example/a.html",
    start,
  ]) {
    const asked = network({ [start]: redirect(to), [to === start ? "" : to]: page });
    const response = await get("/archive/download/item/a.swf");
    expect([to, response.status]).toEqual([to, 404]);
    if (to !== start) expect(asked).toEqual([start]);
  }
  const asked = network({});
  for (const path of [
    "/archive/download/item",
    "/archive/download/item/",
    "/archive/download/%2E%2E%2Fweb/2020/page",
    "/archive/download/item/..%2F..%2Fweb%2Fpage",
    "/archive/img/item/more",
    "/archive/web/page",
  ])
    expect([path, (await get(path)).status]).toEqual([path, 404]);
  expect(asked).toEqual([]);
});

test("a path that was missing is there as soon as it has been pushed", async () => {
  const name = "0123456789abcdfghijklmnpqrsvwxyz.narinfo";
  const pushed = new Map();
  const kept = new Map();
  // Cloudflare's side: an answer is kept for as long as its status is given.
  globalThis.fetch = async (address, { cf }) => {
    expect(cf.cacheTtl).toBeUndefined();
    const answer = kept.get(address) ?? { status: pushed.has(address) ? 200 : 404 };
    const range = Object.keys(cf.cacheTtlByStatus).find((statuses) => {
      const [from, to] = statuses.split("-").map(Number);
      return answer.status >= from && answer.status <= to;
    });
    if (cf.cacheTtlByStatus[range] > 0) kept.set(address, answer);
    return new Response(answer.status === 200 ? "StorePath: …" : "404", answer);
  };
  const missing = await get(`/cachix/1/${name}`);
  expect(missing.status).toBe(404);
  expect(missing.headers.get("Cache-Control")).toBe("no-store");
  pushed.set(`https://nix-wasm.cachix.org/${name}?v=3`, true);
  expect((await get(`/cachix/1/${name}`)).status).toBe(200);
  expect(kept.size).toBe(1);
});

test("no answer but a success is kept, whatever it comes from", async () => {
  const kept = [];
  globalThis.fetch = async (_address, { cf }) => {
    kept.push(cf);
    return new Response("no", { status: 404 });
  };
  for (const path of ["/cachix/1/nix-cache-info", "/wine-assembly/a.exe", "/archive/img/item"])
    await get(path);
  expect(kept).toHaveLength(3);
  for (const { cacheTtl, cacheTtlByStatus } of kept) {
    expect(cacheTtl).toBeUndefined();
    expect(cacheTtlByStatus["200-299"]).toBeGreaterThan(0);
    expect(cacheTtlByStatus["300-599"]).toBe(-1);
  }
});

test("a package file is kept for a year, and what names it only briefly", async () => {
  const asked = [];
  globalThis.fetch = async (address, { cf }) => {
    asked.push([address, cf.cacheTtlByStatus["200-299"]]);
    return new Response("there");
  };
  const kept = async (name) => (await get(`/cachix/1/${name}`)).headers.get("Cache-Control");
  expect(await kept("nar/942973eb.nar.zst")).toBe("public, max-age=31536000, immutable");
  expect(await kept("0123456789abcdfghijklmnpqrsvwxyz.narinfo")).toBe("public, max-age=300");
  expect(await kept("nix-cache-info")).toBe("public, max-age=300");
  expect(asked).toEqual([
    ["https://nix-wasm.cachix.org/nar/942973eb.nar.zst?v=2", 31536000],
    ["https://nix-wasm.cachix.org/0123456789abcdfghijklmnpqrsvwxyz.narinfo?v=3", 300],
    ["https://nix-wasm.cachix.org/nix-cache-info?v=3", 300],
  ]);
});
