// FileList and FolderList over a fake file source (plan
// 2026-09-25-wrench-g1.md § G1.3b): what they list, what a selection asked
// for before the folder is read does, and what opening a folder reports.

import { afterEach, expect, test } from "bun:test";
import { setFileSource } from "../file-source.ts";
import { FileList } from "./file-list.ts";
import { FolderList } from "./folder-list.ts";

const tree: Record<string, { name: string; type?: string }[]> = {
  "/Home": [
    { name: "Documents", type: "folder" },
    { name: "notes.txt" },
    { name: "Music", type: "folder" },
  ],
  "/Home/Documents": [{ name: "b.md" }, { name: "a.txt" }, { name: "old", type: "folder" }],
};
setFileSource({ list: async (path) => tree[path] ?? [], url: async () => null });
afterEach(() => setFileSource({ list: async (path) => tree[path] ?? [], url: async () => null }));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a FileList lists a folder's files matching its pattern, by name", async () => {
  const list = new FileList("/Home/Documents");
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
  const list = new FileList("/Home/Documents").value("b.md");
  expect(list.getValue()).toBe("b.md");
  await settle();
  expect(list.getValue()).toBe("b.md");
  list.value("missing.txt");
  expect(list.getValue()).toBeNull();
});

test("a FolderList lists the path down from the root, then the open folder's folders", async () => {
  const folders = new FolderList("/Home");
  await settle();
  expect(folders.getFolder()).toBe("/Home");
  folders.folder("/Home/Documents/");
  expect(folders.getFolder()).toBe("/Home/Documents");
});

test("with no file source a folder lists nothing", async () => {
  setFileSource(null);
  const list = new FileList("/Home/Documents");
  await settle();
  expect(list.getFiles()).toEqual([]);
});
