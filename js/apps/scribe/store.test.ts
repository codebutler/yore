// store.test.ts — bun-tested leaf logic for Scribe's Dictionary panel model
// and small pure helpers (headless, no DOM).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  buildDictionaryTree,
  buildDictionaryGroups,
  buildAppSymbols,
  buildCompletionScope,
  parseWrenSymbols,
  libraryFrameNames,
  wrenErrorsToDiagnostics,
  createWrenErrorPrinter,
  WREN_ERROR_COMPILE,
  WREN_ERROR_RUNTIME,
  WREN_ERROR_STACK_TRACE,
  clampSplit,
  pathLabel,
  SPLIT_MIN,
  SPLIT_MAX,
  type AppsRegistry,
} from "./store.ts";

describe("clampSplit", () => {
  test("passes through values inside the range", () => {
    expect(clampSplit(0.5)).toBe(0.5);
  });
  test("clamps below SPLIT_MIN", () => {
    expect(clampSplit(0)).toBe(SPLIT_MIN);
  });
  test("clamps above SPLIT_MAX", () => {
    expect(clampSplit(1)).toBe(SPLIT_MAX);
  });
});

describe("pathLabel", () => {
  test("returns the trailing path segment", () => {
    expect(pathLabel("/Home/Documents/Scribe/hello.wren")).toBe("hello.wren");
  });
  test("falls back to Scribe for a missing path", () => {
    expect(pathLabel(null)).toBe("Scribe");
    expect(pathLabel(undefined)).toBe("Scribe");
    expect(pathLabel("")).toBe("Scribe");
  });
});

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
    const source = ["app", "bus", "time", "vfs", "json", "host", "runtime"]
      .map((f) => readFileSync(`js/wren/stdlib/${f}.wren`, "utf8"))
      .join("\n");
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
    const win = byName.get("Win")!.members;
    expect(win).toContainEqual({ name: "title", kind: "property", detail: "title" });
    expect(win).toContainEqual({ name: "title=", kind: "method", detail: "title=(v)" });
    expect(win).toContainEqual({ name: "bounds=", kind: "method", detail: "bounds=(v)" });
    expect(win).toContainEqual({ name: "group=", kind: "method", detail: "group=(v)" });
  });

  test("reads setter declarations as name=(args)", () => {
    const symbols = parseWrenSymbols(`
class Win {
  title { _ref["label"] }
  title=(v) { setProp_("title", v) }
  foreign bounds=(rect)
}
`);
    expect(symbols[0]!.members).toEqual([
      { name: "title", kind: "property", detail: "title" },
      { name: "title=", kind: "method", detail: "title=(v)" },
      { name: "bounds=", kind: "method", detail: "bounds=(rect)" },
    ]);
  });

  test("private setters stay out of completions", () => {
    const symbols = parseWrenSymbols(`
class Win {
  foo_=(v) { 1 }
  title=(v) { 1 }
}
`);
    expect(symbols[0]!.members.map((member) => member.name)).toEqual(["title="]);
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

  test("merges parsed runtime members and lets dictionary entries override", () => {
    const scope = buildCompletionScope(
      apps,
      `
class Time {
  static now { 1 }
}
class Mail {
  static launch() { 1 }
  static compose(args) { 1 }
  static show() { 1 }
}
`,
    );
    const mail = scope.symbols.find((s) => s.name === "Mail")!;
    expect(mail.members).toEqual([
      { name: "compose", kind: "method", detail: "Open a compose window." },
      { name: "launch", kind: "method", detail: "static launch()" },
      { name: "show", kind: "method", detail: "static show()" },
    ]);
    expect(scope.symbols.map((s) => s.name)).toEqual(["Mail", "Time"]);
  });

  test("library frame names include classes and their members", () => {
    const symbols = parseWrenSymbols(
      ["ensure", "app"].map((f) => readFileSync(`js/wren/stdlib/${f}.wren`, "utf8")).join("\n"),
    );
    const names = libraryFrameNames(symbols);
    for (const name of ["App", "Ensure", "raise", "argumentError", "string", "launch"]) {
      expect(names.has(name)).toBe(true);
    }
  });
});

describe("wrenErrorsToDiagnostics", () => {
  test("maps every compile error straight across", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_COMPILE, module: "main", line: 2, message: "Expect ')'." },
        { type: WREN_ERROR_COMPILE, module: "main", line: 7, message: "Variable is undefined." },
      ]),
    ).toEqual([
      { line: 2, message: "Expect ')'.", severity: "error" },
      { line: 7, message: "Variable is undefined.", severity: "error" },
    ]);
  });

  test("borrows a runtime error's line from its innermost frame", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "Null does not implement 'x'." },
        { type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "(script)" },
      ]),
    ).toEqual([{ line: 4, message: "Null does not implement 'x'.", severity: "error" }]);
  });

  test("blames the user's frame, not the library frame that raised", () => {
    // App.launch(42) fails inside the stdlib: the innermost frames are App's
    // and Host's own lines, which are meaningless in the user's document.
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "BAD_ARG: id must be a Str" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 41, message: "App.invoke_(_,_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 61, message: "App.launch(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["App", "Host"]),
      ),
    ).toEqual([{ line: 3, message: "BAD_ARG: id must be a Str", severity: "error" }]);
  });

  test("blames the script when stdlib frames are unqualified", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "BAD_ARG: id must be a Str" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 9, message: "raise()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 20, message: "argumentError(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 25, message: "string(_,_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 52, message: "launch(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["raise", "argumentError", "string", "launch", "App"]),
      ),
    ).toEqual([{ line: 3, message: "BAD_ARG: id must be a Str", severity: "error" }]);
  });

  test("a user class keeps its method even when the verb is also a library member", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 9, message: "raise()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 6, message: "Widget.show()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["App", "show", "raise"]),
      ),
    ).toEqual([{ line: 6, message: "boom", severity: "error" }]);
  });

  test("unqualified private helpers and setters are library even when hidden from completion", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 40, message: "invoke_()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 18, message: "setProp_(_,_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 7, message: "title=(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "go()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["App", "show"]),
      ),
    ).toEqual([{ line: 4, message: "boom", severity: "error" }]);
  });

  test("blames the innermost user method between library frames and the script", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 9, message: "raise()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 52, message: "launch(_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "bar()" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" },
        ],
        new Set(["raise", "launch"]),
      ),
    ).toEqual([{ line: 4, message: "boom", severity: "error" }]);
  });

  test("falls back to the outermost frame when every frame is library code", () => {
    expect(
      wrenErrorsToDiagnostics(
        [
          { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 12, message: "Bus.fire(_,_)" },
          { type: WREN_ERROR_STACK_TRACE, module: "main", line: 5, message: "App.tell(_,_)" },
        ],
        new Set(["App", "Bus"]),
      ),
    ).toEqual([{ line: 5, message: "boom", severity: "error" }]);
  });

  test("never invents a line for a runtime error with no stack at all", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" },
      ]),
    ).toEqual([]);
  });

  test("handles several errors in one run", () => {
    expect(
      wrenErrorsToDiagnostics([
        { type: WREN_ERROR_COMPILE, module: "main", line: 1, message: "a" },
        { type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "b" },
        { type: WREN_ERROR_STACK_TRACE, module: "main", line: 9, message: "(script)" },
      ]),
    ).toEqual([
      { line: 1, message: "a", severity: "error" },
      { line: 9, message: "b", severity: "error" },
    ]);
  });
});

describe("createWrenErrorPrinter", () => {
  test("labels a runtime error with the line from its first frame", () => {
    const p = createWrenErrorPrinter();
    expect(
      p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "Null has no 'x'." }),
    ).toEqual([]);
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "main", line: 5, message: "(script)" }),
    ).toEqual(["main:5: Null has no 'x'.", "main:5: (script)"]);
    expect(p.flush()).toEqual([]);
  });

  test("passes compile errors straight through", () => {
    const p = createWrenErrorPrinter();
    expect(
      p.push({ type: WREN_ERROR_COMPILE, module: "main", line: 2, message: "Error at ')'." }),
    ).toEqual(["main:2: Error at ')'."]);
  });

  test("a location-less runtime error prints once the turn goes idle", async () => {
    const lines: string[][] = [];
    const p = createWrenErrorPrinter((out) => lines.push([...out]));
    expect(p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "bus down" })).toEqual(
      [],
    );
    expect(lines).toEqual([]);
    await Promise.resolve();
    expect(lines).toEqual([["bus down"]]);
    expect(p.flush()).toEqual([]);
  });

  test("a stack frame in the same turn keeps the idle release quiet", async () => {
    const lines: string[][] = [];
    const p = createWrenErrorPrinter((out) => lines.push([...out]));
    p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" });
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "main", line: 4, message: "(script)" }),
    ).toEqual(["main:4: boom", "main:4: (script)"]);
    await Promise.resolve();
    expect(lines).toEqual([]);
    expect(p.flush()).toEqual([]);
  });

  test("still prints a runtime error that never gets a stack", () => {
    const p = createWrenErrorPrinter();
    expect(p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "boom" })).toEqual([]);
    expect(p.flush()).toEqual(["boom"]);
    expect(p.flush()).toEqual([]);
  });

  test("releases a held message when a second error arrives first", () => {
    const p = createWrenErrorPrinter();
    p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "first" });
    expect(p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "second" })).toEqual([
      "first",
    ]);
    expect(p.flush()).toEqual(["second"]);
  });

  test("prints every frame of a deep stack under the message", () => {
    const p = createWrenErrorPrinter();
    p.push({ type: WREN_ERROR_RUNTIME, module: "", line: -1, message: "BAD_ARG" });
    expect(
      p.push({
        type: WREN_ERROR_STACK_TRACE,
        module: "main",
        line: 41,
        message: "App.invoke_(_,_)",
      }),
    ).toEqual(["main:41: BAD_ARG", "main:41: App.invoke_(_,_)"]);
    expect(
      p.push({ type: WREN_ERROR_STACK_TRACE, module: "main", line: 3, message: "(script)" }),
    ).toEqual(["main:3: (script)"]);
  });
});
