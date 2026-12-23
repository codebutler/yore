import { expect, test } from "bun:test";
import { webPageEvent } from "./engine.ts";

const event = (kind: number, numbers: readonly number[], ...fields: string[]) =>
  webPageEvent(kind, (at) => numbers[at] ?? 0, fields);

test("what the engine tells of a page reads as an event", () => {
  expect(event(3, [1, 0, 2], "https://a.test/")).toEqual({
    type: "location",
    address: "https://a.test/",
    back: true,
    forward: false,
    behind: 2,
    local: false,
  });
  expect(event(3, [0, 0, 0, 1], "yore-file://local/a.html")).toMatchObject({ local: true });
  expect(event(6, [1], "https://a.test/", "expired")).toEqual({
    type: "failed",
    address: "https://a.test/",
    why: "expired",
    identity: true,
  });
  expect(event(6, [2], "yore://a/", "")).toMatchObject({
    why: "A web page sent you here by itself. Reload to go there.",
    identity: false,
  });
  expect(event(8, [0], "https://a.test/")).toMatchObject({ opened: null });
  expect(event(8, [5], "https://a.test/")).toMatchObject({ opened: 5 });
  expect(event(999, [])).toBeNull();
});
