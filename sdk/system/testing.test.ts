import { fixturePromise } from "../std/testing/promise.ts";
import { afterEach, expect, test } from "bun:test";
import {
  setTestingHost,
  currentTest,
  runInTest,
  type FormDriver,
  type FrameData,
  type SnapshotComparison,
  type TestingContext,
} from "./testing/internal/host.ts";
import { Fake, Snapshot, TestRun } from "./testing.ts";

afterEach(() => {
  setTestingHost(null);
});

test("without a runner, TestRun and Fake abort with NO_TEST", async () => {
  setTestingHost(null);
  expect(() => currentTest()).toThrow(/only inside a running test/);
  expect(() => Fake.files).toThrow(/only inside a running test/);
  {
    expect(TestRun.start()).rejects.toThrow(/only inside a running test/);
    await Promise.resolve();
  }
  expect(() => currentTest()).toThrow(expect.objectContaining({ code: "NO_TEST" }));
});

test("Fake.files reads and writes the active test's files", () => {
  const files = new Map<string, string>();
  const cx = {
    fakes: {
      files: {
        read: (p: string) => files.get(p) ?? null,
        write: (p: string, t: string) => void files.set(p, t),
        exists: (p: string) => files.has(p),
        list: () => [...files.keys()],
      },
    },
  } as unknown as TestingContext;
  setTestingHost(() => cx);
  Fake.files.write("/Home/a.txt", "hi");
  expect(Fake.files.read("/Home/a.txt")).toBe("hi");
  expect(() => Fake.files.read("/Home/b.txt")).toThrow(/NOT_FOUND|There is no/);
  // The same handle object for the same context (identity for the bindings).
  expect(Fake.files).toBe(Fake.files);
});

test("Fake.http.respond takes (url, body) or (url, status, body)", () => {
  const stubs: [string, string, number | undefined][] = [];
  const cx = {
    fakes: {
      http: {
        respond: (url: string, body: string, status?: number) =>
          void stubs.push([url, body, status]),
        requests: () => [],
      },
    },
  } as unknown as TestingContext;
  setTestingHost(() => cx);
  Fake.http.respond("https://a/", "hello");
  Fake.http.respond("https://b/", 404, "Not found");
  expect(stubs).toEqual([
    ["https://a/", "hello", undefined],
    ["https://b/", "Not found", 404],
  ]);
  expect(() => {
    Fake.http.respond("https://c/", "x", "y");
  }).toThrow(/status comes before the body/);
  expect(() => {
    Fake.http.respond("https://c/", 500);
  }).toThrow(/needs the body/);
});

test("one form driver is one TestWindow; TestRun.start answers it", async () => {
  const driver = { name: "Form1" } as unknown as FormDriver;
  driver.open = () => fixturePromise(() => driver);
  const cx = {
    start: () => fixturePromise(() => driver),
    open: () => fixturePromise(() => driver),
  } as unknown as TestingContext;
  setTestingHost(() => cx);
  const form = await TestRun.start();
  expect(await TestRun.start()).toBe(form);
  expect(form.name).toBe("Form1");
  expect(form.app).toBe(form.app);
  expect(await form.app.open("Form1")).toBe(form);
});

test("runInTest scopes the test to the call: every member reads it before its first await", async () => {
  const driver = { name: "Form1" } as unknown as FormDriver;
  const cx = {
    start: () => fixturePromise(() => driver),
    open: () => fixturePromise(() => driver),
  } as unknown as TestingContext;
  setTestingHost(null);
  const started = runInTest(cx, () => TestRun.start());
  // The scope ended when the call returned, before its promise settled.
  expect(() => currentTest()).toThrow(expect.objectContaining({ code: "NO_TEST" }));
  expect((await started).name).toBe("Form1");
  const opened = runInTest(cx, () => TestRun.open("Form1"));
  expect((await opened).name).toBe("Form1");
});

test("Snapshot.of reads the test when called; matches uses that test, and says why it differs", async () => {
  const frame = { commands: [], width: 4, height: 3 } as unknown as FrameData;
  const whole = { commands: [], width: 8, height: 6 } as unknown as FrameData;
  const driver = {
    name: "Form1",
    paint: () => fixturePromise(() => frame),
    snapshot: () => fixturePromise(() => whole),
  } as unknown as FormDriver;
  const asked: [FrameData, string][] = [];
  let answer: SnapshotComparison = {
    status: "new",
    differing: 0,
    width: 4,
    height: 3,
    expected: null,
  };
  const cx = {
    start: () => fixturePromise(() => driver),
    open: () => fixturePromise(() => driver),
    snapshot: (f: FrameData, name: string) => {
      return fixturePromise(() => {
        asked.push([f, name]);
        return answer;
      });
    },
  } as unknown as TestingContext;
  const form = await runInTest(cx, () => TestRun.start());
  const painted = await form.paint("canvas1");
  // Outside any test: NO_TEST.
  expect(() => Snapshot.of(painted)).toThrow(expect.objectContaining({ code: "NO_TEST" }));
  const ofFrame = runInTest(cx, () => Snapshot.of(painted));
  const ofForm = runInTest(cx, () => Snapshot.of(form));
  // The scope is gone; the matches still reach their test.
  await ofFrame.matches("board");
  await ofForm.matches("form");
  expect(asked).toEqual([
    [frame, "board"],
    [whole, "form"],
  ]);
  answer = {
    status: "different",
    differing: 1,
    width: 4,
    height: 3,
    expected: { width: 4, height: 3 },
  };
  {
    expect(ofFrame.matches("board")).rejects.toThrow(
      'Snapshot "board" differs (1 pixel) — review it in the Tests panel.',
    );
    await Promise.resolve();
  }
  answer = { ...answer, differing: 0, expected: { width: 5, height: 3 } };
  {
    expect(ofFrame.matches("board")).rejects.toThrow(
      'Snapshot "board" is 4×3, expected 5×3 — review it in the Tests panel.',
    );
    await Promise.resolve();
  }
});
