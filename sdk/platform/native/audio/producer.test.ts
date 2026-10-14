import { expect, test } from "bun:test";
import { PcmProducer } from "./producer.ts";

function fixture() {
  const events: string[] = [];
  let time = 0,
    queued = 10;
  const producer = new PcmProducer(
    {
      queuedFrames: () => queued,
      flush: () => {
        events.push("flush");
      },
      close: () => {
        events.push("close");
      },
    },
    () => {
      events.push("detach");
    },
    () => time,
  );
  return {
    producer,
    events,
    advance: (ms: number) => {
      time += ms;
    },
    drain: (frames = 0) => {
      queued = frames;
    },
  };
}

test("producer flushes once and closes only after EOF, drain and a full device quantum", () => {
  const f = fixture();
  f.drain();
  expect(f.producer.pump()).toBe(false);
  f.advance(1000);
  expect(f.producer.pump()).toBe(false);
  f.producer.finish();
  f.producer.finish();
  expect(f.events).toEqual(["flush"]);
  expect(f.producer.pump()).toBe(false);
  f.advance(99);
  expect(f.producer.pump()).toBe(false);
  f.advance(1);
  expect(f.producer.pump()).toBe(true);
  expect(f.events).toEqual(["flush", "detach", "close"]);
  expect(f.producer.pump()).toBe(false);
  f.producer.close();
  expect(f.events).toHaveLength(3);
});

test("queued input resets the presentation grace period", () => {
  const f = fixture();
  f.producer.finish();
  f.advance(1000);
  expect(f.producer.pump()).toBe(false);
  f.drain();
  expect(f.producer.pump()).toBe(false);
  f.advance(99);
  f.drain(1);
  expect(f.producer.pump()).toBe(false);
  f.drain();
  f.advance(1);
  expect(f.producer.pump()).toBe(false);
  f.advance(100);
  expect(f.producer.pump()).toBe(true);
});

for (const stage of ["writing", "queued", "drained"] as const) {
  test(`cancellation while ${stage} detaches before closing and never completes`, () => {
    const f = fixture();
    if (stage !== "writing") f.producer.finish();
    if (stage === "drained") {
      f.drain();
      f.producer.pump();
    }
    f.producer.close();
    f.producer.close();
    f.producer.finish();
    f.advance(1000);
    expect(f.producer.pump()).toBe(false);
    expect(f.events).toEqual(
      stage === "writing" ? ["detach", "close"] : ["flush", "detach", "close"],
    );
  });
}

test("a failed close cannot complete or close the same owner twice", () => {
  const failure = new Error("device lost");
  let closes = 0,
    time = 0;
  const producer = new PcmProducer(
    {
      queuedFrames: () => 0,
      flush() {},
      close() {
        closes++;
        throw failure;
      },
    },
    () => {},
    () => time,
  );
  producer.finish();
  producer.pump();
  time = 100;
  expect(() => producer.pump()).toThrow(failure);
  expect(producer.pump()).toBe(false);
  producer.close();
  expect(closes).toBe(1);
});

test("cancellation attempts both cleanup steps and preserves both failures", () => {
  const detach = new Error("detach failed"),
    close = new Error("close failed");
  const producer = new PcmProducer(
    {
      queuedFrames: () => 0,
      flush() {},
      close() {
        throw close;
      },
    },
    () => {
      throw detach;
    },
  );
  try {
    producer.close();
    throw new Error("expected failure");
  } catch (error) {
    expect((error as AggregateError).errors).toEqual([detach, close]);
  }
  producer.close();
  expect(producer.pump()).toBe(false);
});
