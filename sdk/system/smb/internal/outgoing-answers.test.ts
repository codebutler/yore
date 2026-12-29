import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { OutgoingAnswers, PIECE_BYTES, UNTAKEN_LIMIT_MS } from "./outgoing-answers.ts";

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

/** A visitor who takes a piece only when `take` is called. */
function visitor() {
  const seen = { pieces: [] as Uint8Array[], givenUp: 0 };
  const under: (() => void)[] = [];
  const answers = new OutgoingAnswers({
    write(piece, taken) {
      seen.pieces.push(piece);
      under.push(taken);
    },
    onGivenUp: () => void seen.givenUp++,
  });
  return { answers, seen, take: () => under.shift()?.() };
}

test("one who takes nothing more is given up after the limit, and what waits is let go", () => {
  const { answers, seen, take } = visitor();
  let taken = 0;
  for (let i = 0; i < 3; i++) answers.send(new Uint8Array(5), () => void taken++);
  jest.advanceTimersByTime(UNTAKEN_LIMIT_MS - 1);
  expect(seen.givenUp).toBe(0);
  jest.advanceTimersByTime(1);
  expect(seen.givenUp).toBe(1);

  // Neither what comes late nor a new answer starts it again.
  take();
  answers.send(new Uint8Array(5), () => void taken++);
  jest.advanceTimersByTime(UNTAKEN_LIMIT_MS * 2);
  expect({ taken, pieces: seen.pieces.length, givenUp: seen.givenUp }).toEqual({
    taken: 0,
    pieces: 1,
    givenUp: 1,
  });
});

test("a slow one who goes on taking a long answer is never given up", () => {
  const { answers, seen, take } = visitor();
  const bytes = Uint8Array.from({ length: PIECE_BYTES * 5 + 7 }, (_, i) => i % 251);
  let taken = 0;
  answers.send(bytes, () => void taken++);
  for (let i = 0; i < 6; i++) {
    expect(taken).toBe(0);
    jest.advanceTimersByTime(UNTAKEN_LIMIT_MS - 1);
    take();
  }
  expect({ taken, givenUp: seen.givenUp }).toEqual({ taken: 1, givenUp: 0 });
  expect(Buffer.concat(seen.pieces).equals(bytes)).toBe(true);
});

test("one for whom nothing waits may be quiet for as long as they like", () => {
  const { answers, seen, take } = visitor();
  jest.advanceTimersByTime(UNTAKEN_LIMIT_MS * 10);
  answers.send(new Uint8Array(5), () => {});
  take();
  jest.advanceTimersByTime(UNTAKEN_LIMIT_MS * 10);
  expect(seen.givenUp).toBe(0);

  // The time runs from the answer, not from what came before it.
  answers.send(new Uint8Array(5), () => {});
  jest.advanceTimersByTime(UNTAKEN_LIMIT_MS - 1);
  expect(seen.givenUp).toBe(0);
  jest.advanceTimersByTime(1);
  expect(seen.givenUp).toBe(1);
});

test("answers go out in order, those that are asked for meanwhile too", () => {
  const { answers, seen, take } = visitor();
  answers.send(Uint8Array.of(1), () => {
    answers.send(Uint8Array.of(3), () => {});
  });
  answers.send(Uint8Array.of(2), () => {});
  for (let i = 0; i < 3; i++) take();
  expect(seen.pieces.map((piece) => piece[0])).toEqual([1, 2, 3]);

  // Nothing waited, and the next is asked for as the last one goes out.
  answers.send(Uint8Array.of(4), () => {
    answers.send(Uint8Array.of(5), () => {});
  });
  take();
  take();
  expect(seen.pieces.map((piece) => piece[0])).toEqual([1, 2, 3, 4, 5]);
});

test("what waits is all handed on before a connection is closed", () => {
  const { answers, seen } = visitor();
  const long = Uint8Array.from({ length: PIECE_BYTES + 3 }, (_, i) => i % 251);
  answers.send(long, () => {});
  answers.send(Uint8Array.of(9), () => {});
  answers.finish();
  expect(Buffer.concat(seen.pieces).equals(Buffer.concat([long, Uint8Array.of(9)]))).toBe(true);
  jest.advanceTimersByTime(UNTAKEN_LIMIT_MS);
  expect(seen.givenUp).toBe(0);
});
