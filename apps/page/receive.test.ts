import { expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { isDocumentEdited } from "../../sdk/system/documents.ts";
import { createPageDriver, type PageEntry } from "./driver.ts";
import { buildPageView } from "./view.ts";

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
    expect(await entry.collabReceive({ html: "<p>x</p>" }, "")).toBeNull();
    expect(entry.saveTimer).toBeNull();
    answer = "<p>x</p>";
    expect(await entry.collabReceive({ html: "<p>x</p>" }, "")).toBe("<p>x</p>");
    const timer = entry.saveTimer;
    expect(timer).not.toBeNull();
    await entry.collabReceive({ html: "<p>xy</p>" }, "<p>x</p>");
    expect(entry.saveTimer).toBe(timer);
  } finally {
    end();
  }
});

test("a guest has no file to save it to", async () => {
  const { entry, end } = page(true, () => "<p>x</p>");
  try {
    await entry.collabReceive({ html: "<p>x</p>" }, "");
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
