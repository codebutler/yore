import { expect, test } from "bun:test";
import { readWebAsset } from "./web-asset.ts";

const NAMES: Readonly<Record<string, string>> = {
  "out.test": "93.184.216.34",
  "router.test": "192.168.1.1",
};

function site() {
  const sent: string[] = [];
  const endless = { parts: 0, ended: false };
  const read = (url: string) =>
    readWebAsset(
      url,
      undefined,
      (host) => Promise.resolve([NAMES[host] ?? host]),
      (at) => {
        sent.push(at.href);
        if (at.pathname === "/moved")
          return Promise.resolve(Response.redirect("http://router.test/apply", 302));
        if (at.pathname === "/none") return Promise.resolve(new Response("", { status: 404 }));
        if (at.pathname === "/endless")
          return Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                pull(to) {
                  endless.parts += 1;
                  to.enqueue(new Uint8Array(8 * 1024 * 1024));
                },
                cancel() {
                  endless.ended = true;
                },
              }),
            ),
          );
        return Promise.resolve(new Response(new Uint8Array([1, 2, 3])));
      },
    ).then(
      (bytes) => [...bytes].join(),
      (error: unknown) => String(error),
    );
  return { sent, endless, read };
}

test("a picture on the web is read", async () => {
  const { read } = site();
  expect(await read("https://out.test/a.png")).toBe("1,2,3");
  expect(await read("https://out.test/none")).toContain("HTTP 404");
});

test("no address of a picture reaches this computer or its network", async () => {
  const { read, sent } = site();
  for (const url of [
    "http://192.168.1.1/apply?dns=1",
    "http://127.0.0.1:631/",
    "https://[::1]/a.png",
    "http://router.test/apply",
  ])
    expect(await read(url)).toContain("this computer or its network");
  expect(sent).toEqual([]);
  expect(await read("https://out.test/moved")).toContain("this computer or its network");
  expect(sent).toEqual(["https://out.test/moved"]);
});

test("an address that never stops sending is left", async () => {
  const { read, endless } = site();
  expect(await read("https://out.test/endless")).toContain("larger than");
  expect(endless.ended).toBe(true);
  expect(endless.parts).toBeLessThan(12);
});
