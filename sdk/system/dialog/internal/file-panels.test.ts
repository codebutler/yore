import { afterEach, expect, test } from "bun:test";
import {
  bindFilePanelHost,
  type FilePanelHost,
  type FilePanelRequest,
} from "../../../platform/file-panels.ts";
import {
  openFileDialog,
  openFilesDialog,
  openFolderDialog,
  pickPath,
  saveFileDialog,
  shownFolderAnswer,
  yoreFilePanelHost,
} from "./file-picker.ts";

/** The message a call fails with, thrown or rejected; null when it succeeds. */
async function failure(call: () => unknown): Promise<string | null> {
  try {
    await call();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const releases: Array<() => void> = [];
afterEach(() => {
  for (const release of releases.splice(0)) release();
});

function fakePanels(answer: string[] | null) {
  const requests: FilePanelRequest[] = [];
  const host: FilePanelHost = {
    embeddable: false,
    pick(request) {
      requests.push(request);
      return Promise.resolve(answer);
    },
    trash: (path) => Promise.resolve(`/Trash/${path}`),
  };
  releases.push(bindFilePanelHost(host));
  return requests;
}

test("with no file panels bound, every dialog refuses", async () => {
  expect(await failure(() => openFileDialog({ folder: "/x" }))).toBe("File panels are not bound");
  expect(await failure(() => openFilesDialog({ folder: "/x" }))).toBe("File panels are not bound");
  expect(await failure(() => saveFileDialog({ folder: "/x" }))).toBe("File panels are not bound");
  expect(await failure(() => openFolderDialog({ folder: "/x" }))).toBe("File panels are not bound");
  expect(await failure(() => pickPath({ mode: "any" }))).toBe("File panels are not bound");
});

test("a dialog asks the bound panels with a request built from its options", async () => {
  const requests = fakePanels(["/x/a.txt"]);
  expect(await saveFileDialog({ name: "a.txt", folder: "/x" })).toBe("/x/a.txt");
  expect(requests[0]).toEqual({
    mode: "save",
    title: "Save As",
    startPath: "/x",
    defaultName: "a.txt",
    okLabel: "Save",
  });
  expect(await openFileDialog({ folder: "/x", kinds: ["image"], fileAccept: ".png, .gif" })).toBe(
    "/x/a.txt",
  );
  expect(requests[1]?.types).toEqual(["image", ".png", ".gif"]);
  expect(await openFilesDialog({ folder: "/x" })).toEqual(["/x/a.txt"]);
  expect(requests[2]).toMatchObject({ mode: "file", multiple: true });
  expect(await openFolderDialog({ folder: "/x" })).toBe("/x/a.txt");
  expect(requests[3]?.mode).toBe("directory");
});

test("a cancelled panel answers null, and a second pick still runs", async () => {
  const requests = fakePanels(null);
  expect(await saveFileDialog({ folder: "/x" })).toBeNull();
  expect(await openFilesDialog({ folder: "/x" })).toBeNull();
  expect(requests).toHaveLength(2);
});

test("binding a second set of file panels throws", () => {
  fakePanels(null);
  expect(() => bindFilePanelHost(yoreFilePanelHost)).toThrow("File panels are already bound");
});

test("a folder picker with no row chosen answers the folder it shows, but not the root", () => {
  expect(shownFolderAnswer("/Home/Documents")).toBe("/Home/Documents");
  expect(shownFolderAnswer("/Neighbors/ada/Shared")).toBe("/Neighbors/ada/Shared");
  expect(shownFolderAnswer("/")).toBeNull();
});
