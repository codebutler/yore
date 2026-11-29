import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { createWasm4Store } from "./store.ts";

test("search filters the bundled catalog without changing item identity", async () => {
  const store = createWasm4Store((() =>
    fixturePromise(() =>
      Response.json([
        { label: "Snake", slug: "snake" },
        { label: "Chess", slug: "chess" },
      ]),
    )) as typeof fetch);
  await store.start();
  const first = store.games.get()[0];
  store.query.set(" SNA ");
  expect(store.visible.get()).toEqual([first]);
  expect(store.visible.get()[0]).toBe(first);
  store.dispose();
});

test("Back and disposal reject late cartridge downloads", async () => {
  let finish!: (response: Response) => void;
  const store = createWasm4Store(
    (() =>
      new Promise((resolve) => {
        finish = resolve;
      })) as typeof fetch,
  );
  const first = store.launch({ label: "Snake", slug: "snake" });
  store.back();
  finish(new Response(new Uint8Array([1])));
  expect(await first).toBeNull();
  expect(store.mode.get()).toBe("catalog");
  const second = store.launch({ label: "Chess", slug: "chess" });
  store.dispose();
  finish(new Response(new Uint8Array([1])));
  expect(await second).toBeNull();
});

test("a failed cartridge download becomes an app error and Back recovers", async () => {
  const store = createWasm4Store((() =>
    fixturePromise(() => new Response(null, { status: 503 }))) as typeof fetch);
  expect(await store.launch({ label: "Snake", slug: "snake" })).toBeNull();
  expect(store.mode.get()).toBe("error");
  expect(store.message.get()).toContain("HTTP 503");
  store.back();
  expect(store.mode.get()).toBe("catalog");
  store.dispose();
});
