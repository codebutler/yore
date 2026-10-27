import { expect, test } from "bun:test";
import {
  dialogTabs,
  dialogTitle,
  existingStartFolder,
  iconName,
  initialTab,
  newTemplates,
  recentRows,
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
  expect(existingStartFolder([])).toBe("/Home/Documents");
  expect(existingStartFolder([], "/Home/Music")).toBe("/Home/Music");
  expect(existingStartFolder(recentRows(["/Home/Projects/A.wrench"]))).toBe("/Home/Projects");
});

test("iconName drops the px- prefix", () => {
  expect(iconName("px-archive")).toBe("archive");
  expect(iconName(undefined)).toBe("file");
});
