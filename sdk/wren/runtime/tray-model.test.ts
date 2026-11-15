import { required as requireFixture } from "../../std/testing/required.ts";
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
import {
  TRAY_KINDS_ALL,
  parseTrayItem,
  trayItemRecord,
  trayKindDefaults,
  trayMakerSource,
  type TrayItemSpec,
} from "./tray-model.ts";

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
    expect(
      trayMakerSource({
        id: "t_items",
        kind: "Store",
        name: "items",
        of: "Todo",
        props: { initial: '[{"text":"First","done":false}]' },
      }),
    ).toContain('.seed([{"text":"First","done":false}])');
  });
});

describe("the catalog", () => {
  test("the intrinsic kinds, then every @wren-tray class with its rows and events", () => {
    expect(TRAY_KINDS_ALL.map((k) => k.kind)).toEqual([
      "Signal",
      "Computed",
      "Store",
      "Share",
      "Timer",
    ]);
    const timer = requireFixture(
      TRAY_KINDS_ALL.find((k) => k.kind === "Timer"),
      'tray-model.test.ts:120: expected TRAY_KINDS_ALL.find((k) => k.kind === "Timer")',
    );
    expect(timer.icon).toBe("clock");
    expect(timer.rows.map((r) => [r.key, r.kind])).toEqual([
      ["enabled", "boolean"],
      ["interval", "number"],
    ]);
    expect(timer.events.map((e) => e.name)).toEqual(["Tick"]);
    expect(trayKindDefaults("Timer")).toEqual({ enabled: true, interval: 1000 });
    expect(trayKindDefaults("Signal")).toEqual({});
  });
});

describe("on the VM", () => {
  test("the items exist before Load; a handler reads the Signal and the Computed by name", async () => {
    let p = blankProject();
    const form = {
      ...setCode(
        p.forms[0].doc,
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
      await run.vm.dispose();
    }
  });

  test("a Timer item is made from its rows, and its Tick reaches the wired handler", async () => {
    let p = blankProject();
    const form = {
      ...setCode(
        p.forms[0].doc,
        `import "gui/form" for Form
class Form1 is Form {
  Form_Load() { System.print("%(tick.interval) %(tick.enabled)") }
  ticked(e) {
    System.print("tick")
    tick.cancel()
  }
}
`,
      ),
      tray: [{ ...tick, props: { interval: 20, enabled: true } }],
    };
    p = replaceForm(p, "f_1", form);
    const run = await startRun(wireByName(p));
    try {
      expect(run.vm.errors()).toEqual([]);
      expect(run.vm.output()).toBe("20 true\n");
      // The test run's Timer double (Timer.new is a host constructor): the
      // item is a "timer" of the form's, and `tick` fires its Tick blocks.
      const [timer] = run.timers();
      expect(timer).toMatchObject({ kind: "timer", ms: 20, enabled: true, formId: "f_1" });
      await run.tick(timer.id);
      expect(run.vm.output()).toBe("20 true\ntick\n");
      expect(run.vm.errors()).toEqual([]);
      // ticked cancelled it.
      expect(run.timers()).toEqual([]);
    } finally {
      await run.vm.dispose();
    }
  });
});

describe("editing the tray", () => {
  test("add names like a control, rename shares the namespace, fields and handlers set, remove drops", async () => {
    const {
      addTrayItem,
      renameTrayItem,
      setTrayField,
      setTrayHandler,
      removeTrayItems,
      trayItemById,
      nextTrayName,
    } = await import("./form-model.ts");
    let doc = blankForm();
    expect(nextTrayName("Signal", doc)).toBe("signal1");
    const a = addTrayItem(doc, "Signal");
    doc = a.doc;
    expect(a.item).toMatchObject({ kind: "Signal", name: "signal1", props: {} });
    expect(nextTrayName("Signal", doc)).toBe("signal2");
    const t = addTrayItem(doc, "Timer", { name: "tick" });
    doc = t.doc;
    // A generated kind starts at its rows' defaults.
    expect(t.item.props).toEqual({ enabled: true, interval: 1000 });
    expect(trayItemById(doc, t.item.id)).toBe(t.item);
    // Rename: the control namespace (a control may not take a tray name).
    doc = renameTrayItem(doc, a.item.id, "count");
    expect(
      requireFixture(
        trayItemById(doc, a.item.id),
        "tray-model.test.ts:221: expected trayItemById(doc, a.item.id)",
      ).name,
    ).toBe("count");
    expect(() => renameTrayItem(doc, t.item.id, "count")).toThrow(/already a component/);
    expect(validateControlName(doc, "tick")).toMatch(/already a component/);
    // Fields: a Signal's type and value; a Timer's props; an unchanged write is identity.
    doc = setTrayField(doc, a.item.id, "type", "Num");
    doc = setTrayField(doc, a.item.id, "value", "0");
    expect(trayItemById(doc, a.item.id)).toMatchObject({ type: "Num", value: "0" });
    expect(setTrayField(doc, a.item.id, "value", "0")).toBe(doc);
    doc = setTrayField(doc, t.item.id, "interval", 100);
    doc = setTrayField(doc, t.item.id, "enabled", false);
    expect(
      requireFixture(
        trayItemById(doc, t.item.id),
        "tray-model.test.ts:231: expected trayItemById(doc, t.item.id)",
      ).props,
    ).toEqual({ enabled: false, interval: 100 });
    // An empty type/value clears the key, so the file leaves it out.
    doc = setTrayField(doc, a.item.id, "type", "");
    expect(
      "type" in
        requireFixture(
          trayItemById(doc, a.item.id),
          "tray-model.test.ts:234: expected trayItemById(doc, a.item.id)",
        ),
    ).toBe(false);
    // Handlers as a control's; null unwires.
    doc = setTrayHandler(doc, t.item.id, "Tick", "ticked");
    expect(
      requireFixture(
        trayItemById(doc, t.item.id),
        "tray-model.test.ts:237: expected trayItemById(doc, t.item.id)",
      ).handlers,
    ).toEqual({ Tick: "ticked" });
    doc = setTrayHandler(doc, t.item.id, "Tick", null);
    expect(
      requireFixture(
        trayItemById(doc, t.item.id),
        "tray-model.test.ts:239: expected trayItemById(doc, t.item.id)",
      ).handlers,
    ).toBeUndefined();
    // The whole thing round-trips byte-stable.
    const text = serializeForm(doc);
    expect(serializeForm(parseFormRecord(formRecord(doc) as never, "f"))).toBe(text);
    // Remove.
    doc = removeTrayItems(doc, [a.item.id, t.item.id]);
    expect(doc.tray).toBeUndefined();
    expect(removeTrayItems(doc, ["nope"])).toBe(doc);
  });
});
