// A form's component tray (F16 § 4): its file form round-trips, and when the
// form loads its items exist — made in order, before Load — so a handler
// reads a tray Signal and a Computed over it by name.

import { describe, expect, test } from "bun:test";
import {
  blankForm,
  parseFormRecord,
  formRecord,
  serializeForm,
  setCode,
  validateControlName,
} from "./form-model.ts";
import { blankProject, replaceForm } from "./project-model.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";
import { parseTrayItem, trayItemRecord, trayMakerSource, type TrayItemSpec } from "./tray-model.ts";

const count: TrayItemSpec = {
  id: "t_count",
  kind: "Signal",
  name: "count",
  type: "Num",
  value: "0",
  props: {},
};
const double: TrayItemSpec = {
  id: "t_double",
  kind: "Computed",
  name: "double",
  formula: "count.value * 2",
  props: {},
};
const tick: TrayItemSpec = {
  id: "t_tick",
  kind: "Timer",
  name: "tick",
  props: { interval: 100, enabled: false },
  handlers: { Tick: "ticked" },
};

describe("the file form", () => {
  test("an item's record leaves empty parts out and parses back", () => {
    expect(trayItemRecord(count)).toEqual({
      id: "t_count",
      kind: "Signal",
      name: "count",
      type: "Num",
      value: "0",
    });
    expect(trayItemRecord(tick)).toEqual({
      id: "t_tick",
      kind: "Timer",
      name: "tick",
      props: { interval: 100, enabled: false },
      handlers: { Tick: "ticked" },
    });
    for (const item of [count, double, tick])
      expect(parseTrayItem(trayItemRecord(item), "tray[0]")).toEqual(item);
    expect(() => parseTrayItem({ id: "t", kind: "Signal", name: "Count" }, "tray[0]")).toThrow(
      /valid name/,
    );
  });

  test("a form with a tray writes `tray:` and reads it back; without one, no key; names are the form's", () => {
    const plain = blankForm();
    expect(formRecord(plain)).not.toHaveProperty("tray");
    const doc = { ...plain, tray: [count, double, tick] };
    const record = formRecord(doc);
    expect(record.tray).toEqual([
      trayItemRecord(count),
      trayItemRecord(double),
      trayItemRecord(tick),
    ]);
    expect(parseFormRecord(record as Record<string, unknown>).tray).toEqual([count, double, tick]);
    expect(serializeForm(doc)).toContain("tray:");
    expect(validateControlName(doc, "count")).toMatch(/component named count/);
    expect(validateControlName(doc, "count", "t_count")).toBeNull();
    expect(() =>
      parseFormRecord({
        ...record,
        tray: [trayItemRecord(count), trayItemRecord({ ...double, name: "count" })],
      } as Record<string, unknown>),
    ).toThrow(/named "count"/);
  });

  test("what makes each item when the form loads", () => {
    expect(trayMakerSource(count)).toBe("Signal.new(0)");
    expect(trayMakerSource({ ...count, value: undefined })).toBe("Signal.new(null)");
    expect(trayMakerSource(double)).toBe('Signal.computed(Fn.new { count.value * 2 }, "double")');
    expect(trayMakerSource(tick)).toBe('Timer.new({"interval": 100, "enabled": false})');
  });
});

describe("on the VM", () => {
  test("the items exist before Load; a handler reads the Signal and the Computed by name", async () => {
    let p = blankProject();
    const form = {
      ...setCode(
        p.forms[0]!.doc,
        `import "gui/form" for Form
class Form1 is Form {
  Form_Load() {
    System.print("%(count.value) %(double.value)")
    count.set(21)
    System.print(double.value)
  }
}
`,
      ),
      tray: [count, double],
    };
    p = replaceForm(p, "f_1", form);
    const run = await startRun(wireByName(p));
    try {
      expect(run.vm.errors()).toEqual([]);
      expect(run.vm.output()).toBe("0 0\n42\n");
    } finally {
      run.vm.dispose();
    }
  });
});
