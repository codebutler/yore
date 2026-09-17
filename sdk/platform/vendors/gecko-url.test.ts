import { expect, test } from "bun:test";
import { fromEngineUrl, toEngineUrl } from "./gecko-url.ts";

test("platform Gecko URL policy round-trips yore URLs", () => {
  const pubkey = "a".repeat(64);
  const engineUrl = toEngineUrl("yore://Alice/docs/index.html", {
    zone: "yore.internal",
    pubkey,
  });
  expect(fromEngineUrl(engineUrl, ["yore.internal"])).toEqual({
    kind: "yore",
    url: "yore://alice/docs/index.html",
    hostname: "alice",
    path: "/docs/index.html",
    pubkey,
  });
});

test("platform Gecko URL policy keeps file gateway paths", () => {
  const engineUrl = toEngineUrl("file:///Home/Read Me", { zone: "yore.internal" });
  expect(fromEngineUrl(engineUrl, ["yore.internal"])).toEqual({
    kind: "file",
    url: "file:///Home/Read%20Me",
    path: "/Home/Read%20Me",
  });
});
