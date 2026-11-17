import { propertyAt } from "../../../std/record.ts";
// FileList and FolderList over a fake file host (plan
// 2026-09-25-wrench-g1.md § G1.3b): what they list, what a selection asked
// for before the folder is read does, and what opening a folder reports. The
// folders come from the host services of the environment a list is mounted
// in, never from a page-global.

import { fixturePromise } from "../../../std/testing/promise.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { afterEach, expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { recordingEnvironment, testFileHost } from "../../test-environment.ts";
import type { FileHost } from "../host-services.ts";
import { FileList } from "./file-list.ts";
import { FolderList } from "./folder-list.ts";
import type { Widget } from "./widget.ts";

const tree = {
  "/Home": [
    { name: "Documents", type: "folder" },
    { name: "notes.txt" },
    { name: "Music", type: "folder" },
  ],
  "/Home/Documents": [{ name: "b.md" }, { name: "a.txt" }, { name: "old", type: "folder" }],
};
const hosts: ReturnType<typeof recordingEnvironment>[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) host.environment.dispose();
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Mount `widget` as a root in an environment whose files are `files`. */
function mountIn<W extends Widget>(widget: W, files: FileHost | null = testFileHost(tree)): W {
  const host = recordingEnvironment(320, true, { host: files ? { files } : {} });
  hosts.push(host);
  widgetKernel(widget).mount(host.renderer, "root", host.environment);
  return widget;
}

test("a FileList lists a folder's files matching its pattern, by name", async () => {
  const list = mountIn(new FileList("/Home/Documents"));
  const loads: string[][] = [];
  list.onLoad((files) => void loads.push(files));
  await settle();
  expect(list.getFiles()).toEqual(["a.txt", "b.md"]);
  list.pattern("*.md");
  await settle();
  expect(list.getFiles()).toEqual(["b.md"]);
  list.folder("/Home").pattern("*.*");
  await settle();
  expect(list.getFiles()).toEqual(["notes.txt"]);
  expect(loads.at(-1)).toEqual(["notes.txt"]);
});

test("a FileList's value waits for the folder, then selects only a listed file", async () => {
  const list = mountIn(new FileList("/Home/Documents").value("b.md"));
  expect(list.getValue()).toBe("b.md");
  await settle();
  expect(list.getValue()).toBe("b.md");
  list.value("missing.txt");
  expect(list.getValue()).toBeNull();
});

test("a FolderList lists the path down from the root, then the open folder's folders", async () => {
  const folders = mountIn(new FolderList("/Home"));
  await settle();
  expect(folders.getFolder()).toBe("/Home");
  folders.folder("/Home/Documents/");
  expect(folders.getFolder()).toBe("/Home/Documents");
});

test("a list reads nothing until it is mounted, then reads its host's folder", async () => {
  const asked: string[] = [];
  const files: FileHost = {
    listFolder: (path) => {
      return fixturePromise(() => {
        asked.push(path);
        return propertyAt(tree, path) ?? [];
      });
    },
    fileUrl: () => fixturePromise(() => null),
  };
  const list = new FileList("/Home/Documents").folder("/Home");
  const folders = new FolderList("/Home/Documents");
  await settle();
  expect(asked).toEqual([]);
  mountIn(list, files);
  mountIn(folders, files);
  await settle();
  expect(asked).toEqual(["/Home", "/Home/Documents"]);
  expect(list.getFiles()).toEqual(["notes.txt"]);
  list.reload();
  await settle();
  expect(asked.at(-1)).toBe("/Home");
});

test("with no file host a folder lists nothing", async () => {
  const list = mountIn(new FileList("/Home/Documents"), null);
  const loads: string[][] = [];
  list.onLoad((files) => void loads.push(files));
  list.reload();
  await settle();
  expect(list.getFiles()).toEqual([]);
  // A list mounted with no environment at all never reads.
  const bare = new FileList("/Home");
  widgetKernel(bare).mount(new RecordingRenderer(), "bare");
  bare.reload();
  await settle();
  expect(bare.getFiles()).toEqual([]);
});

test("a folder the host fails to read lists nothing", async () => {
  const list = mountIn(new FileList("/Home/Documents"), {
    listFolder: () => Promise.reject(new Error("gone")),
    fileUrl: () => fixturePromise(() => null),
  });
  await settle();
  expect(list.getFiles()).toEqual([]);
});
