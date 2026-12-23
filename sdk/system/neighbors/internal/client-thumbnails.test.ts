import { afterAll, beforeEach, expect, jest, test } from "bun:test";
import { bytesToBase64 } from "../../../std/internal/base64.ts";
import { ThumbnailClient } from "./client-thumbnails.ts";

const JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 9, 0, 9, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda,
  0, 2,
]);
const picture = { ok: true, data: { type: "image/jpeg", bytes: bytesToBase64(JPEG) } };
const busy = { ok: false, error: "EBUSY" };

let asked: string[] = [];
let says: (path: string) => { ok: boolean; error?: string; data?: unknown } = () => picture;
let connection: string | null = "one";
let client: ThumbnailClient;

beforeEach(() => {
  jest.useFakeTimers();
  asked = [];
  says = () => picture;
  connection = "one";
  client = new ThumbnailClient({
    connection: () => connection,
    send: (_pubkey, path) => {
      asked.push(path);
      return Promise.resolve(says(path));
    },
  });
});
afterAll(() => {
  jest.useRealTimers();
});

const settle = async () => {
  for (let turn = 0; turn < 30; turn++) await Promise.resolve();
};
const get = (path: string, signal = new AbortController().signal, who = "bob") =>
  client.get(who, path, { type: "image", px: 64, signal }).then(
    (made) => (made ? "picture" : "none"),
    (error: unknown) => (error as { code?: string }).code,
  );

test("one that is busy is asked again while somebody waits", async () => {
  for (const error of ["EBUSY", "ETIMEDOUT"]) {
    asked = [];
    says = () => ({ ok: false, error });
    const first = get(`${error}1`, undefined, error);
    const second = get(`${error}2`, undefined, error);
    await settle();
    jest.advanceTimersByTime(3900);
    await settle();
    expect(asked).toEqual([`${error}1`]); // it is left alone, for the others too
    says = () => picture;
    jest.advanceTimersByTime(100);
    expect(await Promise.all([first, second])).toEqual(["picture", "picture"]);
    expect(asked).toEqual([`${error}1`, `${error}1`, `${error}2`]);
  }
});

test("nobody waits: it is not asked again", async () => {
  says = () => busy;
  const tile = new AbortController();
  const gone = get("a", tile.signal);
  await settle();
  tile.abort();
  expect(await gone).toBe("ECANCELLED");
  jest.advanceTimersByTime(100_000);
  await settle();
  expect(asked).toEqual(["a"]);
});

test("one that stays busy is left alone longer each time, and then given up", async () => {
  says = () => busy;
  const answer = get("a");
  const other = get("b");
  let waited = 0;
  for (; asked.length < 5 && waited < 200; waited++) {
    await settle();
    jest.advanceTimersByTime(1000);
  }
  await settle();
  expect(waited).toBeGreaterThan(55);
  expect(await Promise.all([answer, other])).toEqual(["EBUSY", "EBUSY"]);
  expect(asked).toEqual(["a", "a", "a", "a", "a"]);
});

test("one that leaves while it is left alone is not asked again", async () => {
  says = () => busy;
  const answer = get("a");
  await settle();
  connection = null;
  client.forget("bob");
  expect(await answer).toBe("EOFFLINE");
  jest.advanceTimersByTime(100_000);
  await settle();
  expect(asked).toEqual(["a"]);
});

test("a neighbor with a full folder does not push out another's pictures", async () => {
  expect(await get("hers", undefined, "ann")).toBe("picture");
  for (let n = 0; n < 200; n++) await get(String(n));
  asked = [];
  await get("hers", undefined, "ann");
  await get("199");
  expect(asked).toEqual([]);
  await get("0");
  expect(asked).toEqual(["0"]);
});
