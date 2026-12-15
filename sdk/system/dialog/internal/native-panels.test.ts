// Every dialog asks the bound file panels with one request, whichever host
// answers it: the Yore picker (YoreOS) or a host's native panels. The request
// must carry everything the Yore picker needs, so no dialog special-cases it.

import { afterEach, expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import {
  bindFilePanelHost,
  type FilePanelHost,
  type FilePanelRequest,
} from "../../../platform/file-panels.ts";
import {
  openFileDialog,
  openFilesDialog,
  openFolderDialog,
  panelRequest,
  pickPath,
  saveFileDialog,
  yorePickerOptions,
  type PickPathOpts,
} from "./file-picker.ts";

const releases: Array<() => void> = [];
afterEach(() => {
  for (const release of releases.splice(0)) release();
});

/** The message a call fails with, thrown or rejected; null when it succeeds. */
async function failure(call: () => unknown): Promise<string | null> {
  try {
    await call();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function fakePanels(answers: Array<string[] | null>) {
  const requests: FilePanelRequest[] = [];
  const host: FilePanelHost = {
    embeddable: false,
    pick(request) {
      requests.push(request);
      return Promise.resolve(answers.shift() ?? null);
    },
    trash: (path) => Promise.resolve(`/Trash/${path}`),
  };
  releases.push(bindFilePanelHost(host));
  return requests;
}

test("saveFileDialog asks for a save panel with its name, folder and button", async () => {
  const requests = fakePanels([["/x/a.txt"]]);
  expect(await saveFileDialog({ name: "a.txt", folder: "/x" })).toBe("/x/a.txt");
  expect(requests).toEqual([
    { mode: "save", title: "Save As", okLabel: "Save", startPath: "/x", defaultName: "a.txt" },
  ]);
});

test("the dialog's window and button label reach the panels", async () => {
  const requests = fakePanels([["/x/a.png"]]);
  const parent = new Window();
  expect(await openFileDialog({ folder: "/x", okLabel: "Pick", parent })).toBe("/x/a.png");
  expect(requests[0]?.okLabel).toBe("Pick");
  expect(requests[0]?.parent).toBe(parent);
});

test("a cancel answers null, for one file and for several", async () => {
  fakePanels([null, null, null]);
  expect(await saveFileDialog({ folder: "/x" })).toBeNull();
  expect(await openFileDialog({ folder: "/x" })).toBeNull();
  expect(await openFilesDialog({ folder: "/x" })).toBeNull();
});

test("openFilesDialog asks for several files and answers every path", async () => {
  const requests = fakePanels([["/x/a", "/x/b"]]);
  expect(await openFilesDialog({ folder: "/x" })).toEqual(["/x/a", "/x/b"]);
  expect(requests[0]).toMatchObject({ mode: "file", multiple: true });
});

test("pickPath carries 'any' and several folders through the request", async () => {
  const requests = fakePanels([["/x"], ["/x/a", "/x/b"]]);
  expect(await pickPath({ mode: "any", startPath: "/" })).toBe("/x");
  expect(requests[0]?.mode).toBe("any");
  expect(await pickPath({ mode: "directory", multi: true })).toEqual(["/x/a", "/x/b"]);
  expect(requests[1]).toMatchObject({ mode: "directory", multiple: true });
});

test("a picker with no mode is the Yore picker's default, either kind", async () => {
  const requests = fakePanels([["/x"]]);
  await pickPath({});
  expect(requests[0]?.mode).toBe("any");
});

test("two sequential picks both resolve", async () => {
  const requests = fakePanels([["/x/one"], ["/x/two"]]);
  expect(await openFolderDialog({ folder: "/x" })).toBe("/x/one");
  expect(await openFolderDialog({ folder: "/x" })).toBe("/x/two");
  expect(requests.map((request) => request.mode)).toEqual(["directory", "directory"]);
});

test("with no panels bound, the dialogs throw", async () => {
  expect(await failure(() => saveFileDialog({ folder: "/x" }))).toBe("File panels are not bound");
  expect(await failure(() => pickPath({ mode: "any" }))).toBe("File panels are not bound");
});

// The Yore picker answers through the same request, so the request must not
// lose anything a dialog gave it: each caller's options come back unchanged.
test("the request round-trips every caller's options to the Yore picker", () => {
  const parent = new Window();
  const signal = new AbortController().signal;
  const callers: PickPathOpts[] = [
    // The Run dialog's Browse… button.
    { title: "Browse", mode: "any", startPath: "/Home", parent },
    // A document's Move command.
    { title: "Move a.txt", mode: "directory", startPath: "/Home", okLabel: "Move" },
    // Export as…
    {
      parent,
      mode: "save",
      defaultName: "a.png",
      startPath: "/Home/Documents",
      title: "Export as PNG",
      okLabel: "Export",
    },
    // openFilesDialog, with kinds and an accept list.
    {
      title: "Open Files",
      mode: "file",
      multi: true,
      fileAccept: ".png,image/gif",
      accept: ["image"],
      startPath: "/Home/Documents",
      okLabel: "Open",
      signal,
    },
    { description: "Pick where it goes", mode: "save", defaultName: "b.txt" },
  ];
  for (const caller of callers) {
    const { signal: callerSignal, ...options } = caller;
    expect(yorePickerOptions(panelRequest(caller), callerSignal)).toEqual({
      ...options,
      ...(callerSignal ? { signal: callerSignal } : {}),
    });
  }
});
