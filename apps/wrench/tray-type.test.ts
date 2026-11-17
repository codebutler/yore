// A tray item's type, what a connect drag offers from it and the cell its
// picked row is linked through, all read from its kind's declarations and
// the loaded Wren library's class model — never from the kind's name.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { loadWrenLibrary, type WrenLibrary } from "../../sdk/wren/language/library.ts";
import { printType } from "../../sdk/wren/language/types.ts";
import { APP_TABLE } from "../../shell/app-table.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import { TRAY_KINDS_ALL, type TrayItemSpec } from "../../sdk/wren/runtime/tray-model.ts";
import { trayEditor } from "./designer-editors.ts";
import { trayConnectMembers, trayItemType, traySelectionMember } from "./tray-type.ts";

const ROOT = join(import.meta.dir, "../..");
const library: WrenLibrary = await loadWrenLibrary(
  (path) => Bun.file(join(ROOT, path)).text(),
  APP_TABLE as AppsRegistry,
);

const item = (kind: string, more: Partial<TrayItemSpec> = {}): TrayItemSpec => ({
  id: `t_${kind}`,
  kind,
  name: kind.toLowerCase(),
  props: {},
  ...more,
});
const printed = (list: { name: string; type: Parameters<typeof printType>[0] }[] | null) =>
  list?.map((m) => [m.name, printType(m.type)]) ?? null;

describe("a tray item's type and what it offers", () => {
  test("its type is its class with the argument its type or record row gives", () => {
    expect(printType(trayItemType(item("Signal", { type: "Num" })))).toBe("Signal(of Num)");
    expect(printType(trayItemType(item("Computed")))).toBe("Computed(of Any)");
    expect(printType(trayItemType(item("Store", { of: "Contact" })))).toBe("Store(of Contact)");
    expect(printType(trayItemType(item("Timer")))).toBe("Timer");
  });

  test("a connect drag offers the cell itself, or the declared members typed from the class model", () => {
    expect(printed(trayConnectMembers(item("Signal", { type: "Num" }), library.classes))).toEqual([
      ["", "Signal(of Num)"],
    ]);
    expect(printed(trayConnectMembers(item("Store", { of: "Contact" }), library.classes))).toEqual([
      ["items", "Computed(of List(of Contact))"],
      ["count", "Num"],
      ["selection", "Signal(of Contact or Null)"],
      ["state", 'Computed(of "loading" or "ready" or "failed")'],
      ["valid", "Computed(of Bool)"],
    ]);
    // Before the library loads the members are still offered, untyped.
    expect(
      printed(trayConnectMembers(item("Store", { of: "Contact" }), null))?.map(([n]) => n),
    ).toEqual(["items", "count", "selection", "state", "valid"]);
    // A kind that declares nothing: the caller offers its readable properties.
    expect(trayConnectMembers(item("Timer"), library.classes)).toBeNull();
  });

  test("the picked row's cell is the class's Signal of its type parameter", () => {
    expect(traySelectionMember(item("Store", { of: "Contact" }), library.classes)).toBe(
      "selection",
    );
    expect(traySelectionMember(item("Store", { of: "Contact" }), null)).toBeNull();
    expect(traySelectionMember(item("Signal"), library.classes)).toBeNull();
  });

  test("every editor a kind declares is registered", () => {
    const declared = TRAY_KINDS_ALL.filter((k) => k.editor !== undefined);
    expect(declared.map((k) => k.kind)).toEqual(["Store"]);
    for (const k of declared)
      expect([k.kind, trayEditor(k.editor) !== null]).toEqual([k.kind, true]);
    // The record-data editor keeps its rows in the prop the kind declares.
    expect(declared.map((k) => [k.kind, k.editor, k.editorData])).toEqual([
      ["Store", "record-data", "initial"],
    ]);
  });
});
