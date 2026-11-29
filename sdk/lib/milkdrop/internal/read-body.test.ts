import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readBody, type BodyProgress } from "./read-body.ts";

function response(chunks: Uint8Array[], headers: Record<string, string> = {}): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(stream, { headers });
}

const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5]), new Uint8Array([6])];
const all = new Uint8Array([1, 2, 3, 4, 5, 6]);

test("the body arrives whole, with progress after every chunk against its length", async () => {
  const seen: BodyProgress[] = [];
  const body = await readBody(response(chunks, { "content-length": "6" }), (p) => seen.push(p));
  expect(body).toEqual(all);
  // Written in place into one buffer of the announced size.
  expect(body.buffer.byteLength).toBe(6);
  expect(seen).toEqual([
    { loaded: 0, total: 6 },
    { loaded: 3, total: 6 },
    { loaded: 5, total: 6 },
    { loaded: 6, total: 6 },
  ]);
});

test("with no length the total is unknown and the buffer grows", async () => {
  const seen: BodyProgress[] = [];
  const body = await readBody(response(chunks), (p) => seen.push(p));
  expect(body).toEqual(all);
  expect(seen.map((p) => p.total)).toEqual([null, null, null, null]);
  expect(requireFixture(seen.at(-1), "read-body.test.ts:36: expected seen.at(-1)").loaded).toBe(6);
});

test("an encoded body's length is not its size: the total is unknown", async () => {
  const seen: BodyProgress[] = [];
  const body = await readBody(
    response(chunks, { "content-length": "4", "content-encoding": "br" }),
    (p) => seen.push(p),
  );
  expect(body).toEqual(all);
  expect(seen.every((p) => p.total === null)).toBe(true);
});

test("a body longer than its length still arrives whole", async () => {
  const seen: BodyProgress[] = [];
  const body = await readBody(response(chunks, { "content-length": "2" }), (p) => seen.push(p));
  expect(body).toEqual(all);
  // Never more than 100%.
  expect(seen.every((p) => p.total === null || p.loaded <= p.total)).toBe(true);
});
