import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../sdk/platform/native/real-files.ts";
import { bunSqliteFileHost } from "../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { createRealFileSystem } from "../../../sdk/system/files/internal/real-file-system.ts";
import { createNativeStorage } from "../../../scripts/native/storage.ts";
import type { EditorBidiReply } from "../../../sdk/gui/internal/editor-bidi-contract.ts";
import type { EditorBidiInput } from "../../../sdk/gui/internal/editor-worker-contract.ts";
import type { PainterWorkerInput } from "../../../sdk/platform/drawing/painter-worker-factory.ts";
import type { PainterWorkerResponse } from "../../../sdk/platform/drawing/painter-worker-protocol.ts";
import { workerService } from "../../../sdk/platform/host-worker.ts";
import { openPackagedStorage, withPackagedWorkers } from "./run.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function entries(path: string) {
  try {
    return await readdir(path);
  } catch {
    return [];
  }
}

test("the launcher's own files stay out of the app's data folder", async () => {
  const appDataRoot = await mkdtemp(join(tmpdir(), "yore-packaged-storage-"));
  roots.push(appDataRoot);
  const opened = openPackagedStorage(appDataRoot, "stickies", {
    storage: createNativeStorage,
    sqlite: bunSqliteFileHost,
  });
  try {
    opened.storage.local.set("yore.window-geoms", "{}");
    opened.storage.local.set("yore.accent", "green");
  } finally {
    opened.dispose();
  }
  const files = createRealFileSystem({
    ops: bunRealFileOperations(() => Promise.resolve(null)),
    appDataRoot,
    closed: { yore: [] },
  });
  expect(await entries(files.appDataFolder("stickies"))).toEqual([]);
  expect(await entries(join(appDataRoot, "Profiles", "stickies"))).toContain(
    "yore-preferences.sqlite3",
  );
});

test("every app shares one record of real files", async () => {
  const appDataRoot = await mkdtemp(join(tmpdir(), "yore-packaged-storage-"));
  roots.push(appDataRoot);
  const platform = { storage: createNativeStorage, sqlite: bunSqliteFileHost };
  const text = openPackagedStorage(appDataRoot, "text", platform);
  const page = openPackagedStorage(appDataRoot, "page", platform);
  try {
    text.files.put({
      device: 1,
      inode: 2,
      createdAt: null,
      path: "/Users/someone/doc.txt",
      id: "real:1:1",
      fields: null,
    });
    expect(page.files.byId("real:1:1")?.inode).toBe(2);
  } finally {
    text.dispose();
    page.dispose();
  }
  expect(await entries(appDataRoot)).toContain("files.sqlite3");
});

/** The workers' sides a run that starts none needs: never called. */
const workers = {
  bidi: () => {
    throw new Error("no bidi worker in this test");
  },
  painter: () => {
    throw new Error("no painter worker in this test");
  },
};

/** Worker services of the test's own (the test realm binds the real ones). */
const services = () => ({
  bidi: workerService<EditorBidiInput, EditorBidiReply>("editor bidi"),
  painter: workerService<PainterWorkerInput, PainterWorkerResponse>("painter"),
});

test("the painter workers stop before the Skia library they draw with is disposed", async () => {
  const bound = services();
  const stoppedAtDispose: boolean[] = [];
  await withPackagedWorkers(
    workers,
    () => ({
      dispose: () => {
        stoppedAtDispose.push(bound.painter.canBind());
      },
    }),
    () => Promise.resolve(),
    bound,
  );
  expect(stoppedAtDispose).toEqual([true]);
  expect(bound.bidi.canBind()).toBe(true);
});

test("a binding or library that fails still gives the workers' bindings back", async () => {
  const failure = (run: Promise<void>) =>
    run.then(
      () => "",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
  // Bound already: the painter workers' binding fails.
  const bound = services();
  const release = bound.painter.bind(workers.painter);
  expect(
    await failure(
      withPackagedWorkers(
        workers,
        () => ({ dispose() {} }),
        () => Promise.resolve(),
        bound,
      ),
    ),
  ).toBe("painter worker host is already bound");
  expect(bound.bidi.canBind()).toBe(true);
  await release();
  // The library does not open.
  expect(
    await failure(
      withPackagedWorkers(
        workers,
        () => {
          throw new Error("no library");
        },
        () => Promise.resolve(),
        bound,
      ),
    ),
  ).toBe("no library");
  expect(bound.painter.canBind()).toBe(true);
  expect(bound.bidi.canBind()).toBe(true);
});

test("the Wren workers stop before the Skia library they draw with is disposed", async () => {
  const bound = services();
  const events: string[] = [];
  // A release like bindPackagedWren's: the first call stops them.
  const wren = () => {
    let stopped = false;
    return () => {
      if (!stopped) events.push("wren stopped");
      stopped = true;
      return Promise.resolve();
    };
  };
  await withPackagedWorkers(
    { ...workers, wren },
    () => ({
      dispose: () => {
        events.push("library disposed");
      },
    }),
    () => Promise.resolve(),
    bound,
  );
  expect(events).toEqual(["wren stopped", "library disposed"]);
  // The library does not open: the Wren workers are still given back.
  events.length = 0;
  const failed = await withPackagedWorkers(
    { ...workers, wren },
    () => {
      throw new Error("no library");
    },
    () => Promise.resolve(),
    bound,
  ).then(
    () => "",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  expect(failed).toBe("no library");
  expect(events).toEqual(["wren stopped"]);
  expect(bound.painter.canBind()).toBe(true);
  expect(bound.bidi.canBind()).toBe(true);
});

test("a build with no painter worker refuses to start one, saying why", async () => {
  const bound = services();
  const { painter: _painter, ...withoutPainter } = workers;
  let started = "";
  await withPackagedWorkers(
    withoutPainter,
    () => ({ dispose() {} }),
    () => {
      try {
        bound.painter.create();
      } catch (error) {
        started = error instanceof Error ? error.message : String(error);
      }
      return Promise.resolve();
    },
    bound,
  );
  expect(started).toBe(
    "This app was built with no painter worker, so a canvas's painter program cannot start: " +
      "a ScriptC build compiles none in yet (build the app with --bun)",
  );
  expect(bound.painter.canBind()).toBe(true);
});
