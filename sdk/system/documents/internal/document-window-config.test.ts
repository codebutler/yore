import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
// A document window built in code (a Wrench made app's document form) is
// mounted with its file: the chrome finds the draft through the window's
// instance key, so closing an edited draft asks "Save this draft?" as a
// Text or Page window does. Mounted without one, Notes closed an edited
// draft without asking.

import { expect, mock, test } from "bun:test";
import { vfsAppDataFolder, vfsFolder } from "../../files/internal/vfs-folders.ts";
import type { FileBase } from "../../files.ts";
import type { DocumentSaves } from "../saves.ts";

const asked: { message: string; buttons: readonly string[] | undefined }[] = [];
let answer = "Cancel";
const dialog = { ...(await import("../../dialog.ts")) };
await mock.module("../../dialog.ts", () => ({
  ...dialog,
  messageDialog: (message: string, opts: { buttons?: readonly string[] }) => {
    return fixturePromise(() => {
      asked.push({ message, buttons: opts.buttons });
      return answer;
    });
  },
  promptDialog: () => fixturePromise(() => null),
}));

const { Box, Window } = await import("../../../gui/toolkit.ts");
const { windowSystem } = await import("../../../gui/internal/window-system.ts");
const { recordingWindowEnvironment } = await import("../../../gui/test-environment.ts");
const { bindDesktopWindowSystem } =
  await import("../../windows/internal/desktop-window-binding.ts");
const { DesktopWindowSystem } = await import("../../windows/internal/desktop-window-system.ts");
const { createDesktopWindowMounts } =
  await import("../../windows/internal/browser-window-mounts.ts");
const { environmentRootHost } = await import("../../windows/internal/semantic-window-mounts.ts");
const { getWindowCloseAction, getWindowClosePrompt, setWindowRevert } =
  await import("../../windows/internal/window-policy-state.ts");
const { currentPath, isDocumentEdited, markDocumentEdited, restoreDocumentVersion } =
  await import("../../documents.ts");
const { authorizeDocumentClose } = await import("./document-close-lifecycle.ts");
const { documentSaves } = await import("../saves.ts");
const { mayBeUnsaved } = await import("./last-save.ts");
const { setNotifyWorkerTransport } = await import("../../notify/internal/transport.ts");
const { setWindowDirty } = await import("../../windows.ts");
const { documentWindowConfig, setDocumentWindowConfig } =
  await import("./document-window-config.ts");

/** A built window of the document at `path`, as the desktop mounts it. */
async function mountedDocument(path: string, more: object = {}) {
  const host = recordingWindowEnvironment(1024, 720);
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const unbind = bindDesktopWindowSystem(system);
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  const files = new Map([["ino-7", path]]);
  const vfs = {
    pathFor: (id: string) => fixturePromise(() => files.get(id) ?? null),
    stat: () => fixturePromise(() => null),
    statById: () => fixturePromise(() => null),
    watch: () => ({ cancel() {} }),
    isWritablePath: () => true,
    moveToTrash: () => Promise.reject(new Error("no room in the Trash")),
    folder: vfsFolder,
    appDataFolder: vfsAppDataFolder,
  };
  const cfg = { app: "notes", appLabel: "Notes", type: "wrennote", open() {}, vfs, ...more };
  const win = new Window({ frame: { name: "notes-run", document: true } }).child(new Box());
  setDocumentWindowConfig(win, { cfg: cfg as never, file: "ino-7" });
  await mounts.mountExistingWindow(
    win,
    { app: "notes", title: "notes-run", width: 300, height: 200, ...documentWindowConfig(win) },
    null,
  );
  const dispose = () => {
    mounts.dispose();
    system.dispose();
    unbind();
    host.environment.dispose();
  };
  return { win, system, files, vfs, dispose };
}

test("a built document window mounts with its file, so an edited draft asks before it closes", async () => {
  const draft = "/Home/Library/notes/Drafts/Untitled note.wrennote";
  const { win, system, files, vfs, dispose } = await mountedDocument(draft);
  try {
    expect(windowSystem(win).instanceKey()).toBe("ino-7");
    expect(await currentPath(win, vfs)).toBe(draft);
    markDocumentEdited(win);
    // The user's close: the chrome asks, and Cancel keeps the window. Enter
    // presses the first button, which loses nothing.
    const mayClose = requireFixture(
      getWindowClosePrompt(win),
      "document-window-config.test.ts:73: expected getWindowClosePrompt(win)",
    );
    expect(await mayClose()).toBe(false);
    expect(asked).toEqual([
      { message: "Save this draft?", buttons: ["Save…", "Delete", "Cancel"] },
    ]);
    // Nor does a save that gets no name close it.
    answer = "Save…";
    expect(await mayClose()).toBe(false);
    answer = "Delete";
    expect(await mayClose()).toBe(true);
    // Answered Delete, the window leaves and its draft goes to the Trash on
    // the way out. The chrome's path follower then re-marks the leaving
    // window: that must not supersede the close, or the window is never
    // disposed (it stayed closed and mounted).
    const leaving = requireFixture(
      system.prepareDetach(win),
      "document-window-config.test.ts:77: expected system.prepareDetach(win)",
    );
    expect(leaving.current()).toBe(true);
    files.set("ino-7", "/Home/Trash/Untitled note.wrennote");
    setWindowDirty(win, false);
    expect(leaving.current()).toBe(true);
    expect(windowSystem(win).frameState()).toMatchObject({ closed: true, unsaved: true });
  } finally {
    dispose();
  }
});

// Some apps hand the failure on, others only log it once it is reported.
const appSaves = {
  "hands its failure on": (saving: Promise<void> | undefined) => saving,
  "keeps its failure to itself": (saving: Promise<void> | undefined) => saving?.catch(() => {}),
};
test.each(Object.entries(appSaves))(
  "a last save that %s keeps the window when it is the first to fail",
  async (_name, app) => {
    asked.length = 0;
    const notices: string[] = [];
    const restore = setNotifyWorkerTransport({
      show() {
        notices.push("shown");
        return { dismiss: () => notices.push("gone") };
      },
      progress: () => ({ update() {}, done() {}, dismiss() {} }),
    });
    let full = true;
    let ended = 0;
    let saves: DocumentSaves | null = null;
    const { win, dispose } = await mountedDocument("/Home/Documents/Notes/List.wrennote", {
      save: () => app(saves?.save("typed")),
      beforeClose: () => {
        ended++;
      },
      exporter: {
        formats: ["html"],
        recovery: { format: "html", full: false, loses: "its colours" },
        build: () => null,
      },
    });
    try {
      saves = documentSaves(win, () =>
        full
          ? Promise.reject(new Error("no space"))
          : Promise.resolve({ modifiedAt: 1, size: 5 } as FileBase),
      );
      saves.loaded(null, "");
      const mayClose = requireFixture(getWindowClosePrompt(win), "the window's close prompt");
      // Nothing was wrong until now, so nothing is asked: the save decides.
      // The window stays as after Cancel: a rejection nobody takes is a crash.
      expect(await mayClose()).toBe(false);
      expect(asked).toEqual([]);
      expect(notices).toEqual(["shown"]);
      expect(ended).toBe(0);
      // The next close asks, and says what the export is.
      answer = "Cancel";
      expect(await mayClose()).toBe(false);
      expect(asked[0]?.message).toEndWith("This makes a Web Page, not a Notes document.");
      // Given up, a save that fails again does not hold the window.
      answer = "Close Without Saving";
      expect(await mayClose()).toBe(true);
      expect(ended).toBe(1);
      // Once there is room, it closes without a question.
      full = false;
      await saves.save("typed");
      expect(notices).toEqual(["shown", "gone"]);
      expect(await mayClose()).toBe(true);
      expect(asked).toHaveLength(2);
    } finally {
      dispose();
      restore();
    }
  },
);

test("a save that fails without a word from the app does not hold its window for good", async () => {
  asked.length = 0;
  let notices = 0;
  const restore = setNotifyWorkerTransport({
    show() {
      notices++;
      return { dismiss() {} };
    },
    progress: () => ({ update() {}, done() {}, dismiss() {} }),
  });
  const { win, dispose } = await mountedDocument("/Home/Documents/Notes/List.wrennote", {
    save: () => {
      throw new Error("the picture could not be encoded");
    },
    exporter: {
      formats: ["html"],
      recovery: { format: "html", full: false, loses: "its colours" },
      build: () => null,
    },
  });
  try {
    const mayClose = requireFixture(getWindowClosePrompt(win), "the window's close prompt");
    expect(await mayClose()).toBe(false);
    expect(notices).toBe(1);
    expect(asked).toEqual([]);
    answer = "Close Without Saving";
    expect(await mayClose()).toBe(true);
    expect(asked).toHaveLength(1);
  } finally {
    dispose();
    restore();
  }
});

test("a document that was reverted holds what its file does", async () => {
  const { win, vfs, dispose } = await mountedDocument("/Home/Documents/Notes/List.wrennote");
  try {
    Object.assign(vfs, { restoreVersionById: () => Promise.resolve() });
    const saves = documentSaves(win, () => Promise.reject(new Error("nothing is saved")));
    setWindowRevert(win, {
      apply: () => {
        saves.loaded(null, "the old text");
      },
    });
    await restoreDocumentVersion(win, 3, 1);
    expect(isDocumentEdited(win)).toBe(true);
    expect(mayBeUnsaved(win)).toBe(false);
  } finally {
    dispose();
  }
});

test("a deleted draft that cannot go to the Trash lets its window go", async () => {
  const { win, dispose } = await mountedDocument(
    "/Home/Library/notes/Drafts/Untitled note.wrennote",
  );
  try {
    markDocumentEdited(win);
    const close = requireFixture(getWindowCloseAction(win), "the window's close action");
    expect(await close(win)).toBe("continue-default");
  } finally {
    dispose();
  }
});

test("a draft that is deleted closes though its last save fails; one that is kept does not", async () => {
  const close = (confirmed: true | "kept") =>
    authorizeDocumentClose({
      draft: true,
      edited: true,
      confirmDelete: () => Promise.resolve(confirmed),
      save: () => Promise.reject(new Error("no space")),
    }).catch(() => "stays");
  expect(await close(true)).toBe(true);
  expect(await close("kept")).toBe("stays");
});
