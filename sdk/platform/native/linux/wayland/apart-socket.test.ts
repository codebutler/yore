import { expect, test } from "bun:test";
import { waylandEvents, waylandMessage } from "./apart-socket.ts";

test("a request has its size, its texts end in a zero and fill whole words", () => {
  const bytes = waylandMessage(5, 2, ["abcd"]);
  expect([...bytes]).toEqual([5, 0, 0, 0, 2, 0, 20, 0, 5, 0, 0, 0, 97, 98, 99, 100, 0, 0, 0, 0]);
});

test("events come one after another, and the start of the next one waits", () => {
  const [one, two] = [waylandMessage(2, 0, [7, "wl_seat", 9]), waylandMessage(3, 1, [4])];
  const all = new Uint8Array([...one, ...two]);
  const { events, rest } = waylandEvents(all.subarray(0, all.length - 1));
  expect(events.map(({ object, opcode }) => [object, opcode])).toEqual([[2, 0]]);
  expect(events[0]?.body.getUint32(0, true)).toBe(7);
  expect(rest.length).toBe(two.length - 1);
});
