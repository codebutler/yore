import { beforeEach, expect, test } from "bun:test";
import { guardedFetch } from "./guarded-fetch.ts";

const NAMES: Readonly<Record<string, readonly string[]>> = {
  "out.test": ["93.184.216.34"],
  "other.test": ["2606:4700::1111"],
  "router.test": ["192.168.1.1"],
  "both.test": ["93.184.216.34", "127.0.0.1"],
};
const REDIRECTS: Readonly<Record<string, string>> = {
  "/in": "http://router.test/admin",
  "/across": "http://other.test/",
  "/loop": "/loop",
};
let sent: {
  url: string;
  method: string;
  host: string | null;
  auth: string | null;
  body: unknown;
}[];
let asked: number;
beforeEach(() => {
  sent = [];
  asked = 0;
});

function send(url: URL, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  sent.push({
    url: url.href,
    method: init.method ?? "GET",
    host: headers.get("host"),
    auth: headers.get("authorization"),
    body: init.body,
  });
  const location = REDIRECTS[url.pathname];
  return Promise.resolve(
    location
      ? new Response(null, { status: 302, headers: { location } })
      : new Response("here", { status: 200 }),
  );
}
const go = (url: string, allow: boolean, init: RequestInit = {}) =>
  guardedFetch(
    url,
    init,
    () => {
      asked += 1;
      return allow ? Promise.resolve() : Promise.reject(new Error("not allowed"));
    },
    (host) => Promise.resolve(NAMES[host] ?? [host]),
    send,
  ).then(
    (response) => response.url,
    (error: unknown) => String(error),
  );

test("the Internet is not asked about; what is near is, before anything is sent", async () => {
  expect(await go("https://out.test/a", false)).toBe("https://out.test/a");
  expect(asked).toBe(0);
  for (const url of [
    "http://router.test/",
    "http://127.0.0.1:631/",
    "https://[::1]/",
    "http://both.test/",
  ])
    expect(await go(url, false)).toContain("not allowed");
  expect(asked).toBe(4);
  expect(sent.length).toBe(1);
  expect(await go("http://router.test/", true)).toBe("http://router.test/");
});

test("a redirect into the local network is asked about too", async () => {
  expect(await go("http://out.test/in", false)).toContain("not allowed");
  expect(sent.map((each) => each.url)).toEqual(["http://93.184.216.34/in"]);
  expect(await go("http://out.test/loop", false)).toContain("Too many redirects");
});

test("plain http goes to the address that was looked at, by its name", async () => {
  await go("http://out.test:8080/", false);
  expect(sent).toEqual([
    {
      url: "http://93.184.216.34:8080/",
      method: "GET",
      host: "out.test:8080",
      auth: null,
      body: undefined,
    },
  ]);
});

test("another site gets neither the password nor the form", async () => {
  const init = { method: "POST", body: "hi", headers: { authorization: "secret" } };
  expect(await go("http://out.test/across", false, init)).toBe("http://other.test/");
  expect(sent.map(({ method, auth, body }) => [method, auth, body])).toEqual([
    ["POST", "secret", "hi"],
    ["GET", null, undefined],
  ]);
});

test("a request goes to the web and nowhere else", async () => {
  expect(await go("file:///etc/passwd", true)).toContain("file:");
  expect(sent).toEqual([]);
});
