import { expect, test } from "bun:test";
import { createOpenRequests, openLaunch } from "./open-requests.ts";

function recorder(ending?: () => Promise<void> | null) {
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
      command: () => Promise.resolve(),
    },
    (error) => {
      reported.push(error);
    },
    ending,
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
  void r.requests.push({ kind: "file", value: "/Users/a/one.txt" });
  void r.requests.push({ kind: "url", value: "text:new" });
  void r.requests.push({ kind: "file", value: "/Users/a/two.txt" });
  await settle();
  expect(r.opened).toEqual([]);
  r.requests.ready();
  await settle();
  expect(r.opened).toEqual(["file /Users/a/one.txt", "url text:new", "file /Users/a/two.txt"]);
});

test("a file opened once the app is ready opens at once", async () => {
  const r = recorder();
  r.requests.ready();
  void r.requests.push({ kind: "file", value: "/Users/a/three.txt" });
  await settle();
  expect(r.opened).toEqual(["file /Users/a/three.txt"]);
});

test("an open that fails is reported and the next still opens", async () => {
  const r = recorder();
  r.failOn("/Users/a/bad.txt");
  void r.requests.push({ kind: "file", value: "/Users/a/bad.txt" });
  void r.requests.push({ kind: "file", value: "/Users/a/good.txt" });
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
      command: () => Promise.resolve(),
    },
    () => {},
  );
  requests.ready();
  void requests.push({ kind: "file", value: "/a" });
  void requests.push({ kind: "file", value: "/b" });
  await settle();
  expect(opened).toEqual(["/a"]);
  finish();
  await settle();
  expect(opened).toEqual(["/a", "/b"]);
});

test("a paused queue (a session restarting) keeps what it has not opened for the next session", async () => {
  const r = recorder();
  r.requests.ready();
  void r.requests.push({ kind: "file", value: "/Users/a/one.txt" });
  await settle();
  // The session goes: nothing more runs against it, nothing is dropped.
  r.requests.pause();
  void r.requests.push({ kind: "file", value: "/Users/a/two.txt" });
  void r.requests.push({ kind: "url", value: "text:new" });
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
      command: () => Promise.resolve(),
    },
    () => {},
  );
  requests.ready();
  void requests.push({ kind: "file", value: "/a" });
  void requests.push({ kind: "file", value: "/b" });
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
  void r.requests.push({ kind: "file", value: "/Users/a/one.txt" });
  void r.requests.push({ kind: "file", value: "/Users/a/two.txt" });
  expect(r.requests.ready()).toBe(2);
  await r.requests.idle();
  expect(r.opened).toEqual(["file /Users/a/one.txt", "file /Users/a/two.txt"]);
});

/** Whether `promise` has settled by now. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let isSettled = false;
  void promise.then(() => (isSettled = true));
  await settle();
  return isSettled;
}

test("a request is taken once it has opened, a failed one once it was reported", async () => {
  const r = recorder();
  r.failOn("/bad");
  const waits = r.requests.push({ kind: "file", value: "/bad" });
  expect(await settled(waits)).toBe(false);
  r.requests.ready();
  await waits;
  expect(r.reported).toHaveLength(1);
  await r.requests.push({ kind: "file", value: "/good" });
  expect(r.opened).toEqual(["file /bad", "file /good"]);
  await r.requests.stays();
});

/** An end that runs until it is said to be over. */
function endable() {
  let running: Promise<void> | null = null;
  let over: () => void = () => {};
  return {
    ending: () => running,
    begin() {
      running = new Promise((done) => {
        over = () => {
          running = null;
          done();
        };
      });
    },
    over: () => {
      over();
    },
  };
}

test("what comes while the app is ending waits, and opens when the app stays after all", async () => {
  const end = endable();
  const r = recorder(end.ending);
  r.requests.ready();
  end.begin();
  const file = r.requests.push({ kind: "file", value: "/a" });
  const stays = r.requests.stays();
  expect(await settled(Promise.race([file, stays]))).toBe(false);
  expect(r.opened).toEqual([]);
  end.over();
  await Promise.all([file, stays]);
  expect(r.opened).toEqual(["file /a"]);
});

test("an app that has ended takes nothing: not what came during it, and not what came after", async () => {
  const end = endable();
  const r = recorder(end.ending);
  r.requests.ready();
  end.begin();
  const during = r.requests.push({ kind: "file", value: "/during" });
  await settle();
  r.requests.end();
  end.over();
  const after = r.requests.push({ kind: "file", value: "/after" });
  expect(await settled(Promise.race([during, after, r.requests.stays()]))).toBe(false);
  expect(r.opened).toEqual([]);
  // The launch that waits for them goes on.
  await r.requests.idle();
});

test("an open that the app's end cuts short is neither taken nor reported", async () => {
  let fail: (error: Error) => void = () => {};
  const reported: unknown[] = [];
  const requests = createOpenRequests(
    {
      file: () => new Promise((_done, failed) => (fail = failed)),
      url: () => Promise.resolve(),
      command: () => Promise.resolve(),
    },
    (error) => reported.push(error),
  );
  requests.ready();
  const file = requests.push({ kind: "file", value: "/a" });
  await settle();
  requests.end();
  fail(new Error("the app is gone"));
  expect(await settled(file)).toBe(false);
  expect(reported).toEqual([]);
});

interface LaunchState {
  hasWindow: boolean;
  refused: Promise<unknown> | null;
}

/** A launch with `waiting` documents; `opens` is what opening them does. */
function launch(waiting: number, opens: (state: LaunchState) => void = () => {}) {
  const did: string[] = [];
  const state: LaunchState = { hasWindow: false, refused: null };
  const done = openLaunch(
    {
      ready: () => waiting,
      idle: () => {
        opens(state);
        return Promise.resolve();
      },
    },
    {
      settled: () => state.hasWindow,
      refused: () => state.refused,
      openByItself: () => Promise.resolve(void did.push("by itself")),
      quit: () => Promise.resolve(void did.push("quit")),
      failed: (error) => void did.push(String(error)),
    },
  );
  return { did, state, done };
}

test("a launch opens the app by itself only when nothing it brought opened or was refused", async () => {
  const alone = launch(0);
  await alone.done;
  expect(alone.did).toEqual(["by itself"]);

  const opened = launch(1, (state) => {
    state.hasWindow = true;
  });
  await opened.done;
  expect(opened.did).toEqual([]);

  const nothing = launch(1);
  await nothing.done;
  expect(nothing.did).toEqual(["by itself"]);
});

test("a launch whose document is refused shows no window and ends once that is answered", async () => {
  const answers = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()] as const;
  const refused = launch(1, (state) => {
    state.refused ??= answers[0].promise;
  });
  await refused.done;
  await settle();
  expect(refused.did).toEqual([]);
  // A second one refused meanwhile has a dialog of its own.
  refused.state.refused = Promise.all(answers.map(({ promise }) => promise));
  answers[0].resolve(undefined);
  await settle();
  expect(refused.did).toEqual([]);
  answers[1].resolve(undefined);
  await settle();
  expect(refused.did).toEqual(["quit"]);
});

test("an app that got a window while a refusal waited goes on", async () => {
  const answer = Promise.withResolvers<undefined>();
  const app = launch(1, (state) => {
    state.refused ??= answer.promise;
  });
  await app.done;
  app.state.hasWindow = true;
  answer.resolve(undefined);
  await settle();
  expect(app.did).toEqual([]);
});
