import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
// A document window built in code (a Wrench made app's document form) is
// mounted with its file: the chrome finds the draft through the window's
// instance key, so closing an edited draft asks "Save this draft?" as a
// Text or Page window does. Mounted without one, Notes closed an edited
// draft without asking.

import { expect, mock, test } from "bun:test";
import { vfsAppDataFolder, vfsFolder } from "../../files/internal/vfs-folders.ts";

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
const { getWindowClosePrompt } = await import("../../windows/internal/window-policy-state.ts");
const { currentPath, markDocumentEdited } = await import("../../documents.ts");
const { setWindowDirty } = await import("../../windows.ts");
const { documentWindowConfig, setDocumentWindowConfig } =
  await import("./document-window-config.ts");

test("a built document window mounts with its file, so an edited draft asks before it closes", async () => {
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
  const draft = "/Home/Library/notes/Drafts/Untitled note.wrennote";
  const files = new Map([["ino-7", draft]]);
  const vfs = {
    pathFor: (id: string) => fixturePromise(() => files.get(id) ?? null),
    stat: () => fixturePromise(() => null),
    statById: () => fixturePromise(() => null),
    watch: () => ({ cancel() {} }),
    isWritablePath: () => true,
    folder: vfsFolder,
    appDataFolder: vfsAppDataFolder,
  };
  const cfg = { app: "notes", appLabel: "Notes", type: "wrennote", open() {}, vfs } as never;
  try {
    const win = new Window({ frame: { name: "notes-run", document: true } }).child(new Box());
    setDocumentWindowConfig(win, { cfg, file: "ino-7" });
    await mounts.mountExistingWindow(
      win,
      { app: "notes", title: "notes-run", width: 300, height: 200, ...documentWindowConfig(win) },
      null,
    );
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
    mounts.dispose();
    system.dispose();
    unbind();
    host.environment.dispose();
  }
});
