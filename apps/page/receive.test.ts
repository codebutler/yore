import { expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { isDocumentEdited } from "../../sdk/system/documents.ts";
import { createPageDriver, type PageEntry } from "./driver.ts";
import { buildPageView } from "./view.ts";
import type { RichTextChange } from "../../sdk/gui/rich-text-codec.ts";

const TREE = { nodeType: 11, namespace: null, attributes: {}, childNodes: [] };
const TOP = { path: [], offset: 0 };
const held = (source: string, at?: number) => ({
  source,
  tree: TREE,
  ...(at === undefined ? {} : { at }),
});

/** A page whose editor answers what it received with `answer`. */
function page(isPeer: boolean, answer: () => string | null) {
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "page-receive" } });
  const none = () => {};
  const view = buildPageView(win, {
    onCmd: none,
    onBlockStyle: none,
    onFontFamily: none,
    onFontSize: none,
    onLink: none,
    onFancyText: none,
    onClipart: none,
    onFind: none,
    onReplace: none,
    onPrint: none,
    onShare: none,
    canShare: !isPeer,
    onColor: none,
    onColorOpen: none,
    onShareStatusClick: none,
  });
  host.environment.mount(win);
  const { editor } = view.handle;
  editor.receiveOver = () => Promise.resolve(answer());
  editor.getHtml = () => "";
  editor.plainText = () => "";
  const entry = {
    win,
    view: view.handle,
    driver: null,
    id: isPeer ? null : "page-1",
    path: null,
    surface: null,
    history: null,
    saveTimer: null,
    writable: true,
    isPeer,
    shareMod: null,
    shareInfo: null,
    unfollow: null,
  } as unknown as PageEntry;
  // The load that follows needs a real renderer; what is received does not.
  createPageDriver(entry).ready.catch(none);
  return {
    entry,
    editor,
    end: () => {
      if (entry.saveTimer) clearTimeout(entry.saveTimer);
      view.dispose();
      host.environment.dispose();
    },
  };
}

test("what others wrote is saved soon on the host's side, and a stream of it does not put that off", async () => {
  let answer: string | null = null;
  const { entry, end } = page(false, () => answer);
  try {
    // Not taken in: the user typed on, which is saved by itself.
    expect(await entry.collabReceive({ html: "<p>x</p>" }, held(""))).toBeNull();
    expect(entry.saveTimer).toBeNull();
    answer = "<p>x</p>";
    expect(await entry.collabReceive({ html: "<p>x</p>" }, held(""))).toBe("<p>x</p>");
    const timer = entry.saveTimer;
    expect(timer).not.toBeNull();
    await entry.collabReceive({ html: "<p>xy</p>" }, held("<p>x</p>"));
    expect(entry.saveTimer).toBe(timer);
  } finally {
    end();
  }
});

test("a guest has no file to save it to", async () => {
  const { entry, end } = page(true, () => "<p>x</p>");
  try {
    await entry.collabReceive({ html: "<p>x</p>" }, held(""));
    expect(entry.saveTimer).toBeNull();
  } finally {
    end();
  }
});

test("Replace marks the page as edited, as typing does", () => {
  const { entry, end } = page(false, () => null);
  try {
    expect(isDocumentEdited(entry.win)).toBe(false);
    // (Find calls this after it has replaced.)
    entry.scheduleSaveOnFind?.("Replace All");
    expect(isDocumentEdited(entry.win)).toBe(true);
    expect(entry.saveTimer).not.toBeNull();
  } finally {
    end();
  }
});

test("edits are made where they are, in the tree they are for", async () => {
  const { entry, editor, end } = page(true, () => "whole");
  const made: RichTextChange[] = [];
  let isTaken = true;
  editor.applyChange = (change) => {
    made.push(change);
    return Promise.resolve(
      isTaken
        ? { html: "changed", tree: TREE, at: change.at + 1, selection: { anchor: TOP, focus: TOP } }
        : null,
    );
  };
  const edits = [{ type: "text", path: [0, 0], from: 0, to: 0, text: "x" }] as const;
  try {
    expect(await entry.collabReceive({ tree: TREE, edits }, held("", 7))).toBe("changed");
    expect(made).toEqual([{ at: 7, edits }]);
    // Typed on since, or text is being composed there: they meet again.
    isTaken = false;
    expect(await entry.collabReceive({ tree: TREE, edits }, held("", 7))).toBeNull();
    // Without edits, or a tree to make them in, the page is given whole.
    expect(await entry.collabReceive({ tree: TREE }, held("", 7))).toBe("whole");
    expect(await entry.collabReceive({ tree: TREE, edits }, held(""))).toBe("whole");
    expect(made).toHaveLength(2);
  } finally {
    end();
  }
});
