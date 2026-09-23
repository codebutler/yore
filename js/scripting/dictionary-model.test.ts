import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  buildDictionaryTree,
  buildDictionaryGroups,
  buildAppSymbols,
  buildCompletionScope,
  parseWrenSymbols,
  type AppsRegistry,
} from "./dictionary-model.ts";
import { hostSource } from "../wren/host-source.ts";
import { emitWren } from "../wren/bindings/emit-wren.ts";
import { STDLIB_SERVICES } from "../wren/stdlib/services.ts";

describe("buildDictionaryTree", () => {
  test("always includes the Standard Suite group, open by default, first", () => {
    const tree = buildDictionaryTree({});
    expect(tree.length).toBe(1);
    expect(tree[0]?.id).toBe("__standard__");
    expect(tree[0]?.label).toBe("Standard Suite");
    expect(tree[0]?.defaultOpen).toBe(true);
    // 1 subhead + 10 verbs + 1 grouphead + 1 folder-action row.
    expect(tree[0]?.items.length).toBe(13);
  });

  test("apps with no verbs/events are omitted", () => {
    const apps: AppsRegistry = { silent: { label: "Silent" } };
    expect(buildDictionaryGroups(apps)).toEqual([]);
  });

  test("an app with a verb gets a Verbs section with a snippet", () => {
    const apps: AppsRegistry = {
      mail: {
        label: "Mail",
        icon: "px-mail",
        verbs: {
          compose: { description: "Open a compose window.", args: { to: "string" } },
        },
      },
    };
    const groups = buildDictionaryGroups(apps);
    expect(groups.length).toBe(1);
    const group = groups[0]!;
    expect(group.id).toBe("mail");
    expect(group.icon).toBe("mail"); // "px-" prefix stripped
    expect(group.defaultOpen).toBe(false);
    const grouphead = group.items.find((i) => i.kind === "grouphead");
    expect(grouphead).toEqual({ kind: "grouphead", text: "Verbs" });
    const row = group.items.find((i) => i.kind === "row");
    expect(row?.kind).toBe("row");
    if (row?.kind === "row") {
      expect(row.sig).toBe("Mail.compose({to?})".replace("?", "")); // no optional marker
      expect(row.snippet.text).toContain("Mail.compose(");
    }
  });

  test("an app with an event gets an Events section", () => {
    const apps: AppsRegistry = {
      buddies: {
        label: "Buddies",
        events: {
          received: { description: "A message arrived.", payload: { from: "string" } },
        },
      },
    };
    const groups = buildDictionaryGroups(apps);
    const group = groups[0]!;
    const grouphead = group.items.find((i) => i.kind === "grouphead" && i.text === "Events");
    expect(grouphead).toBeDefined();
    const row = group.items.find((i) => i.kind === "row");
    expect(row?.kind).toBe("row");
    if (row?.kind === "row") {
      expect(row.sig).toBe('Bus.on("buddies.received")');
    }
  });

  test("default icon falls back to px-app", () => {
    const apps: AppsRegistry = { x: { label: "X", verbs: { go: {} } } };
    const groups = buildDictionaryGroups(apps);
    expect(groups[0]?.icon).toBe("app");
  });
});

describe("parseWrenSymbols", () => {
  test("reads static methods and getters out of a class body", () => {
    const symbols = parseWrenSymbols(`
class Time {
  static now { Host.callJSON("time.now", null) }
  static sleep(ms) {
    Ensure.num(ms, "ms")
    return Host.callJSON("time.sleep", ms)
  }
}
`);
    expect(symbols).toEqual([
      {
        name: "Time",
        kind: "class",
        members: [
          { name: "now", kind: "property", detail: "now" },
          { name: "sleep", kind: "method", detail: "static sleep(ms)" },
        ],
      },
    ]);
  });

  test("ignores statements inside method bodies", () => {
    const symbols = parseWrenSymbols(`
class Bus {
  static emit(topic, payload) {
    var r = Host.callJSON("bus.emit", topic)
    if (r is Map && r.containsKey("__appErr")) {
      Fiber.abort("nope")
    }
    for (x in r) {
      System.print(x)
    }
  }
}
`);
    expect(symbols[0]!.members.map((m) => m.name)).toEqual(["emit"]);
  });

  test("is not fooled by braces or class keywords inside literals and comments", () => {
    const symbols = parseWrenSymbols(`
// class Ghost {
class Real {
  static shout(s) { System.print("} class Nope { %(s)") }
}
`);
    expect(symbols.map((s) => s.name)).toEqual(["Real"]);
    expect(symbols[0]!.members.map((m) => m.name)).toEqual(["shout"]);
  });

  test("reads foreign declarations that have no body", () => {
    const symbols = parseWrenSymbols(`
class Host {
  foreign static call(name, arg)
  static callJSON(name, arg) { JSON.parse(Host.call(name, JSON.stringify(arg))) }
}
`);
    expect(symbols[0]!.members.map((m) => m.name)).toEqual(["call", "callJSON"]);
  });

  test("collapses Wren's arity overloads into one row", () => {
    const symbols = parseWrenSymbols(`
class Dialog {
  static alert(message) { 1 }
  static alert(message, title) { 2 }
}
`);
    expect(symbols[0]!.members).toEqual([
      { name: "alert", kind: "method", detail: "static alert(message)" },
    ]);
  });

  test("drops private members and private classes", () => {
    const symbols = parseWrenSymbols(`
class App {
  static invoke_(name, arg) { 1 }
  static launch(id) { 2 }
}
class BusDispatch_ {
  static register(fn) { 1 }
}
`);
    expect(symbols.map((s) => s.name)).toEqual(["App"]);
    expect(symbols[0]!.members.map((m) => m.name)).toEqual(["launch"]);
  });

  test("includePrivate keeps private classes for stack-frame names", () => {
    const symbols = parseWrenSymbols(
      `
class App {
  static invoke_(name, arg) { 1 }
  static launch(id) { 2 }
}
class BusDispatch_ {
  static register(fn) { 1 }
  static fire(id, payload) { 2 }
}
class FolderActionHandle_ {
  stop() { 1 }
}
`,
      { includePrivate: true },
    );
    const byName = new Map(symbols.map((s) => [s.name, s]));
    expect(byName.get("App")!.members.map((m) => m.name)).toEqual(["invoke_", "launch"]);
    expect(byName.get("BusDispatch_")!.members.map((m) => m.name)).toEqual(["register", "fire"]);
    expect(byName.get("FolderActionHandle_")!.members.map((m) => m.name)).toEqual(["stop"]);
  });

  test("offers instance members only when a class declares no statics", () => {
    const symbols = parseWrenSymbols(`
class Win {
  construct new(ref) { _ref = ref }
  app { _ref["app"] }
  label { _ref["label"] }
}
`);
    expect(symbols[0]!.members.map((m) => m.name)).toEqual(["app", "label"]);
  });

  test("parses the real stdlib sources it ships against", () => {
    // Host is generated (js/wren/host-source.ts), not a stdlib file.
    const source = [
      hostSource(true),
      ...["app", "bus", "time", "json", "runtime"].map((f) =>
        readFileSync(`js/wren/stdlib/${f}.wren`, "utf8"),
      ),
      // Generated classes parse like hand-written ones.
      emitWren(STDLIB_SERVICES),
    ].join("\n");
    const symbols = parseWrenSymbols(source);
    const byName = new Map(symbols.map((s) => [s.name, s]));
    for (const cls of ["App", "Bus", "Time", "VFS", "JSON", "Host", "Runtime"]) {
      expect(byName.has(cls)).toBe(true);
    }
    const app = byName.get("App")!.members.map((m) => m.name);
    expect(app).toContain("launch");
    expect(app).toContain("quit");
    expect(app).toContain("tell");
    expect(app).not.toContain("invoke_");
    // Statements that live inside method bodies must never become members.
    expect(app).not.toContain("if");
    expect(app).not.toContain("return");
    expect(byName.get("Time")!.members.map((m) => m.name)).toEqual(["now", "sleep"]);
    // The error-checking wrapper's private bridge stays out of completion.
    expect(byName.has("RawHost_")).toBe(false);
    expect(byName.get("Host")!.members.map((m) => m.name)).not.toContain("checked_");
    expect(byName.get("Host")!.members.map((m) => m.name)).toContain("callJSON");
  });
});

describe("buildCompletionScope", () => {
  const apps: AppsRegistry = {
    mail: {
      label: "Mail",
      verbs: { compose: { description: "Open a compose window.", args: { to: "string" } } },
    },
  };

  test("gives an app its dictionary verbs with their descriptions", () => {
    expect(buildAppSymbols(apps)).toEqual([
      {
        name: "Mail",
        kind: "class",
        detail: "Mail",
        members: [{ name: "compose", kind: "method", detail: "Open a compose window." }],
      },
    ]);
  });

  test("dictionary entries win over the synthesized class of the same name", () => {
    const scope = buildCompletionScope(
      apps,
      `
class Time {
  static now { 1 }
}
class Mail {
  static compose(args) { 1 }
}
`,
    );
    const mail = scope.symbols.find((s) => s.name === "Mail")!;
    expect(mail.members).toEqual([
      { name: "compose", kind: "method", detail: "Open a compose window." },
    ]);
    expect(scope.symbols.map((s) => s.name)).toEqual(["Mail", "Time"]);
  });
});

describe("manifest dictionary model", () => {
  test("reads real manifests without loading their module or scripting thunks", async () => {
    const { manifest: calc } = await import("../apps/calc/manifest.ts");
    const { manifest: tasks } = await import("../apps/tasks/manifest.ts");
    const groups = buildDictionaryGroups({ tasks, calc });
    expect(groups.map((g) => [g.id, g.label, g.icon, g.defaultOpen])).toEqual([
      ["calc", "Calc", "calculator", false],
      ["tasks", "Tasks", "list-box", false],
    ]);
    expect(groups[0]!.items[0]).toEqual({ kind: "subhead", text: "Calculator." });
    expect(groups[0]!.items.filter((i) => i.kind === "row").map((i) => i.sig)).toEqual([
      "Calc.press()",
      "Calc.display()",
      "Calc.clear()",
      "Calc.evaluate({expression})",
    ]);
    const taskRows = groups[1]!.items.filter((i) => i.kind === "row");
    expect(taskRows.map((i) => i.sig)).toEqual([
      "Tasks.add({title, due?})",
      "Tasks.complete({id})",
      "Tasks.pending()",
      'Bus.on("yore.tasks.changed")',
    ]);
    expect(taskRows[0]).toEqual({
      kind: "row",
      sig: "Tasks.add({title, due?})",
      desc: tasks.verbs.add.description,
      snippet: { text: 'Tasks.add({"title": "", "due": ""})', cursorOffset: 21 },
    });
    expect(taskRows[3]).toEqual({
      kind: "row",
      sig: 'Bus.on("yore.tasks.changed")',
      desc: tasks.events.changed.description,
      snippet: {
        text: 'Bus.on("yore.tasks.changed", Fn.new {|e|\n  System.print(e["kind"])\n})',
        cursorOffset: 55,
      },
    });
  });

  test("omits missing and empty declarations, regardless of a scripting loader", () => {
    const apps = {
      missing: {},
      empty: { verbs: {}, events: {} },
      loaderOnly: {
        scripting: () => {
          throw new Error("must not load scripting");
        },
      },
    };
    expect(buildDictionaryGroups(apps)).toEqual([]);
    expect(buildAppSymbols(apps)).toEqual([]);
    expect(buildCompletionScope(apps, "")).toEqual({ symbols: [] });
    expect(buildDictionaryTree(apps).map((g) => g.id)).toEqual(["__standard__"]);
  });

  test("sorts apps stably by label, preserving verb, argument, and event declaration order", () => {
    const apps = {
      z: { label: "Zulu", verbs: { go: {} } },
      second: {
        label: "Alpha",
        verbs: { zebra: { args: { z: "string", a: "int" } }, alpha: {} },
        events: { z: {}, a: {} },
      },
      first: { label: "Alpha", verbs: { go: {} } },
    };
    const tree = buildDictionaryTree(apps);
    expect(tree.map((g) => g.id)).toEqual(["__standard__", "second", "first", "z"]);
    expect(tree[1]!.items.filter((i) => i.kind === "row").map((i) => i.sig)).toEqual([
      "Alpha.zebra({z, a})",
      "Alpha.alpha()",
      'Bus.on("second.z")',
      'Bus.on("second.a")',
    ]);
    expect(buildAppSymbols(apps)[0]!.members).toEqual([
      { name: "zebra", kind: "method", detail: "Alpha.zebra({z, a})" },
      { name: "alpha", kind: "method", detail: "Alpha.alpha()" },
    ]);
  });

  test("keeps event-only apps and honors explicit class names and fallback labels", () => {
    const apps = {
      alarm: { events: { fired: { topic: "custom.alarm" } } },
      renamed: { label: "Display Name", scriptClass: "API", verbs: { run: {} } },
    };
    expect(buildDictionaryGroups(apps)[0]).toEqual({
      id: "alarm",
      label: "alarm",
      idLabel: "alarm",
      icon: "app",
      defaultOpen: false,
      items: [
        { kind: "grouphead", text: "Events" },
        {
          kind: "row",
          sig: 'Bus.on("custom.alarm")',
          desc: "",
          snippet: {
            text: 'Bus.on("custom.alarm", Fn.new {|e|\n  System.print(e)\n})',
            cursorOffset: 49,
          },
        },
      ],
    });
    // Events-only apps are dictionary rows, not synthesized Wren classes.
    expect(buildAppSymbols(apps).map((s) => [s.name, s.members])).toEqual([
      ["API", [{ name: "run", kind: "method", detail: "API.run()" }]],
    ]);
  });

  test("merges real manifests with synthesized Wren classes, keeping declared verbs", async () => {
    const { manifest: calc } = await import("../apps/calc/manifest.ts");
    const { synthesizeAppClasses } = await import("./dictionary.ts");
    const apps = { calc };
    const source = readFileSync("js/wren/stdlib/app.wren", "utf8") + synthesizeAppClasses(apps);
    const scope = buildCompletionScope(apps, source);
    expect(scope.symbols.map((s) => s.name)).toEqual(["App", "Calc", "Win"]);
    const calcSymbol = scope.symbols.find((s) => s.name === "Calc");
    const declared = buildAppSymbols(apps)[0]!;
    expect(calcSymbol?.detail).toBe(declared.detail);
    for (const member of declared.members) {
      expect(calcSymbol?.members.find((row) => row.name === member.name)).toEqual(member);
    }
    expect(calcSymbol?.members.map((member) => member.name)).toEqual(
      expect.arrayContaining(["launch", "activate"]),
    );
    expect(scope.symbols.find((s) => s.name === "App")!.members.map((m) => m.name)).toContain(
      "launch",
    );
    expect(scope.symbols.find((s) => s.name === "Win")!.members).toContainEqual({
      name: "title=",
      kind: "method",
      detail: "title=(v)",
    });
    expect(scope.symbols.find((s) => s.name === "Win")!.members).toContainEqual({
      name: "bounds=",
      kind: "method",
      detail: "bounds=(v)",
    });
  });

  test("deduplicates member overloads only, retaining first details and declaration order", () => {
    expect(
      parseWrenSymbols(`
class Mixed {
  instance { 1 }
  static zebra(a) { 1 }
  static alpha { 2 }
  static zebra(a, b) { 3 }
}
`)[0]!.members,
    ).toEqual([
      { name: "zebra", kind: "method", detail: "static zebra(a)" },
      { name: "alpha", kind: "property", detail: "alpha" },
    ]);
    // Registry class collisions were not deduplicated by the existing builder.
    expect(
      buildCompletionScope(
        {
          one: { label: "Same", verbs: { first: {} } },
          two: { label: "Same", verbs: { second: {} } },
        },
        "class Same {}",
      ).symbols.map((s) => s.members[0]!.name),
    ).toEqual(["first", "second"]);
  });
});
