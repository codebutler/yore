import { expect, test } from "bun:test";
import { createOpenRequests } from "./open-requests.ts";

function recorder() {
  const opened: string[] = [];
  const reported: unknown[] = [];
  let fail = "";
  const requests = createOpenRequests(
    {
      file(path) {
        opened.push("file " + path);
        return path === fail ? Promise.reject(new Error("unreadable " + path)) : Promise.resolve();
      },
      url(url) {
        opened.push("url " + url);
        return Promise.resolve();
      },
    },
    (error) => {
      reported.push(error);
    },
  );
  return {
    requests,
    opened,
    reported,
    failOn(path: string) {
      fail = path;
    },
  };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

test("files opened before the app is ready wait for it, then open in order", async () => {
  const r = recorder();
  r.requests.push({ kind: "file", value: "/Users/a/one.txt" });
  r.requests.push({ kind: "url", value: "text:new" });
  r.requests.push({ kind: "file", value: "/Users/a/two.txt" });
  await settle();
  expect(r.opened).toEqual([]);
  r.requests.ready();
  await settle();
  expect(r.opened).toEqual(["file /Users/a/one.txt", "url text:new", "file /Users/a/two.txt"]);
});

test("a file opened once the app is ready opens at once", async () => {
  const r = recorder();
  r.requests.ready();
  r.requests.push({ kind: "file", value: "/Users/a/three.txt" });
  await settle();
  expect(r.opened).toEqual(["file /Users/a/three.txt"]);
});

test("an open that fails is reported and the next still opens", async () => {
  const r = recorder();
  r.failOn("/Users/a/bad.txt");
  r.requests.push({ kind: "file", value: "/Users/a/bad.txt" });
  r.requests.push({ kind: "file", value: "/Users/a/good.txt" });
  r.requests.ready();
  await settle();
  await settle();
  expect(r.opened).toEqual(["file /Users/a/bad.txt", "file /Users/a/good.txt"]);
  expect(r.reported).toHaveLength(1);
  expect(String(r.reported[0])).toContain("unreadable /Users/a/bad.txt");
});

test("opens run one at a time: the second waits for the first to settle", async () => {
  const opened: string[] = [];
  let finish: () => void = () => {};
  const requests = createOpenRequests(
    {
      file(path) {
        opened.push(path);
        return path === "/a" ? new Promise<void>((done) => (finish = done)) : Promise.resolve();
      },
      url: () => Promise.resolve(),
    },
    () => {},
  );
  requests.ready();
  requests.push({ kind: "file", value: "/a" });
  requests.push({ kind: "file", value: "/b" });
  await settle();
  expect(opened).toEqual(["/a"]);
  finish();
  await settle();
  expect(opened).toEqual(["/a", "/b"]);
});

test("a paused queue (a session restarting) keeps what it has not opened for the next session", async () => {
  const r = recorder();
  r.requests.ready();
  r.requests.push({ kind: "file", value: "/Users/a/one.txt" });
  await settle();
  // The session goes: nothing more runs against it, nothing is dropped.
  r.requests.pause();
  r.requests.push({ kind: "file", value: "/Users/a/two.txt" });
  r.requests.push({ kind: "url", value: "text:new" });
  await settle();
  expect(r.opened).toEqual(["file /Users/a/one.txt"]);
  // The new session is ready: they open there, in order.
  r.requests.ready();
  await settle();
  expect(r.opened).toEqual(["file /Users/a/one.txt", "file /Users/a/two.txt", "url text:new"]);
});

test("pausing while an open runs stops the queue after it", async () => {
  const opened: string[] = [];
  let finish: () => void = () => {};
  const requests = createOpenRequests(
    {
      file(path) {
        opened.push(path);
        return path === "/a" ? new Promise<void>((done) => (finish = done)) : Promise.resolve();
      },
      url: () => Promise.resolve(),
    },
    () => {},
  );
  requests.ready();
  requests.push({ kind: "file", value: "/a" });
  requests.push({ kind: "file", value: "/b" });
  await settle();
  requests.pause();
  finish();
  await settle();
  expect(opened).toEqual(["/a"]);
  requests.ready();
  await settle();
  expect(opened).toEqual(["/a", "/b"]);
});

test("ready says how many requests waited for it, and idle settles once they have opened", async () => {
  const r = recorder();
  // Nothing came with the launch: the app opens as it does by itself.
  expect(r.requests.ready()).toBe(0);
  await r.requests.idle();
  r.requests.pause();
  // A document came with it (a double-click launched the app).
  r.requests.push({ kind: "file", value: "/Users/a/one.txt" });
  r.requests.push({ kind: "file", value: "/Users/a/two.txt" });
  expect(r.requests.ready()).toBe(2);
  await r.requests.idle();
  expect(r.opened).toEqual(["file /Users/a/one.txt", "file /Users/a/two.txt"]);
});
