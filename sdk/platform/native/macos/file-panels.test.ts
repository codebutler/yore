import { expect, test } from "bun:test";
import { createNativeFilePanelHost, type NativeFilePanels } from "./file-panels.ts";

type Outcome = { state: "pending" | "cancelled" } | { state: "picked"; paths: string[] };

/** A scripted native panel: each status poll takes the next outcome (the
 *  last one repeats), and a cancel turns the next poll into `cancelled`. */
function fakeNative(outcomes: Outcome[]) {
  const opened: Array<{ request: unknown; host: number }> = [];
  let polls = 0;
  let cancels = 0;
  let cancelPending = false;
  const native: NativeFilePanels = {
    openFilePanel(request, host = 0) {
      opened.push({ request: JSON.parse(request) as unknown, host });
    },
    filePanelStatus() {
      polls++;
      if (cancelPending) {
        cancelPending = false;
        return { state: "cancelled" };
      }
      const next = outcomes.length > 1 ? outcomes.shift() : outcomes[0];
      return next ?? { state: "pending" };
    },
    cancelFilePanel() {
      cancels++;
      cancelPending = true;
      return true;
    },
    trash: (path) => `/Users/me/.Trash/${path.slice(path.lastIndexOf("/") + 1)}`,
  };
  return {
    native,
    opened,
    polls: () => polls,
    cancels: () => cancels,
  };
}

const wait = () => Promise.resolve();

/** The message a call fails with, thrown or rejected; null when it succeeds. */
async function failure(call: () => unknown): Promise<string | null> {
  try {
    await call();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

test("a pick opens one panel for the request and answers the paths", async () => {
  const fake = fakeNative([{ state: "pending" }, { state: "picked", paths: ["/a/b.txt"] }]);
  const host = createNativeFilePanelHost(fake.native, { wait });
  expect(
    await host.pick({
      mode: "save",
      title: "Save As",
      message: "Where it goes",
      okLabel: "Save",
      startPath: "/a",
      defaultName: "b.txt",
    }),
  ).toEqual(["/a/b.txt"]);
  expect(fake.opened).toEqual([
    {
      request: {
        mode: "save",
        multiple: false,
        title: "Save As",
        message: "Where it goes",
        okLabel: "Save",
        startPath: "/a",
        defaultName: "b.txt",
        extensions: [],
        mimeTypes: [],
        typeIdentifiers: [],
      },
      host: 0,
    },
  ]);
  expect(fake.polls()).toBe(2);
});

test("file types become extensions, MIME types and type identifiers", async () => {
  const fake = fakeNative([{ state: "cancelled" }]);
  const host = createNativeFilePanelHost(fake.native, { wait });
  await host.pick({
    mode: "file",
    multiple: true,
    types: [".png", "image/gif", "audio/*", "note", "movie"],
  });
  expect(fake.opened[0]?.request).toMatchObject({
    mode: "file",
    multiple: true,
    extensions: ["png"],
    mimeTypes: ["image/gif"],
    typeIdentifiers: ["public.audio", "public.text", "public.movie"],
  });
});

test("the 'file' kind means any file: no filter at all", async () => {
  const fake = fakeNative([{ state: "cancelled" }]);
  const host = createNativeFilePanelHost(fake.native, { wait });
  await host.pick({ mode: "file", types: ["file", ".png"] });
  expect(fake.opened[0]?.request).toMatchObject({
    extensions: [],
    mimeTypes: [],
    typeIdentifiers: [],
  });
});

test("a cancel answers null, and a second panel opens afterwards", async () => {
  const fake = fakeNative([{ state: "cancelled" }]);
  const host = createNativeFilePanelHost(fake.native, { wait });
  expect(await host.pick({ mode: "directory" })).toBeNull();
  expect(await host.pick({ mode: "any" })).toBeNull();
  expect(fake.opened).toHaveLength(2);
});

test("an abort cancels the panel, waits for it to close, and answers null", async () => {
  const fake = fakeNative([{ state: "pending" }]);
  const host = createNativeFilePanelHost(fake.native, { wait });
  const abort = new AbortController();
  const answer = host.pick({ mode: "file" }, abort.signal);
  await Promise.resolve();
  abort.abort();
  expect(await answer).toBeNull();
  expect(fake.cancels()).toBe(1);
  // The slot is free: the next pick opens.
  const next = fakeNative([{ state: "picked", paths: ["/x"] }]);
  expect(await createNativeFilePanelHost(next.native, { wait }).pick({ mode: "file" })).toEqual([
    "/x",
  ]);
});

test("an already-aborted pick answers null without opening a panel", async () => {
  const fake = fakeNative([{ state: "picked", paths: ["/x"] }]);
  const host = createNativeFilePanelHost(fake.native, { wait });
  const abort = new AbortController();
  abort.abort();
  expect(await host.pick({ mode: "file" }, abort.signal)).toBeNull();
  expect(fake.opened).toHaveLength(0);
});

test("a second pick while a panel shows is refused", async () => {
  const fake = fakeNative([{ state: "pending" }]);
  const host = createNativeFilePanelHost(fake.native, { wait });
  const abort = new AbortController();
  const first = host.pick({ mode: "file" }, abort.signal);
  expect(await failure(() => host.pick({ mode: "file" }))).toBe("A file panel is already showing");
  abort.abort();
  expect(await first).toBeNull();
  expect(fake.opened).toHaveLength(1);
});

test("a parent window becomes its native window handle through the lookup", async () => {
  const fake = fakeNative([{ state: "cancelled" }]);
  const parent = { owner: "doc" };
  const host = createNativeFilePanelHost(fake.native, {
    wait,
    // The test's parent is not a toolkit Window: the lookup is all that reads it.
    parentHandle: (window) => (window === (parent as never) ? 7 : null),
  });
  await host.pick({ mode: "save", parent: parent as never });
  await host.pick({ mode: "save" });
  expect(fake.opened.map((open) => open.host)).toEqual([7, 0]);
});

test("trash answers where the item went", async () => {
  const fake = fakeNative([]);
  const host = createNativeFilePanelHost(fake.native, { wait });
  expect(await host.trash("/a/b.txt")).toBe("/Users/me/.Trash/b.txt");
});
