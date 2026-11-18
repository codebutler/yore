import { afterAll, beforeAll, expect, test } from "bun:test";
import type { WindowDocument } from "../../sdk/gui/document.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { tripOpener } from "./index.ts";
import { createDiscStatuses } from "./disc-status.ts";
import { TripFormatError } from "./trip-file.ts";

let unbind = () => {};
beforeAll(() => {
  unbind = bindTestStorage(new Map());
});
afterAll(() => {
  unbind();
});

const docOf = (value: JsonValue) => ({ value }) as unknown as WindowDocument;

function opener() {
  const calls = { mount: 0, build: 0 };
  const open = tripOpener({
    mount: () => {
      calls.mount++;
      return Promise.reject(new Error("no desktop here"));
    },
    show: () => {},
    ready: () => Promise.resolve(),
    build: () => {
      calls.build++;
      throw new Error("no view here");
    },
  });
  return { open, calls };
}

test("a version-2 trip opens no window", async () => {
  const { open, calls } = opener();
  const err = await open({
    document: docOf({ format: "yore.atlas.trip", version: 2 }),
  }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(TripFormatError);
  expect((err as Error).message).toBe("This trip was saved by a newer Atlas (version 2).");
  expect(calls.mount).toBe(0);
});

test("a file that is not a trip opens no window", async () => {
  const { open, calls } = opener();
  const err = await open({ document: docOf({ hello: "world" }) }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(TripFormatError);
  expect(calls.mount).toBe(0);
});

test("a trip window is built only once the disc catalog has been read", async () => {
  let ready: () => void = () => {};
  const order: string[] = [];
  const open = tripOpener({
    mount: () => {
      order.push("mount");
      return Promise.reject(new Error("no desktop here"));
    },
    show: () => {},
    ready: () =>
      new Promise<void>((r) => {
        ready = () => {
          order.push("ready");
          r();
        };
      }),
    build: () => {
      throw new Error("no view here");
    },
  });
  const opening = open({ document: docOf({ format: "yore.atlas.trip", version: 1 }) }).catch(
    () => {},
  );
  await Promise.resolve();
  expect(order).toEqual([]);
  ready();
  await opening;
  expect(order).toEqual(["ready", "mount"]);
});

test("a catalog that never answers still opens the window, after the wait", async () => {
  const discs = createDiscStatuses({ ids: ["atlas-2000"], list: () => new Promise(() => {}) });
  let mounted = false;
  const open = tripOpener({
    mount: () => {
      mounted = true;
      return Promise.reject(new Error("no desktop here"));
    },
    show: () => {},
    ready: () => discs.whenLoaded(30),
    build: () => {
      throw new Error("no view here");
    },
  });
  const opening = open({ document: docOf({ format: "yore.atlas.trip", version: 1 }) }).catch(
    () => {},
  );
  await new Promise((r) => setTimeout(r, 5));
  expect(mounted).toBe(false);
  await opening;
  expect(mounted).toBe(true);
  expect(discs.publishedForWrite("atlas-2000")).toBe(false);
});
