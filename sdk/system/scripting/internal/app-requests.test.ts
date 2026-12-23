import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindAppRuntime } from "../../apps.ts";
import { createAppRuntime } from "../../apps/internal/app-runtime.ts";
import type { AppManifest } from "../../apps.ts";
import { applicationVfs } from "../../files/internal/vfs-instance.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { answerCall } from "./dispatcher.ts";

const root = await mkdtemp(join(tmpdir(), "yore-requests-"));
const files = createNativeVfs({ rootDirectory: root, catalog: {} });
await files.init();
const unbind = bindFileSystem({ ...applicationVfs(files), invalidate: files.invalidate });
const done: unknown[] = [];
const maker: AppManifest = {
  label: "Maker",
  kind: "app",
  icon: "px-file",
  creates: [
    {
      label: "Note",
      type: "txt",
      defaultName: "New Note.txt",
      defaultRecord: { type: "txt", body: "hello" },
    },
  ],
  module: () =>
    Promise.resolve({
      create: () => ({
        show() {},
        runFileAction(action: string, { entry }: { entry: unknown }) {
          done.push([action, entry]);
        },
      }),
    }),
};
const runtime = createAppRuntime({
  catalog: { maker },
  events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
  scheduling: {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    scheduleFrame: () => () => {},
  },
  windows: { showHideMilliseconds: 0, close: () => Promise.resolve(true) },
  createFactoryContext: () => null as never,
  loadDevelopmentHost: () => Promise.reject(new Error("no development host")),
});
const release = bindAppRuntime(runtime);
afterAll(async () => {
  await runtime.dispose();
  release();
  unbind();
  await rm(root, { recursive: true, force: true });
});

test("an app acts on the file the desktop names", async () => {
  await answerCall("maker", { operation: "fileAction", args: ["squeeze", { path: "/Home/a" }] });
  expect(done).toEqual([["squeeze", { path: "/Home/a" }]]);
});

test("an app makes its new document where the desktop says, and says where it is", async () => {
  const create = (args: unknown[]) => answerCall("maker", { operation: "create", args });
  expect((await create(["Note", "/Home", { x: 96, y: 80 }])).value).toBe("/Home/New Note.txt");
  expect((await create(["Note", "/Home", {}])).value).toBe("/Home/New Note 2.txt");
  expect(await files.stat("/Home/New Note.txt")).toMatchObject({ x: 96, y: 80 });
  let refused = "";
  await create(["Film", "/Home", {}]).catch((error: unknown) => {
    refused = String(error);
  });
  expect(refused).toContain("maker makes no Film");
  expect(await (await files.readBlob("/Home/New Note.txt")).text()).toBe("hello");
});
