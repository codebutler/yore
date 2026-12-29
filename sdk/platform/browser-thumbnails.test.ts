import { afterAll, beforeEach, expect, jest, test } from "bun:test";
import { browserThumbnails } from "./browser-thumbnails.ts";
import { bindModuleWorkerFactory, type ModuleWorker } from "./make-worker.ts";
import { DRAWING_LIMIT_MS, DrawingOverrun } from "./thumbnails.ts";

/** A worker that does only what a test tells it to. */
class FakeWorker {
  asked: number[] = [];
  ended = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  postMessage({ id }: { id: number }) {
    this.asked.push(id);
  }
  terminate() {
    this.ended = true;
  }
  say(data: object) {
    this.onmessage?.({ data: { id: this.asked.at(-1), ...data } });
  }
}
let workers: FakeWorker[] = [];
const release = bindModuleWorkerFactory(() => {
  const one = new FakeWorker();
  workers.push(one);
  return one as unknown as ModuleWorker;
});
const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
};
const draw = (untrusted = false) =>
  browserThumbnails
    .render({ kind: "text", bytes: new Blob([]) }, 24, { untrusted })
    .catch((error: unknown) => error);

beforeEach(async () => {
  jest.useFakeTimers();
  // Whatever workers the last test left go.
  for (const untrusted of [false, true]) {
    void draw(untrusted);
    await settle();
  }
  for (const one of workers) one.onerror?.({ message: "over" });
  await settle();
  workers = [];
});
afterAll(async () => {
  jest.useRealTimers();
  await release();
});

test("a drawing that takes too long is ended, and those after it are drawn", async () => {
  const slow = draw();
  const after = draw();
  await settle();
  const [first] = workers;
  expect(first?.asked).toHaveLength(1); // the other one waits
  first?.say({ started: true });
  jest.advanceTimersByTime(DRAWING_LIMIT_MS - 1);
  expect(first?.ended).toBe(false);
  jest.advanceTimersByTime(1);
  expect(await slow).toBeInstanceOf(DrawingOverrun);
  expect(first?.ended).toBe(true);
  const second = workers[1];
  expect(second?.asked).toHaveLength(1);
  second?.say({ started: true });
  second?.say({ pixels: null });
  expect(await after).toBeNull();
  // Its time is over: nothing ends the worker now.
  jest.advanceTimersByTime(DRAWING_LIMIT_MS * 2);
  expect(second?.ended).toBe(false);
});

test("the time a worker takes to start is not the drawing's", async () => {
  const one = draw();
  await settle();
  jest.advanceTimersByTime(DRAWING_LIMIT_MS * 2);
  workers[0]?.say({ started: true });
  workers[0]?.say({ pixels: null });
  expect(await one).toBeNull();
});

test("a worker that dies without a word is given up", async () => {
  const one = draw();
  const after = draw();
  await settle();
  jest.advanceTimersByTime(60_000);
  expect(await one).toEqual(new Error("The thumbnail worker does not answer"));
  expect(workers[0]?.ended).toBe(true);
  workers[1]?.say({ pixels: null });
  expect(await after).toBeNull();
});

test("the user's own files never wait for one that may be made to take long", async () => {
  const theirs = draw(true);
  await settle();
  workers[0]?.say({ started: true });
  const own = draw();
  await settle();
  expect(workers).toHaveLength(2);
  workers[1]?.say({ pixels: null });
  expect(await own).toBeNull();
  jest.advanceTimersByTime(DRAWING_LIMIT_MS);
  expect(await theirs).toBeInstanceOf(DrawingOverrun);
  expect(workers.map((one) => one.ended)).toEqual([true, false]);
});

test("a worker that dies fails what it was drawing, and only that", async () => {
  const one = draw();
  const after = draw();
  await settle();
  workers[0]?.onerror?.({ message: "gone" });
  expect(await one).toEqual(new Error("gone"));
  workers[1]?.say({ error: "no context" });
  expect(await after).toEqual(new Error("no context"));
});
