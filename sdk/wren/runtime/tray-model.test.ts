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
  trayDropSource,
  trayImports,
  trayMakerSource,
  type TrayItemSpec,
  type TrayKindSpec,
} from "./tray-model.ts";
import { createFakes } from "./testing/fakes.ts";
import { WREN_TRAY_KINDS } from "../generated/tray/index.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { wrenTrayDeclarations } from "../gen/tray-kinds.ts";
import { createTestVM } from "../test-vm.ts";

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

  test("what makes each item when the form loads: its kind's maker, its rows as their roles say", () => {
    expect(trayMakerSource(count)).toBe('Signal.tray_({"name": "count", "value": (0)})');
    expect(trayMakerSource({ ...count, value: undefined })).toBe(
      'Signal.tray_({"name": "count", "value": null})',
    );
    expect(trayMakerSource(double)).toBe(
      'Computed.tray_({"name": "double", "formula": Fn.new { count.value * 2 }})',
    );
    expect(trayMakerSource(tick)).toBe('Timer.new({"interval": 100, "enabled": false})');
    const items: TrayItemSpec = {
      id: "t_items",
      kind: "Store",
      name: "items",
      of: "Todo",
      props: { initial: '[{"text":"First","done":false}]', persist: " /Home/a.json ", share: "s" },
    };
    expect(trayMakerSource(items)).toBe(
      'Store.tray_({"name": "items", "of": Todo, "persist": " /Home/a.json ", "share": s, "initial": "[{\\"text\\":\\"First\\",\\"done\\":false}]"})',
    );
    // A record row that is not a class name, and a component row that is not
    // a name, never reach the source as code.
    expect(trayMakerSource({ ...items, of: "Todo()" })).toContain('"of": null');
    expect(trayMakerSource({ ...items, props: { share: "a.b" } })).toBe(
      'Fiber.abort("items: the Share row names a component of the form (share), not an expression.")',
    );
    expect(
      trayMakerSource({
        id: "t_s",
        kind: "Share",
        name: "s",
        props: { invite: "", session: "%x" },
      }),
    ).toBe(
      'Share.tray_({"name": "s", "session": "\\%x", "invite": WrenchTray_.invite_(this, "")})',
    );
    expect(trayMakerSource({ id: "t_s", kind: "Share", name: "s", props: {} })).toBe(
      'Share.tray_({"name": "s", "session": WrenchTray_.ownerName_(this), "invite": WrenchTray_.invite_(this, "")})',
    );
  });
});

/** The intrinsic kinds as the hand-written catalog had them before they
 *  became Wren declarations (Task 10): what the declarations must give. */
const INTRINSIC_KINDS = [
  {
    kind: "Signal",
    label: "Signal",
    icon: "cellular-signal-3",
    description:
      "A cell: a value the form's code reads with .value and sets with .set(v), and that a property can follow (and, two ways, write back to).",
    module: "std/signal",
    className: "Signal",
    rows: [
      {
        key: "type",
        label: "Type",
        kind: "text",
        description:
          "What it holds, in the type notation (Num, String, List(of Todo)); empty: anything.",
      },
      {
        key: "value",
        label: "Value",
        kind: "text",
        description: 'What it starts at when the form loads: a Wren expression (0, [], "Ada").',
      },
    ],
    events: [],
  },
  {
    kind: "Computed",
    label: "Computed",
    icon: "chart-line",
    description:
      "A formula: a value worked out from cells and other formulas, and again whenever they change. The form's code reads it with .value.",
    module: "std/signal",
    className: "Computed",
    rows: [
      {
        key: "formula",
        label: "Formula",
        kind: "text",
        description:
          "A Wren expression in the form's scope (todos.value.count {|t| !t.done.value }); the form's controls, cells and formulas are in reach by name.",
      },
      {
        key: "type",
        label: "Type",
        kind: "text",
        description: "What the formula gives, in the type notation; empty: whatever it returns.",
      },
    ],
    events: [],
  },
  {
    kind: "Store",
    label: "Store",
    icon: "archive",
    description:
      "The form's records, kept live: a list of one of the project's Records that a Repeater's Items, a count label and a selection follow, saved to a file, with undo in the window's History.",
    module: "lib/store",
    className: "Store",
    rows: [
      {
        key: "of",
        label: "Of",
        kind: "text",
        description: "The Record it holds (Todo): one of the project's Records.",
      },
      {
        key: "persist",
        label: "Persist",
        kind: "path",
        description:
          "The file it keeps its records in, as a JSON list: a name (Todos.json) is a file in the program's own data folder, a path from / is that file; empty: kept in memory for the run only.",
      },
      {
        key: "share",
        label: "Share",
        kind: "text",
        description:
          "A Share component of this form (its name) to mirror the records through, so everyone in its session holds them: the list is named after this Store. Empty: not shared.",
      },
    ],
    events: [
      {
        name: "Ready",
        params: ["e"],
        description: "The Store has read its file (or has no file) and can be changed.",
        sample: null,
      },
      {
        name: "Failed",
        params: ["e"],
        description: "The Store could not read its file; e is why.",
        sample: "String",
      },
    ],
    dispose: "dispose",
  },
  {
    kind: "Share",
    label: "Share",
    icon: "user-plus",
    description:
      "A YoreLink session the form hosts when it loads (or joins, with an invite in its Invite row): its state, members and whether it can edit as cells a formula follows; a Store shares its records through it. The running form's title palette has Share…, which shows the session's invite window.",
    module: "lib/share",
    className: "Share",
    rows: [
      {
        key: "session",
        label: "Session",
        kind: "text",
        description:
          "The session's name, shown to the people who join (the form's name when empty).",
      },
      {
        key: "invite",
        label: "Invite",
        kind: "text",
        description:
          "An invite (yorelink:join?…) to join instead of hosting; empty: host. A made app opened with an invite joins it here.",
      },
    ],
    events: [],
    dispose: "leave",
  },
];

/** A declared kind as the old catalog spelt it: no declaration-only parts. */
function asCatalogued(kind: TrayKindSpec): Record<string, unknown> {
  const declarationOnly = new Set([
    "make",
    "editor",
    "editorData",
    "history",
    "command",
    "connect",
    "items",
  ]);
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(kind).filter(([key]) => !declarationOnly.has(key)),
  );
  out.rows = kind.rows.map((row) => {
    const plain: Record<string, unknown> = { ...row };
    delete plain.role;
    return plain;
  });
  return out;
}

describe("the catalog", () => {
  test("the Wren declarations give the intrinsic kinds the catalog wrote by hand", () => {
    expect(WREN_TRAY_KINDS.map(asCatalogued)).toEqual(INTRINSIC_KINDS);
    expect(TRAY_KINDS_ALL.slice(0, 4).map(asCatalogued)).toEqual(INTRINSIC_KINDS);
  });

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

describe("unload and imports come from the kinds' declarations", () => {
  /** A generated kind under another name, letting go with its own member. */
  const ticker: TrayKindSpec = {
    kind: "Ticker",
    label: "Ticker",
    icon: "clock",
    description: "A fixture.",
    module: "fixture/ticker",
    className: "Ticker",
    rows: [],
    events: [],
    dispose: "halt",
  };
  const quiet: TrayKindSpec = { ...ticker, kind: "Quiet", className: "Quiet", dispose: undefined };
  const kinds = [...TRAY_KINDS_ALL, ticker, quiet];
  const item = (id: string, kind: string): TrayItemSpec => ({ id, kind, name: id, props: {} });

  test("trayDrop_ lets each item go by its kind's declared member, newest first", () => {
    expect(
      trayDropSource(
        [item("a", "Ticker"), item("b", "Quiet"), item("c", "Signal"), item("d", "Ticker")],
        kinds,
      ),
    ).toBe('[["d", Fn.new {|item| item.halt() }], ["a", Fn.new {|item| item.halt() }]]');
    expect(trayDropSource([item("q", "Quiet")], kinds)).toBe("[]");
    // The shipped kinds: Timer's from @wren-tray-dispose, Store's and
    // Share's from their #trayDispose.
    expect(TRAY_KINDS_ALL.map((k) => [k.kind, k.dispose ?? null])).toEqual([
      ["Signal", null],
      ["Computed", null],
      ["Store", "dispose"],
      ["Share", "leave"],
      ["Timer", "cancel"],
    ]);
  });

  test("a generated kind's import is its declared module and class, once", () => {
    expect(
      trayImports([item("a", "Ticker"), item("b", "Ticker"), item("c", "Quiet")], kinds),
    ).toEqual(['import "fixture/ticker" for Ticker', 'import "fixture/ticker" for Quiet']);
    expect(trayImports([item("t", "Timer")])).toEqual(['import "std/timers" for Timer']);
    // Every kind's, the Wren-declared ones too, with its module's #items
    // classes; less what the unit imports already.
    expect(
      trayImports([item("s", "Signal"), item("s2", "Store")], kinds, ["Signal", "Computed"]),
    ).toEqual(['import "lib/store" for Store', 'import "lib/store" for Query']);
    expect(trayImports([item("s", "Signal")])).toEqual(['import "std/signal" for Signal']);
  });
});

describe("on the VM", () => {
  test("the items exist before Load; a handler reads the Signal and the Computed by name", async () => {
    let p = blankProject();
    const form = {
      ...setCode(
        p.forms[0].doc,
        `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() {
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
        `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("%(tick.interval) %(tick.enabled)") }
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

describe("unloading lets the items go", () => {
  /** A form with a Timer (Tick prints "tick") and a persisted Store holding
   *  one unsaved record, in either tray order. */
  async function notesRun(timerFirst: boolean) {
    const store: TrayItemSpec = {
      id: "t_notes",
      kind: "Store",
      name: "notes",
      of: "Note",
      props: { persist: "/Home/Documents/notes.json" },
    };
    const timer: TrayItemSpec = { ...tick, props: { interval: 50, enabled: true } };
    const doc = {
      ...setCode(
        blankForm(),
        'import "gui/toolkit" for Window\nclass Window1 is Window {\n  ticked(e) { System.print("tick") }\n}\n',
      ),
      tray: timerFirst ? [timer, store] : [store, timer],
    };
    const p = {
      ...replaceForm(blankProject(), "f_1", doc),
      records: [
        { id: "r_note", name: "Note", fields: [{ name: "text", type: "String" }], rules: [] },
      ],
    };
    const fakes = createFakes();
    const run = await startRun(p, { fakes });
    await run.vm.interpret('Windows.Window1.notes.add(Note.new("milk"))', { library: true });
    await run.settled();
    expect(
      run
        .timers()
        .map((t) => t.kind)
        .sort(),
    ).toEqual(["after", "timer"]);
    return { run, fakes };
  }

  // Closing the form cancels the Timer (its @wren-tray-dispose) and the
  // Store writes its pending save (its dispose), whichever was made first.
  for (const timerFirst of [true, false])
    test(`a Timer ${timerFirst ? "before" : "after"} a Store: cancelled, and the save written`, async () => {
      const { run, fakes } = await notesRun(timerFirst);
      try {
        await run.close();
        expect(run.vm.errors()).toEqual([]);
        expect(run.timers()).toEqual([]);
        expect(fakes.files.read("/Home/Documents/notes.json")).toContain("milk");
        expect(run.vm.output()).toBe("");
      } finally {
        await run.vm.dispose();
      }
    });

  // The Store's unload save is a file write the program waits on; a Tick
  // that comes due meanwhile does not reach the unloading form, whichever
  // item was made first (made first, the Timer is still armed then: its
  // block runs, and raises nothing; made last, it is already cancelled).
  for (const timerFirst of [true, false])
    test(`a Tick due during the unload save (Timer ${timerFirst ? "before" : "after"} the Store) is not raised`, async () => {
      const { run, fakes } = await notesRun(timerFirst);
      const timer = requireFixture(
        run.timers().find((t) => t.kind === "timer"),
        'tray-model.test.ts:491: expected run.timers().find((t) => t.kind === "timer")',
      );
      // A holder, not a `let`: the write callback assigns it after the
      // checker has narrowed a local to null.
      const tick: { firing: Promise<string> | null } = { firing: null };
      fakes.files.onNext("write", () => {
        tick.firing = run.tick(timer.id).then(
          (result) => `ticked:${String(result)}`,
          (error: unknown) => `refused:${error instanceof Error ? error.message : String(error)}`,
        );
      });
      try {
        await run.close();
        expect(tick.firing).not.toBeNull();
        expect(await requireFixture(tick.firing, "tray-model.test.ts:502: expected firing")).toBe(
          timerFirst ? "ticked:0" : `refused:timer ${String(timer.id)} is not armed`,
        );
        expect(run.vm.errors()).toEqual([]);
        expect(run.vm.output()).toBe("");
        expect(run.timers()).toEqual([]);
        expect(fakes.files.read("/Home/Documents/notes.json")).toContain("milk");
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

describe("a kind is its class's declarations, under any name", () => {
  // Signal's own #tray attributes, copied verbatim onto a fixture class in
  // a module of its own: nothing in the runtime knows the name Cell.
  const signal = readFileSync(join(import.meta.dir, "../../std/signal.wren"), "utf8");
  const declared = signal.slice(signal.indexOf("#tray("), signal.indexOf("class Signal(of T) {"));
  const CELL = `${declared}class Cell(of T) {
  construct new(v) { _v = v }
  static tray_(rows) { Cell.new(rows["value"]) }
  value { _v }
}
`;
  const decl = wrenTrayDeclarations([
    { module: "fixture/cell", file: "fixture/cell.wren", source: CELL },
  ]);
  const cell = decl.kinds[0];
  const kinds = [...TRAY_KINDS_ALL, cell];
  const signalKind = requireFixture(
    TRAY_KINDS_ALL.find((k) => k.kind === "Signal"),
    'tray-model.test.ts:610: expected TRAY_KINDS_ALL.find((k) => k.kind === "Signal")',
  );

  test("it appears in the catalog as Signal does, with its own name and module", () => {
    expect(decl.problems).toEqual([]);
    expect(cell).toEqual({
      ...signalKind,
      kind: "Cell",
      className: "Cell",
      module: "fixture/cell",
    });
  });

  test("its item is made, imported and let go exactly as a Signal's", async () => {
    const as = (kind: string): TrayItemSpec => ({ ...count, kind });
    expect(trayMakerSource(as("Cell"), kinds)).toBe(
      trayMakerSource(as("Signal"), kinds).replace("Signal.", "Cell."),
    );
    expect(trayImports([as("Cell")], kinds)).toEqual(['import "fixture/cell" for Cell']);
    expect(trayDropSource([as("Cell")], kinds)).toBe(trayDropSource([as("Signal")], kinds));
    const vm = await createTestVM({ stdlib: true, modules: { "fixture/cell": CELL } });
    try {
      const made = (kind: string) =>
        `System.print(${trayMakerSource({ ...as(kind), value: "20 + 1" }, kinds)}.value)`;
      expect(
        await vm.interpret(
          [...trayImports([as("Cell"), as("Signal")], kinds), made("Cell"), made("Signal")].join(
            "\n",
          ),
        ),
      ).toBe(0);
      expect(vm.output()).toBe("21\n21\n");
    } finally {
      await vm.dispose();
    }
  });
});
