import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createRelayAnswers } from "./relay-answers.ts";

class FakeSocket extends EventTarget {
  readyState = 1;
  sent: unknown[][] = [];
  /** Whether what is sent reaches a relay. */
  cable = true;
  send(text: string) {
    const frame = JSON.parse(text) as unknown[];
    this.sent.push(frame);
    if (this.cable && frame[0] === "REQ") this.receive(["EOSE", frame[1]]);
  }
  receive(frame: unknown[]) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
  questions() {
    return this.sent.filter((frame) => frame[0] === "REQ").length;
  }
}

let clock = 0;
let sockets: Record<string, FakeSocket> = {};
const counts: number[] = [];
const answers = createRelayAnswers({
  sockets: () => sockets as unknown as Record<string, WebSocket>,
  changed: () => counts.push(answers.count()),
  now: () => clock,
});
function wait(seconds: number) {
  for (let each = 0; each < seconds; each++) {
    clock += 1000;
    jest.advanceTimersByTime(1000);
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  sockets = {};
  counts.length = 0;
});
afterEach(() => {
  answers.stop();
  jest.useRealTimers();
});

test("a relay that falls silent with its socket still open no longer counts", () => {
  const a = (sockets.a = new FakeSocket());
  const b = (sockets.b = new FakeSocket());
  answers.start();
  expect(answers.count()).toBe(2);
  a.cable = false;
  wait(45);
  expect(answers.count()).toBe(1);
  b.cable = false;
  wait(45);
  expect(answers.count()).toBe(0);
  // Asked again and again: the network is back.
  a.cable = true;
  wait(15);
  expect(answers.count()).toBe(1);
  // Each change was told.
  expect(counts.slice(-3)).toEqual([1, 0, 1]);
});

test("a relay that talks by itself is not asked", () => {
  const a = (sockets.a = new FakeSocket());
  answers.start();
  for (let each = 0; each < 6; each++) {
    wait(20);
    a.receive(["EVENT", "room", {}]);
  }
  expect(a.questions()).toBe(1);
  // What was asked is closed again.
  expect(a.sent.at(-1)?.[0]).toBe("CLOSE");
});

test("a closed socket does not count, and the one that takes its place does", () => {
  const a = (sockets.a = new FakeSocket());
  answers.start();
  a.close();
  expect(answers.count()).toBe(0);
  const next = (sockets.a = new FakeSocket());
  next.readyState = 0;
  wait(5);
  expect(next.questions()).toBe(0);
  next.open();
  expect(answers.count()).toBe(1);
  // The old one has no say any more.
  a.receive(["NOTICE", "late"]);
  a.close();
  expect(answers.count()).toBe(1);
});

test("nothing is watched after stop", () => {
  const a = (sockets.a = new FakeSocket());
  answers.start();
  answers.stop();
  expect(answers.count()).toBe(0);
  const asked = a.questions();
  wait(60);
  a.receive(["NOTICE", "late"]);
  expect(a.questions()).toBe(asked);
  expect(answers.count()).toBe(0);
});
