import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildSheetView, type SheetViewOpts } from "./view.ts";

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "sheet-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "sheet-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function opts(over: Partial<SheetViewOpts> = {}): SheetViewOpts {
  return {
    onCmd: () => {},
    onFmt: () => {},
    onStructure: () => {},
    onClipart: () => {},
    onFancyText: () => {},
    onShare: () => {},
    canShare: true,
    onShareStatusClick: () => {},
    ...over,
  };
}

const IDS = [
  "sheet.bold",
  "sheet.italic",
  "sheet.align-left",
  "sheet.align-center",
  "sheet.align-right",
  "sheet.format-number",
  "sheet.format-currency",
  "sheet.format-percent",
  "sheet.insert-row",
  "sheet.insert-column",
  "sheet.delete-row",
  "sheet.delete-column",
  "sheet.fancy-text",
  "sheet.clipart",
  "sheet.share",
];

test("Sheet declares its commands, a title list and the default toolbar", () => {
  const view = buildSheetView(recordingWindow(), opts());
  const win = view.handle.root;
  const ids = win.commands().map((c) => c.id);
  for (const id of IDS) expect(ids).toContain(id);
  expect(win.getTitleCommands()).toEqual(["sheet.share"]);
  expect(win.toolbarEntries()).toEqual([
    "sheet.cell-ref",
    "separator",
    "sheet.bold",
    "sheet.italic",
    "separator",
    "sheet.align-left",
    "sheet.align-center",
    "sheet.align-right",
    "separator",
    "sheet.format-number",
    "sheet.format-currency",
    "sheet.format-percent",
    "separator",
    "sheet.insert-row",
    "sheet.insert-column",
    "sheet.delete-row",
    "sheet.delete-column",
    "separator",
    "sheet.fancy-text",
    "sheet.clipart",
  ]);
  expect(win.toolbarItems().map((item) => item.id)).toEqual(["sheet.cell-ref"]);
  expect(win.command("sheet.bold")?.getGroup()).toBe("Format");
  expect(win.command("sheet.insert-row")?.getGroup()).toBe("Structure");
  expect(win.command("sheet.clipart")?.getGroup()).toBe("Insert");
  expect(win.command("sheet.format-number")?.getIcon()).toBe("hash");
  expect(win.command("sheet.format-currency")?.getIcon()).toBe("dollar");
  expect(win.command("sheet.format-percent")?.getIcon()).toBe("percent");
  expect(win.command("sheet.share")?.getIcon()).toBe("handshake");
  expect(win.command("sheet.share")?.getGroup()).toBe("Share");
  expect(win.command("sheet.insert-row")?.getShortcuts()).toEqual(["mod+alt+="]);
  expect(win.command("sheet.delete-column")?.getShortcuts()).toEqual(["mod+alt+shift+-"]);
  view.dispose();
});

test("the titlebar menu row is gone from the document config", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).not.toContain("extraMenuItems");
});

test("a style or format command is checked from the active cell", () => {
  const view = buildSheetView(recordingWindow(), opts());
  const win = view.handle.root;
  expect(win.command("sheet.bold")?.isChecked()).toBe(false);
  view.handle.setActiveButtons(new Set(["bold", "alignCenter", "fmt:currency"]));
  expect(win.command("sheet.bold")?.isChecked()).toBe(true);
  expect(win.command("sheet.align-center")?.isChecked()).toBe(true);
  expect(win.command("sheet.format-currency")?.isChecked()).toBe(true);
  expect(win.command("sheet.italic")?.isChecked()).toBe(false);
  expect(win.command("sheet.format-number")?.isChecked()).toBe(false);
  // Structure and insert commands are not toggles.
  expect(win.command("sheet.insert-row")?.isChecked()).toBeNull();
  view.dispose();
});

test("the YoreLink command follows whether the document is shared", () => {
  const view = buildSheetView(recordingWindow(), opts());
  const share = requiredFixtureValue(
    view.handle.root.command("sheet.share"),
    'the YoreLink command follows whether the document is shared requires view.root.command("sheet.share")',
  );
  expect(share.getLabel()).toBe("YoreLink…");
  view.handle.setSharing(true);
  expect(share.getLabel()).toBe("Stop YoreLink");
  view.handle.setSharing(false);
  expect(share.getLabel()).toBe("YoreLink…");
  view.dispose();
});

test("a joining peer's window has the same commands but no YoreLink one, and no doc.*", () => {
  const view = buildSheetView(recordingWindow(), opts({ canShare: false }));
  const win = view.handle.root;
  expect(win.command("sheet.share")).toBeNull();
  expect(win.commands().some((c) => c.id.startsWith("doc."))).toBe(false);
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.command("sheet.bold")).toBeDefined();
  view.dispose();
});
