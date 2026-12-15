import { expect, test } from "bun:test";
import {
  dialogTabs,
  dialogTitle,
  existingStartFolder,
  iconName,
  initialTab,
  newTemplates,
  recentRows,
  standaloneRoute,
} from "./document-dialog-model.ts";

const reader = { appLabel: "Viewer", canCreate: false };
const editor = {
  appLabel: "Wrench",
  templates: [{ id: "form", title: "Form App", icon: "window-frame" }],
  sources: [{ id: "installed", label: "Installed Apps" }],
};

test("a reader has no New tab; an editor's sources sit between New and Existing", () => {
  expect(dialogTabs(reader).map((t) => t.value)).toEqual(["existing", "recent"]);
  expect(dialogTabs(editor).map((t) => t.label)).toEqual([
    "New",
    "Installed Apps",
    "Existing",
    "Recent",
  ]);
});

test("New offers the app's templates, else one blank document, never for a reader", () => {
  expect(newTemplates(editor).map((t) => t.id)).toEqual(["form"]);
  expect(newTemplates({ appLabel: "Text" }).map((t) => t.title)).toEqual(["Blank Text Document"]);
  expect(newTemplates(reader)).toEqual([]);
});

test("the dialog opens on New when asked, else Recent when there are recents", () => {
  expect(initialTab(editor, "new", 3)).toBe("new");
  expect(initialTab(reader, "new", 0)).toBe("existing");
  expect(initialTab(editor, "open", 2)).toBe("recent");
  expect(initialTab(editor, "open", 0)).toBe("existing");
});

test("without an Existing tab the dialog lists the rest and opens on a source", () => {
  expect(dialogTabs(reader, false).map((t) => t.value)).toEqual(["recent"]);
  expect(dialogTabs(editor, false).map((t) => t.label)).toEqual([
    "New",
    "Installed Apps",
    "Recent",
  ]);
  expect(initialTab(editor, "open", 0, false)).toBe("source:installed");
  expect(initialTab(editor, "open", 2, false)).toBe("recent");
  expect(initialTab(editor, "new", 0, false)).toBe("new");
});

// The Mac's panels stand alone: what a panel can choose goes to the panel.
test("with standalone panels, Open… is the panel and New… the one new document", () => {
  const text = { appLabel: "Text" };
  const slides = {
    appLabel: "Slide",
    templates: [
      { id: "blank", title: "Blank", icon: "file" },
      { id: "photo", title: "Photo Album", icon: "image" },
    ],
  };
  expect(standaloneRoute(reader, "open")).toBe("panel");
  expect(standaloneRoute(reader, "new")).toBe("panel");
  expect(standaloneRoute(text, "open")).toBe("panel");
  expect(standaloneRoute(text, "new")).toBe("new");
  expect(standaloneRoute(slides, "open")).toBe("panel");
  expect(standaloneRoute(slides, "new")).toBe("dialog");
  // A panel cannot list an app's own sources.
  expect(standaloneRoute(editor, "open")).toBe("dialog");
  expect(standaloneRoute(editor, "new")).toBe("dialog");
});

test("the title says whether the app creates documents", () => {
  expect(dialogTitle(reader)).toBe("Open — Viewer");
  expect(dialogTitle(editor)).toBe("New or Open — Wrench");
});

test("recentRows keeps paths once, newest first, and splits name from folder", () => {
  expect(
    recentRows([
      "/Home/Documents/Bills.wrench",
      "/Home/Documents/Bills.wrench",
      42,
      "relative.pdf",
      "/Top.pdf",
    ]),
  ).toEqual([
    { path: "/Home/Documents/Bills.wrench", name: "Bills.wrench", folder: "/Home/Documents" },
    { path: "/Top.pdf", name: "Top.pdf", folder: "/" },
  ]);
  expect(recentRows(null)).toEqual([]);
});

test("Existing starts beside the newest recent, else in Documents", () => {
  expect(existingStartFolder([], "/Home/Music")).toBe("/Home/Music");
  expect(existingStartFolder(recentRows(["/Home/Projects/A.wrench"]), "/Home/Music")).toBe(
    "/Home/Projects",
  );
});

test("iconName drops the px- prefix", () => {
  expect(iconName("px-archive")).toBe("archive");
  expect(iconName(undefined)).toBe("file");
});
