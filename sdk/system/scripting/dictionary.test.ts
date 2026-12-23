import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { WREN_KEYWORDS } from "../../std/wren-literal.ts";
import { createTestVM } from "../../wren/test-vm.ts";
import { t } from "../../wren/bindings/types.ts";
import {
  normalizeVerb,
  normalizeEvent,
  getVerbDecl,
  getEventDecl,
  listOwnedTopics,
  listEventTopics,
  listDictionaries,
  validateArgs,
  typeMatches,
  pascalCaseLabel,
  scriptClassFor,
  assertNoClassCollisions,
  synthesizeAppClasses,
  verbSnippet,
  eventSnippet,
  ValidationError,
} from "./dictionary.ts";

// ── Normalisation ───────────────────────────────────────────────────────

test("normalizeVerb expands shorthand string types", () => {
  const n = normalizeVerb({
    description: "Send mail",
    args: { to: "string", subject: { type: "string", optional: true } },
  });
  expect(n.args.to).toEqual({ type: "string" });
  expect(n.args.subject).toEqual({ type: "string", optional: true });
  expect(n.returns).toEqual({ type: "void" });
});

test("normalizeEvent defaults topic to appId.eventName", () => {
  const n = normalizeEvent({ payload: { from: "string" } }, "mail.received");
  expect(n.topic).toBe("mail.received");
});

test("getVerbDecl reads from manifest map", () => {
  const apps = { mail: { verbs: { compose: { args: { to: "string" } } } } };
  expect(getVerbDecl(apps, "mail", "compose").args.to.type).toBe("string");
  expect(getVerbDecl(apps, "mail", "nope")).toBeNull();
  expect(getVerbDecl(apps, "nope", "compose")).toBeNull();
});

test("getEventDecl returns normalized event with default topic", () => {
  const apps = { mail: { events: { received: { payload: {} } } } };
  expect(getEventDecl(apps, "mail", "received").topic).toBe("mail.received");
});

// ── Topic listing ───────────────────────────────────────────────────────

test("listOwnedTopics collects every event topic across apps", () => {
  const apps = {
    mail: { events: { received: { payload: {} }, sent: { payload: {} } } },
    buzz: { events: { signOn: { payload: {}, topic: "buzz.signed-on" } } },
  };
  const set = listOwnedTopics(apps);
  expect(set.has("mail.received")).toBe(true);
  expect(set.has("mail.sent")).toBe(true);
  expect(set.has("buzz.signed-on")).toBe(true);
  expect(set.size).toBe(3);
});

test("listEventTopics returns mapping with owner info", () => {
  const apps = {
    mail: { events: { received: { payload: { from: "string" } } } },
  };
  const map = listEventTopics(apps);
  expect(map.get("mail.received")?.appId).toBe("mail");
  expect(map.get("mail.received")?.eventName).toBe("received");
});

// ── Validation ──────────────────────────────────────────────────────────

test("validateArgs accepts well-typed args", () => {
  const decl = normalizeVerb({
    args: { to: "string", subject: "string" },
  });
  expect(validateArgs(decl, { to: "x", subject: "y" })).toEqual({
    to: "x",
    subject: "y",
  });
});

test("validateArgs throws BAD_ARGS on type mismatch", () => {
  const decl = normalizeVerb({ args: { to: "string" } });
  try {
    validateArgs(decl, { to: 42 }, "mail.compose");
    throw new Error("should have thrown");
  } catch (e) {
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.code).toBe("BAD_ARGS");
    expect(e.message).toContain('arg "to"');
    expect(e.message).toContain("string");
    expect(e.message).toContain("number");
  }
});

test("validateArgs throws BAD_ARGS on missing required arg", () => {
  const decl = normalizeVerb({ args: { to: "string" } });
  try {
    validateArgs(decl, {});
    throw new Error("should have thrown");
  } catch (e) {
    expect(e.code).toBe("BAD_ARGS");
    expect(e.message).toContain("missing required arg");
  }
});

test("validateArgs accepts missing optional args", () => {
  const decl = normalizeVerb({
    args: { to: "string", subject: { type: "string", optional: true } },
  });
  expect(validateArgs(decl, { to: "x" })).toEqual({ to: "x" });
});

test("validateArgs applies default values", () => {
  const decl = normalizeVerb({
    args: { count: { type: "int", default: 10 } },
  });
  expect(validateArgs(decl, {})).toEqual({ count: 10 });
});

test("validateArgs drops unknown fields silently", () => {
  const decl = normalizeVerb({ args: { to: "string" } });
  expect(validateArgs(decl, { to: "x", weirdo: 99 })).toEqual({ to: "x" });
});

test("validateArgs accepts null args and treats as empty record", () => {
  const decl = normalizeVerb({
    args: { foo: { type: "string", optional: true } },
  });
  expect(validateArgs(decl, null)).toEqual({});
});

test("validateArgs accepts integers for int but not floats", () => {
  const decl = normalizeVerb({ args: { n: "int" } });
  expect(validateArgs(decl, { n: 5 })).toEqual({ n: 5 });
  try {
    validateArgs(decl, { n: 5.5 });
    throw new Error("should have thrown");
  } catch (e) {
    expect(e.code).toBe("BAD_ARGS");
  }
});

test("validateArgs list / record / bool / any types", () => {
  const decl = normalizeVerb({
    args: {
      tags: "list",
      meta: "record",
      enabled: "bool",
      whatever: "any",
    },
  });
  expect(
    validateArgs(decl, {
      tags: [1, 2],
      meta: { x: 1 },
      enabled: true,
      whatever: "anything",
    }),
  ).toEqual({ tags: [1, 2], meta: { x: 1 }, enabled: true, whatever: "anything" });
});

// ── Class naming ────────────────────────────────────────────────────────

test("pascalCaseLabel strips non-alnum and PascalCases", () => {
  expect(pascalCaseLabel("Mail")).toBe("Mail");
  expect(pascalCaseLabel("snake-app")).toBe("SnakeApp");
  expect(pascalCaseLabel("settings-screensaver")).toBe("SettingsScreensaver");
  expect(pascalCaseLabel("buzz.app")).toBe("BuzzApp");
  expect(pascalCaseLabel("123-foo")).toBe("App123Foo"); // leading digit fallback
});

test("scriptClassFor honours explicit scriptClass override", () => {
  const apps = {
    foo: { label: "Foo", scriptClass: "MyFoo" },
    bar: { label: "Bar" },
  };
  expect(scriptClassFor(apps, "foo")).toBe("MyFoo");
  expect(scriptClassFor(apps, "bar")).toBe("Bar");
});

test("assertNoClassCollisions throws clearly on duplicate names", () => {
  const apps = {
    one: { label: "Mail", verbs: { x: {} } },
    two: { label: "Mail", verbs: { y: {} } },
  };
  try {
    assertNoClassCollisions(apps);
    throw new Error("should have thrown");
  } catch (e) {
    expect(e.message).toContain("scriptClass collision");
    expect(e.message).toContain('"one"');
    expect(e.message).toContain('"two"');
    expect(e.message).toContain('"Mail"');
  }
});

test("assertNoClassCollisions ignores apps without verbs", () => {
  const apps = {
    one: { label: "Mail" }, // no verbs — not synthesized → no collision
    two: { label: "Mail", verbs: { x: {} } },
  };
  expect(() => {
    assertNoClassCollisions(apps);
  }).not.toThrow();
});

test("scriptClass override resolves an otherwise-colliding pair", () => {
  const apps = {
    one: { label: "Settings", verbs: { x: {} }, scriptClass: "SettingsA" },
    two: { label: "Settings", verbs: { y: {} } },
  };
  expect(() => {
    assertNoClassCollisions(apps);
  }).not.toThrow();
});

// ── Synthesis ───────────────────────────────────────────────────────────

test("synthesizeAppClasses produces one class per app with verbs", () => {
  const apps = {
    mail: {
      label: "Mail",
      verbs: {
        compose: { args: { to: "string" } },
        send: { args: { draftId: "string" } },
      },
    },
    buzz: {
      label: "Buzz",
      verbs: { openIm: { args: { pubkey: "string" } } },
    },
    calc: { label: "Calc" }, // no verbs — skipped
  };
  const src = synthesizeAppClasses(apps);
  expect(src).toContain("class Mail {");
  expect(src).toContain("class Buzz {");
  expect(src).not.toContain("class Calc {");
  // Three overloads per declared verb (no-arg / args / args+opts)
  expect(src).toContain(`static compose() { Apps.tell("mail", "compose") }`);
  expect(src).toContain(`static compose(args_) { Apps.tell("mail", "compose", args_) }`);
  expect(src).toContain(
    `static compose(args_, opts_) { Apps.tell("mail", "compose", args_, opts_) }`,
  );
  expect(src).toContain(`static openIm(args_) { Apps.tell("buzz", "openIm", args_) }`);
  // Standard Suite forwarders are also emitted on every synthesized class
  expect(src).toContain(`static activate() { Apps.activate("mail") }`);
  expect(src).toContain(`static quit() { Apps.quit("buzz") }`);
});

test("synthesizeAppClasses skips Standard Suite proxy when an app declares a same-named verb", () => {
  const apps = {
    foo: { label: "Foo", verbs: { launch: { description: "custom launch" } } },
  };
  const src = synthesizeAppClasses(apps);
  // Declared overload IS emitted...
  expect(src).toContain(`static launch() { Apps.tell("foo", "launch") }`);
  expect(src).toContain(`static launch(args_) { Apps.tell("foo", "launch", args_) }`);
  // ...and the Apps.launch forwarder is NOT, so no duplicate-method compile error.
  expect(src).not.toContain(`static launch() { Apps.launch("foo") }`);
});

test("synthesizeAppClasses honours scriptClass override", () => {
  const apps = {
    snakeApp: {
      label: "Snake",
      scriptClass: "SnakeWin",
      verbs: { start: {} },
    },
  };
  const src = synthesizeAppClasses(apps);
  expect(src).toContain("class SnakeWin {");
  expect(src).not.toContain("class Snake {");
});

test("an app's id and verbs are never source: a made app is named by its file", async () => {
  const id = 'droplet:50% %(System.print("ran"))';
  const src = synthesizeAppClasses({
    [id]: { label: "Fifty", verbs: { go: {}, 'x() { System.print("ran") }\nstatic y': {} } },
  });
  const vm = await createTestVM({
    modules: {
      "system/scripting/apps":
        "class Apps {\n  static tell(id, verb) { [id, verb] }\n  static activate(id) { id }\n  static quit(id) { id }\n  static launch(id) { id }\n}\n",
    },
  });
  try {
    const rest = "\nSystem.print(Fifty.go())\n";
    await vm.interpret(`import "system/scripting/apps" for Apps\n${src}${rest}`);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).not.toContain("ran\n");
  } finally {
    await vm.dispose();
  }
  expect(src).not.toContain("static y");
});

const APPS_IMPORT = `import "system/scripting/apps" for Apps\n\n`;
const APPS_STUB = `class Apps {
  static tell(id, verb) { System.print("%(id) %(verb)") }
  static tell(id, verb, args) { System.print("%(id) %(verb) %(args)") }
  static tell(id, verb, args, opts) { System.print("%(id) %(verb) %(args) %(opts)") }
  static tellBytes(id, verb, bytes) { System.print("%(id) %(verb) %(bytes)") }
  static tellBytes(id, verb, bytes, args, opts) {
    System.print("%(id) %(verb) %(bytes) %(args) %(opts)")
  }
  static tellBin(id, verb, args, bytes, opts) {
    System.print("%(id) %(verb) %(bytes) %(args) %(opts)")
  }
}
`;

/** What an app's file may call itself or a verb. */
function awkwardNames(): string[] {
  const core = readFileSync(
    new URL("../../../vendor/wren-docs/src/wren_core.wren", import.meta.url),
    "utf8",
  );
  const pieces = [
    "a",
    "Z",
    "9",
    "_",
    " ",
    "é",
    "ß",
    "名",
    "🌶",
    "%(1)",
    '"',
    "\\",
    "\n",
    "}",
    "/*",
    ".",
  ];
  return [
    ...WREN_KEYWORDS,
    ...[...core.matchAll(/^class (\w+)/gm)].map(([, name]) => String(name)),
    "Object",
    "Class",
    "Apps",
    "Random",
    "Meta",
    "of",
    "or",
    "record",
    "new",
    "call",
    "init",
    "args",
    "opts",
    "args_",
    "opts_",
    "bytes_",
    "rest_",
    "k_",
    "b",
    "k",
    "rest",
    "id",
    "verb",
    "name",
    "type",
    "toString",
    "same",
    "hash",
    "admits",
    "attributes",
    "supertype",
    "launch",
    "quit",
    "windows",
    "go",
    "Go",
    "GO",
    "gO",
    "__proto__",
    "constructor",
    "",
    "é",
    "ünï",
    "名前",
    "🌶",
    "9a",
    "9 lives",
    "!!",
    "_",
    "_x",
    "__x",
    "a b",
    "a\nb",
    ...[63, 64, 65, 200].flatMap((n) => ["A".repeat(n), "a".repeat(n)]),
    ...pieces.flatMap((a) => pieces.map((b) => a + b)),
  ];
}

test("nothing an app says of itself stops another's class compiling", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const names = [...new Set(awkwardNames())];
  expect(names.length).toBeGreaterThan(300);
  const good = { label: "Good", verbs: { go: {} } };
  const bytes = { args: { data: "bytes", n: "int" } };
  // Each name beside the good app, as an app's and as a verb's, in a module
  // of its own.
  const modules: Record<string, string> = { "system/scripting/apps": APPS_STUB };
  for (const [i, name] of names.entries())
    modules[`apps${String(i)}`] =
      APPS_IMPORT +
      synthesizeAppClasses({
        bad: { label: name, verbs: { [name]: bytes, go: {} } },
        worse: { label: "Worse", scriptClass: name, verbs: { [name]: {} } },
        good,
      });
  const each = await createTestVM({ modules });
  try {
    for (const [i, name] of names.entries()) {
      each.reset();
      await each.interpret(
        `import "apps${String(i)}" for Good as Good${String(i)}\nGood${String(i)}.go()`,
      );
      expect({ name, errors: each.errors(), output: each.output() }).toEqual({
        name,
        errors: [],
        output: "good go\n",
      });
    }
  } finally {
    await each.dispose();
  }
  // All of them at once, twice over as verbs of one app.
  const apps: Parameters<typeof synthesizeAppClasses>[0] = {
    good,
    verbs: { label: "Verbs", verbs: Object.fromEntries(names.map((n) => [n, bytes])) },
  };
  for (const [i, name] of names.entries())
    apps[`droplet:${String(i)}`] = { label: name, verbs: { [name]: {} } };
  const vm = await createTestVM({
    modules: {
      "system/scripting/apps": APPS_STUB,
      apps: `${APPS_IMPORT}${synthesizeAppClasses(apps)}`,
    },
  });
  try {
    await vm.interpret(`import "apps" for Good, Verbs
Good.go()
Verbs.args({"data": "x", "n": 1})
Verbs.opts({"data": "x"}, 2)
Verbs.gO()
Verbs.GO()`);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe(
      "good go\nverbs args x {n: 1} null\nverbs opts x {} 2\nverbs gO \nverbs GO \n",
    );
  } finally {
    warn.mockRestore();
    await vm.dispose();
  }
}, 60_000);

test("as many methods as apps may add still compile", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const verbs = (from: number) =>
    Object.fromEntries(Array.from({ length: 1650 }, (_, i) => [`v${String(from + i)}`, {}]));
  const src = synthesizeAppClasses({
    ...Object.fromEntries(
      ["A1", "A2", "A3", "A4", "A5"].map((label, i) => [label, { label, verbs: verbs(i * 1650) }]),
    ),
    good: { label: "Good", verbs: { go: {} } },
  });
  warn.mockRestore();
  // Four of the five fit, each method a name of its own; the small app after
  // them does too.
  expect(src.match(/^class A/gm)).toHaveLength(4);
  const vm = await createTestVM({
    stdlib: true,
    modules: { "test/apps": APPS_STUB, many: src.replace(/^/, 'import "test/apps" for Apps\n') },
  });
  try {
    await vm.interpret('import "many" for Good, A4\nGood.go()\nA4.v6000()');
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("good go\nA4 v6000\n");
  } finally {
    await vm.dispose();
  }
}, 60_000);

test("a declaration that cannot be read costs only that app its class", () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const many = Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`v${String(i)}`, {}]));
    const src = synthesizeAppClasses({
      list: { label: "List", verbs: { go: {} } },
      odd: { label: 5, scriptClass: {}, verbs: { go: {} } } as never,
      cyclic: { label: "Cyclic", verbs: { go: 3, x: null, y: { args: 7 } } },
      many: { label: "Many", verbs: many },
      good: { label: "Good", verbs: { go: {} } },
    });
    expect(src).toContain("class Good {");
    expect(src).not.toMatch(/^class (List|Many) /m);
    const lines = warn.mock.calls.map(([line]) => String(line));
    expect(lines.some((line) => line.includes("list has no class of its own"))).toBe(true);
    expect(lines.some((line) => line.includes("many has no class of its own (too many"))).toBe(
      true,
    );
  } finally {
    warn.mockRestore();
  }
});

test("a shipped app may not take the name of a core class", () => {
  expect(() => {
    assertNoClassCollisions({ list: { label: "List", verbs: { go: {} } } });
  }).toThrow(/cannot be the class "List"/);
});

// ── Discovery / UI helpers ──────────────────────────────────────────────

test("listDictionaries returns sorted entries with verbs + events", () => {
  const apps = {
    mail: {
      label: "Mail",
      icon: "px-mail",
      description: "Email client.",
      verbs: { compose: { args: { to: "string" } } },
      events: { received: { payload: { from: "string" } } },
    },
    apple: { label: "Apple", verbs: { eat: {} } },
    // Apps without any scriptable surface are omitted entirely.
    boring: { label: "Boring" },
  };
  const list = listDictionaries(apps);
  expect(list).toHaveLength(2);
  expect(list[0].label).toBe("Apple"); // sorted alphabetically
  expect(list[1].label).toBe("Mail");
  expect(list[1].className).toBe("Mail");
  expect(list[1].verbs.compose.args.to.type).toBe("string");
  expect(list[1].events.received.topic).toBe("mail.received");
});

test("verbSnippet builds a callable with placeholder args", () => {
  const decl = normalizeVerb({
    args: { to: "string", subject: "string" },
  });
  const { text, cursorOffset } = verbSnippet("Mail", "compose", decl);
  expect(text).toBe('import "apps" for Mail\nMail.compose({"to": "", "subject": ""})');
  // Cursor lands inside the FIRST "" (between the two quotes)
  expect(text[cursorOffset - 1]).toBe('"');
  expect(text[cursorOffset]).toBe('"');
});

test("verbSnippet for no-arg verbs has null cursor offset", () => {
  const decl = normalizeVerb({ args: {} });
  const { text, cursorOffset } = verbSnippet("Finder", "showDesktop", decl);
  expect(text).toBe('import "apps" for Finder\nFinder.showDesktop()');
  expect(cursorOffset).toBeNull();
});

test("verbSnippet picks the right placeholder for each type", () => {
  const decl = normalizeVerb({
    args: { n: "int", flag: "bool", items: "list", meta: "record" },
  });
  const { text } = verbSnippet("X", "doit", decl);
  expect(text).toContain(`"n": 0`);
  expect(text).toContain(`"flag": false`);
  expect(text).toContain(`"items": []`);
  expect(text).toContain(`"meta": {}`);
});

test("eventSnippet builds a Bus.on with handler stub", () => {
  const decl = normalizeEvent({ payload: { from: "string", subject: "string" } }, "mail.received");
  const { text, cursorOffset } = eventSnippet("mail.received", decl);
  expect(text).toContain(`import "system/scripting/bus" for Bus\nBus.on("mail.received")`);
  expect(text).toContain(`|e|`);
  // First payload key gets sampled into the handler body
  expect(text).toContain(`e["from"]`);
  expect(cursorOffset).toBeGreaterThan(0);
});

test("eventSnippet handles empty payload shape", () => {
  const decl = normalizeEvent({ payload: {} }, "x.y");
  const { text } = eventSnippet("x.y", decl);
  expect(text).toContain("System.print(e)");
});

test("synthesizeAppClasses propagates collision error", () => {
  const apps = {
    a: { label: "Foo", shipped: true, verbs: { x: {} } },
    b: { label: "Foo", shipped: true, verbs: { y: {} } },
  };
  try {
    synthesizeAppClasses(apps);
    throw new Error("should have thrown");
  } catch (e) {
    expect(e.message).toContain("scriptClass collision");
  }
});

test("normalizeVerb defaults raises to true and preserves an explicit false", () => {
  expect(normalizeVerb({ description: "mutates" }).raises).toBe(true);
  expect(normalizeVerb({ description: "mutates", raises: true }).raises).toBe(true);
  expect(normalizeVerb({ description: "read-only", raises: false }).raises).toBe(false);
});

test("a record with a value type and no fields is a Map whose values all match it", () => {
  const decl = { args: { headers: t.map(t.string) } };
  expect(validateArgs(decl, { headers: { Accept: "text/plain" } })).toEqual({
    headers: { Accept: "text/plain" },
  });
  expect(() => validateArgs(decl, { headers: { Accept: 1 } })).toThrow(/expected record/);
  expect(() => validateArgs(decl, { headers: ["Accept"] })).toThrow();
});

test("a made app whose class name is taken gets no class; a shipped collision still throws", () => {
  const apps = {
    // Listed first, and still the one that goes without.
    "droplet:Notes": { label: "Notes", verbs: { add: {} } },
    notes: { label: "Notes", shipped: true, verbs: { add: {} } },
    "droplet:Memo Pad": { label: "Memo Pad", verbs: { newNote: {} } },
  };
  const src = synthesizeAppClasses(apps);
  expect(src.match(/^class Notes /gm)).toHaveLength(1);
  expect(src).toContain('static add() { Apps.tell("notes", "add") }');
  expect(src).toContain(
    'static newNote(args_) { Apps.tell("droplet:Memo Pad", "newNote", args_) }',
  );
  expect(() =>
    synthesizeAppClasses({
      notes: { label: "Notes", shipped: true, verbs: { add: {} } },
      other: { label: "notes", shipped: true, verbs: { add: {} } },
    }),
  ).toThrow("collision");
});

test("typeMatches answers what validateArgs checks of one argument, without throwing", () => {
  const specs = [
    t.string,
    t.num,
    t.int,
    t.bool,
    t.optional(t.string),
    t.oneOf(t.string, t.num),
    t.list(t.oneOf(t.string, t.num)),
    t.enum(["a", "b"]),
    t.record({ name: t.string }),
    t.text,
    t.any,
  ];
  const values = [
    null,
    undefined,
    "a",
    "z",
    1,
    1.5,
    true,
    [],
    [1, "x"],
    [true],
    { name: "Ada" },
    {},
  ];
  for (const spec of specs)
    for (const value of values) {
      let passes = true;
      try {
        validateArgs({ args: { v: spec } }, { v: value });
      } catch {
        passes = false;
      }
      expect([spec, value, typeMatches(spec, value)]).toEqual([spec, value, passes]);
    }
});

test("synthesizeAppClasses routes binary-arg and binary-return verbs through Apps.tellBin / tellBytes", () => {
  const apps = {
    paint: {
      label: "Paint",
      verbs: {
        exportPng: { description: "Export PNG", args: { scale: "num" }, returns: "bytes" },
        importPng: {
          description: "Import PNG",
          args: { png: "bytes", name: "string" },
          returns: "record",
        },
        invert: {
          description: "Invert PNG",
          args: { data: "bytes", strength: "num" },
          returns: "bytes",
        },
        clear: { description: "Clear canvas" },
      },
    },
  };
  const src = synthesizeAppClasses(apps);
  expect(src).toContain('static exportPng() { Apps.tellBin("paint", "exportPng") }');
  expect(src).toContain(
    'static exportPng(args_, opts_) { Apps.tellBin("paint", "exportPng", args_, null, opts_) }',
  );
  expect(src).toContain('static importPng() { Apps.tellBytes("paint", "importPng", "") }');
  expect(src).toContain('return Apps.tellBytes("paint", "importPng", bytes_, rest_, opts_)');
  expect(src).toContain('static invert() { Apps.tellBin("paint", "invert") }');
  expect(src).toContain('return Apps.tellBin("paint", "invert", rest_, bytes_, opts_)');
  expect(src).toContain('static clear() { Apps.tell("paint", "clear") }');
});
