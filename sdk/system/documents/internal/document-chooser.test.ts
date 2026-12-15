// Which surface a document app's Open… and New… show depends on the host's
// file panels: the Yore dialog with the picker as its Existing tab when the
// panels can be embedded (YoreOS), else the host's own Open panel for what a
// panel can choose (the Mac's NSOpenPanel in a standalone app).

import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import type { FilePanelHost, FilePanelRequest } from "../../../platform/file-panels.ts";
import type { DocumentCfg } from "../model.ts";
import { chooseDocumentFrom, type DocumentChooserHost } from "./document-chooser.ts";
import type { DocumentDialogRequest } from "./document-dialog.ts";

type DialogAnswer = Awaited<ReturnType<DocumentChooserHost["showDialog"]>>;

function fakeHost(
  embeddable: boolean,
  answers: { panel?: string[] | null; dialog?: DialogAnswer } = {},
) {
  const picks: FilePanelRequest[] = [];
  const dialogs: DocumentDialogRequest[] = [];
  const panels: FilePanelHost = {
    embeddable,
    pick(request) {
      picks.push(request);
      return Promise.resolve(answers.panel ?? null);
    },
    trash: (path) => Promise.resolve(path),
  };
  const host: DocumentChooserHost = {
    panels,
    showDialog(_cfg, request) {
      dialogs.push(request);
      return Promise.resolve(answers.dialog ?? null);
    },
    documentsFolder: "/Users/me/Documents",
  };
  return { host, picks, dialogs };
}

// Amp's Eject.
const music: DocumentCfg = {
  app: "amp",
  appLabel: "Amp",
  canCreate: false,
  fileAccept: "audio/*,.mid,.midi,.rmi",
  startFolder: "/Users/me/Music",
  open: () => {},
};

test("standalone panels: a reader's Open is the host's panel, filtered to its types", async () => {
  const { host, picks, dialogs } = fakeHost(false, { panel: ["/Users/me/Music/a.mid"] });
  const parent = new Window();
  const choice = await chooseDocumentFrom(host, music, { parent, tab: "open", recents: [] });
  expect(choice).toEqual({ kind: "file", path: "/Users/me/Music/a.mid" });
  expect(dialogs).toEqual([]);
  expect(picks).toEqual([
    {
      mode: "file",
      title: "Open",
      okLabel: "Open",
      startPath: "/Users/me/Music",
      types: ["audio/*", ".mid", ".midi", ".rmi"],
      parent,
    },
  ]);
});

test("standalone panels: no parent is a free-standing panel; a cancel chooses nothing", async () => {
  const { host, picks } = fakeHost(false, { panel: null });
  expect(await chooseDocumentFrom(host, music, { parent: null, tab: "open", recents: [] })).toBe(
    null,
  );
  expect(picks[0]?.parent).toBeUndefined();
});

test("standalone panels: Open starts beside the newest recent, else in Documents", async () => {
  const { host, picks } = fakeHost(false);
  const text: DocumentCfg = { app: "text", appLabel: "Text", open: () => {} };
  await chooseDocumentFrom(host, text, {
    parent: null,
    tab: "open",
    recents: ["/Users/me/Notes/a.txt"],
  });
  await chooseDocumentFrom(host, text, { parent: null, tab: "open", recents: [] });
  expect(picks.map((pick) => pick.startPath)).toEqual(["/Users/me/Notes", "/Users/me/Documents"]);
  // An app that opens any file sets no filter.
  expect(picks[0]?.types).toBeUndefined();
});

test("standalone panels: New… makes the app's one new document at once", async () => {
  const { host, picks, dialogs } = fakeHost(false);
  const text: DocumentCfg = { app: "text", appLabel: "Text", open: () => {} };
  const choice = await chooseDocumentFrom(host, text, { parent: null, tab: "new", recents: [] });
  expect(choice).toMatchObject({ kind: "template", template: { id: "blank" } });
  expect(picks).toEqual([]);
  expect(dialogs).toEqual([]);
});

test("standalone panels: sources show the dialog without Existing; its Open… opens the panel", async () => {
  const wrench: DocumentCfg = {
    app: "wrench",
    appLabel: "Wrench",
    sources: [{ id: "installed", label: "Installed Apps", list: () => Promise.resolve([]) }],
    open: () => {},
  };
  const { host, picks, dialogs } = fakeHost(false, {
    dialog: "browse",
    panel: ["/Users/me/Documents/a.wrench"],
  });
  const choice = await chooseDocumentFrom(host, wrench, { parent: null, tab: "open", recents: [] });
  expect(dialogs.map((dialog) => dialog.existing)).toEqual(["button"]);
  expect(picks).toHaveLength(1);
  expect(choice).toEqual({ kind: "file", path: "/Users/me/Documents/a.wrench" });
});

test("embeddable panels (YoreOS): the dialog, with the picker as its Existing tab", async () => {
  const { host, picks, dialogs } = fakeHost(true, {
    dialog: { kind: "file", path: "/Home/Music/a.mid" },
  });
  const signal = new AbortController().signal;
  const choice = await chooseDocumentFrom(host, music, {
    parent: null,
    signal,
    tab: "open",
    recents: ["/Home/Music/b.mid"],
  });
  expect(choice).toEqual({ kind: "file", path: "/Home/Music/a.mid" });
  expect(picks).toEqual([]);
  expect(dialogs).toEqual([
    { parent: null, signal, tab: "open", recents: ["/Home/Music/b.mid"], existing: "tab" },
  ]);
});

// Apps start chooseDocument from a click without waiting on it (Amp's Eject),
// so a dialog that cannot be shown must be said, never become a rejection:
// in a standalone app an unhandled rejection ends the process.
test("chooseDocument reports a dialog it cannot show and resolves false", async () => {
  const { chooseDocument } = await import("../../documents.ts");
  const { bindFilePanelHost } = await import("../../../platform/file-panels.ts");
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  try {
    // Nothing bound at all.
    expect(await chooseDocument(music)).toBe(false);
    // Panels bound, but the rest of the desktop is not.
    const release = bindFilePanelHost(fakeHost(true).host.panels);
    try {
      expect(await chooseDocument(music)).toBe(false);
    } finally {
      release();
    }
  } finally {
    console.error = original;
  }
  const failures = errors.filter((args) => String(args[0]).includes("Open dialog failed"));
  expect(failures.map((args) => String(args[1]))).toEqual([
    "Error: File panels are not bound",
    "Error: Desktop filesystem is not bound",
  ]);
});
