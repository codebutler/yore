import { expect, test } from "bun:test";
import { create, type PickRequest } from "../linux-programs/file-picker/index.ts";
import { askHelper } from "./remote-apps.ts";

test("a request closed while the picker starts opens none", async () => {
  const closed = new AbortController();
  let started = () => {};
  let chosen = 0;
  const answer = askHelper(
    {
      start: () => new Promise((resolve) => (started = resolve)),
      ask() {
        chosen++;
        return Promise.resolve(["/a"]);
      },
      cancel: () => Promise.resolve(),
    },
    { id: "/r/1", mode: "file" },
    closed.signal,
  );
  closed.abort();
  started();
  expect(await answer).toBe(null);
  expect(chosen).toBe(0);
});

test("a cancel that reaches the picker before its request ends that one only", async () => {
  const picker = create();
  const ids: string[] = [];
  const closed = new AbortController();
  const answer = askHelper(
    {
      start: () => Promise.resolve(),
      ask(request: PickRequest) {
        ids.push(request.id);
        closed.abort();
        return picker.choose(request);
      },
      cancel(id) {
        picker.cancel(id);
        return Promise.resolve();
      },
    },
    { id: "/r/1", mode: "file" },
    closed.signal,
  );
  expect(await answer).toBe(null);
  // The program may use the same name again.
  await askHelper(
    {
      start: () => Promise.resolve(),
      ask(request: PickRequest) {
        ids.push(request.id);
        return Promise.resolve(null);
      },
      cancel: () => Promise.resolve(),
    },
    { id: "/r/1", mode: "file" },
    new AbortController().signal,
  );
  expect(ids[0]).not.toBe(ids[1]);
});
