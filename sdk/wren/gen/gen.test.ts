import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// The binding generator's own gates: the path → module and basename →
// class rules, the tag vocabulary, generation refusing what it cannot
// place (never guessing), and `--check` failing on a stale or left-over
// generated tree. Fixture roots are throwaway trees under the OS temp dir.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { completionMembersAt } from "../../platform/renderer/code-editor-completion.ts";
import type { ClassDesc, ServiceBinding } from "../bindings/define.ts";
import { bindHost } from "../bindings/dispatch.ts";
import { emitWren } from "../bindings/emit-wren.ts";
import { lintDescriptor } from "../bindings/lint.ts";
import { bindingSignatures, signaturesMarkdown } from "../bindings/signatures.ts";
import { classSource } from "../language/declaration-source.ts";
import { bindingLangClass, loadWrenLibrary } from "../language/library.ts";
import { createWrenLanguageService } from "../language/service.ts";
import { createTestVM } from "../test-vm.ts";
import { appOfServiceFile, wrenModulePath, wrenServiceName } from "./module-path.ts";
import { checkDesigners, designerFacts, probeDesigner } from "./designer.ts";
import { emitProgram } from "./emit-ts.ts";
import { GenerationError, findTaggedModules, readProgram } from "./program.ts";
import { readTags } from "./tags.ts";

const REPO = join(import.meta.dir, "../../..");

test("key consume documentation states both TypeScript and Wren behavior", () => {
  const signatures = readFileSync(join(REPO, "docs/wren/SIGNATURES.md"), "utf8");
  expect(signatures).toContain(
    "Stops the key reaching the widgets around this one. From Wren, prevents a held key's default",
  );
  expect(signatures).toContain(
    "Keeps the key from the window's content: the handler took it. From Wren, prevents a held key's default",
  );
});
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** A throwaway tree with a tsconfig and the given files. */
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "wren-gen-test-"));
  roots.push(root);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "esnext",
        module: "esnext",
        moduleResolution: "bundler",
        allowImportingTsExtensions: true,
        noEmit: true,
      },
      include: ["sdk/**/*.ts"],
    }),
  );
  for (const [path, text] of Object.entries(files)) put(path, text);
  return root;
}

/** The problems generation reports for a fixture, or [] when it succeeds. */
function problems(files: Record<string, string>): string[] {
  const root = fixture(files);
  try {
    readProgram(root, findTaggedModules(root));
    return [];
  } catch (error) {
    if (error instanceof GenerationError) return [...error.problems];
    throw error;
  }
}

const service = (body: string) => `/**
 * A fixture service.
 *
 * @wren-service
 */

${body}
`;

/** A handle class `Catalog` with the given members, in a tagged module. */
const catalog = (members: string) =>
  service(`/** A named catalogue.
 * @wren-handle
 */
export class Catalog {
  /** Makes a catalogue. */
  constructor() {}
${members}
}`);

const indexedSource = service(`/** A named catalogue.
 * @wren-handle
 */
export class Catalog {
  /** Makes a catalogue. */
  constructor() {}
  /** Reads the item named name.
   * @wren-operator []
   */
  lookup(name: string): string { return "item:" + name; }
  /** Reads a normal method beside the operator. */
  label(name: string): string { return "label:" + name; }
}`);

describe("Wren mirrors the TypeScript tree", () => {
  test.each([
    ["sdk/std/time.ts", "std/time", "Time"],
    ["sdk/std/timers.ts", "std/timers", "Timers"],
    [
      "sdk/system/dialog/internal/file-picker.ts",
      "system/dialog/internal/file-picker",
      "FilePicker",
    ],
    ["sdk/system/files/index.ts", "system/files", "Files"],
    ["sdk/system/scripting/bus.ts", "system/scripting/bus", "Bus"],
    ["sdk/system/files.ts", "system/files", "Files"],
    ["sdk/std/json.ts", "std/json", "Json"],
    ["sdk/gui/toolkit.tsx", "gui/toolkit", "Toolkit"],
    ["./sdk/system/prefs.ts", "system/prefs", "Prefs"],
  ])("%s → import %p for %s", (path, module, name) => {
    expect(wrenModulePath(path)).toBe(module);
    expect(wrenServiceName(path)).toBe(name);
  });

  test("a path that names no module is refused", () => {
    expect(() => wrenModulePath("index.ts")).toThrow();
    expect(() => wrenModulePath("sdk/main.ts")).toThrow();
    expect(() => wrenModulePath("sdk/index.ts")).toThrow();
  });
});

describe("tags", () => {
  const tag = (name: string, text = "") => ({ name, text });

  test("an unknown @wren-* tag is an error; other JSDoc tags are ignored", () => {
    const { errors } = readTags([tag("wren-hiden"), tag("param", "x")], "member", "sdk/x.ts: f");
    expect(errors).toEqual([
      "sdk/x.ts: f: @wren-hiden is not a @wren-* tag (see .claude/rules/wren.md § Bindings).",
    ]);
  });

  test("a tag in the wrong place is an error", () => {
    const { errors } = readTags([tag("wren-tray")], "member", "sdk/x.ts: f");
    expect(errors[0]).toContain("@wren-tray does not apply to a member (only: class)");
  });

  test("@wren-coalesce: every call, a field's value, per a field, or both", () => {
    const read = (text: string) => readTags([tag("wren-coalesce", text)], "member", "sdk/x.ts: f");
    expect(read("").tags.coalesce).toEqual({});
    expect(read("state=over").tags.coalesce).toEqual({ when: { field: "state", equals: "over" } });
    expect(read("per=id").tags.coalesce).toEqual({ per: "id" });
    expect(read("phase=move per=id").tags.coalesce).toEqual({
      when: { field: "phase", equals: "move" },
      per: "id",
    });
    expect(read("fn").tags).toMatchObject({ coalesceParam: "fn", coalesce: {} });
    expect(read("fn state=over").tags).toMatchObject({
      coalesceParam: "fn",
      coalesce: { when: { field: "state", equals: "over" } },
    });
    for (const bad of ["state=over phase=move", "per=a per=b", 'state="over"'])
      expect(read(bad).errors[0]).toContain("@wren-coalesce takes nothing");
    expect(readTags([tag("wren-coalesce")], "class", "sdk/x.ts: C").errors[0]).toContain(
      "does not apply to a class",
    );
  });

  test("@wren-category names a control's Toolbox group, on a class only", () => {
    const { tags, errors } = readTags([tag("wren-category", "Data")], "class", "sdk/x.ts: Grid");
    expect(errors).toEqual([]);
    expect(tags.category).toBe("Data");
    expect(readTags([tag("wren-category", "Data")], "member", "sdk/x.ts: f").errors[0]).toContain(
      "does not apply to a member",
    );
  });

  test("@wren-slot names a Widget parameter's slot, with a label", () => {
    const { tags, errors } = readTags(
      [tag("wren-slot", "paneA a First pane"), tag("wren-slot", "paneB b")],
      "member",
      "sdk/x.ts: Split constructor",
    );
    expect(errors).toEqual([]);
    expect(tags.slots).toEqual([
      { param: "paneA", name: "a", label: "First pane" },
      { param: "paneB", name: "b", label: "B" },
    ]);
    expect(readTags([tag("wren-slot", "paneA")], "member", "sdk/x.ts: f").errors[0]).toContain(
      "takes a parameter's name, the slot's name (or key=listProperty) and a label",
    );
    expect(
      readTags([tag("wren-slot", "x a"), tag("wren-slot", "y a")], "member", "sdk/x.ts: f")
        .errors[0],
    ).toContain('names the slot "a" twice');
  });

  test("a keyed @wren-slot names a list property whose values are the slots", () => {
    const { tags, errors } = readTags(
      [tag("wren-slot", "widget value=tabLabels Page")],
      "member",
      "sdk/x.ts: Tabbed.pane",
    );
    expect(errors).toEqual([]);
    expect(tags.slots).toEqual([
      { param: "widget", name: "", label: "Page", keyed: { param: "value", list: "tabLabels" } },
    ]);
  });

  test("@wren-tray marks a class for the component tray", () => {
    const { tags, errors } = readTags([tag("wren-tray", "icon=clock")], "class", "sdk/x.ts: Timer");
    expect(errors).toEqual([]);
    expect(tags.tray).toBe("icon=clock");
  });
});

describe("generation never guesses", () => {
  test("a tagged fixture module generates", () => {
    expect(
      problems({
        "sdk/greeter.ts": service(`/** Says hello to name. */
export function hello(name: string): string {
  return "hi " + name;
}`),
      }),
    ).toEqual([]);
  });

  test("a union of unnamed object types fails, naming the declaration", () => {
    const found = problems({
      "sdk/greeter.ts": service(`/** Reads something. */
export function read(key: { a: number } | { b: string }): string {
  return String(key);
}`),
    });
    expect(found.length).toBe(1);
    expect(found[0]).toContain("sdk/greeter.ts");
    expect(found[0]).toContain("no one type alias names");
  });

  test("a union of scalars is a oneOf; a named union of objects is a record taken, a value returned", () => {
    const root = fixture({
      "sdk/greeter.ts": service(`/** A length: pixels or a unit. */
export type Size = { readonly unit: "px"; readonly value: number } | { readonly unit: "auto" };
/** Reads something. */
export function read(key: string | number, size: number | Size, level: 1 | 2 | 3): string {
  return String(key) + String(size) + String(level);
}
/** The current size. */
export function current(): Size {
  return { unit: "auto" };
}`),
    });
    const ir = readProgram(root, findTaggedModules(root));
    const [read, current] = requireFixture(
      ir.modules[0].service,
      "gen.test.ts:271: expected ir.modules[0].service",
    ).functions;
    // Taken: a Map literal of the variants' fields, each optional unless
    // every variant has it; the variants' literals merge into an enum.
    expect(read.params.map((p) => p.type)).toEqual([
      { k: "oneOf", of: [{ k: "string" }, { k: "num" }] },
      {
        k: "oneOf",
        of: [
          { k: "num" },
          {
            k: "record",
            fields: [
              expect.objectContaining({
                name: "unit",
                type: { k: "enum", options: ["px", "auto"] },
              }),
              expect.objectContaining({ name: "value", type: { k: "num", optional: true } }),
            ],
            name: "Size",
            union: { ts: "Size", file: "sdk/greeter.ts" },
          },
        ],
      },
      { k: "int", literals: [1, 2, 3] },
    ]);
    // The literals reach the descriptor for the editor's types; the wire
    // stays an Int (the adapter narrows).
    const emitted = [...emitProgram(ir).values()].join("\n");
    expect(emitted).toContain(`"level": t.literals(t.int, [1,2,3])`);
    // Returned: one value class.
    expect(current.returns).toEqual({ k: "value", cls: "Size" });
    const size = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Size"),
      'gen.test.ts:302: expected ir.modules[0].classes.find((c) => c.name === "Size")',
    );
    expect(size.union).toBe(true);
    expect(size.fields.map((f) => [f.name, f.type.optional ?? false])).toEqual([
      ["unit", false],
      ["value", true],
    ]);
  });

  test("the same union settled by @wren-type generates (any value, its text)", () => {
    expect(
      problems({
        "sdk/greeter.ts": service(`/** Reads something.
 *  @wren-type key = Printable */
export function read(key: string | number): string {
  return String(key);
}`),
      }),
    ).toEqual([]);
  });

  test("@wren-type speaks the annotation notation (T7)", () => {
    const root = fixture({
      "sdk/greeter.ts": service(`/** Reads something.
 *  @wren-type side = "left" or "right"
 *  @wren-type counts = Map(of String, Int)
 *  @wren-type keys = List(of Printable) or Null */
export function read(side: unknown, counts: unknown, keys: unknown): string {
  return String(keys) + String(side) + String(counts);
}`),
    });
    const fn = requireFixture(
      readProgram(root, findTaggedModules(root)).modules[0].service,
      "gen.test.ts:332: expected readProgram(root, findTaggedModules(root)).modules[0].service",
    ).functions[0];
    expect(fn.params.map((p) => p.type)).toEqual([
      { k: "enum", options: ["left", "right"] },
      { k: "map", of: { k: "int" } },
      { k: "list", of: { k: "text" }, optional: true },
    ]);
    // The retired t.* mini-language is refused, naming the notation.
    expect(
      problems({
        "sdk/greeter.ts": service(`/** Reads something.
 *  @wren-type key = list(num) */
export function read(key: unknown): string {
  return String(key);
}`),
      }).join(),
    ).toContain("is not a type in the annotation notation");
  });

  test("an enum's options follow the source, not TypeScript's literal-creation order", () => {
    const root = fixture({
      // Generated first, so TypeScript makes the "padded" and "overlay"
      // literal types before "inline" and orders any union of them that way.
      "sdk/early.ts": service(`/** Its mode. */
export function mode(): "padded" | "overlay" {
  return "overlay";
}`),
      "sdk/greeter.ts": service(`type Variant = "inline" | "overlay" | "padded";
/** Shows it. */
export function show(variant?: Variant): string {
  return variant ?? "inline";
}`),
    });
    const ir = readProgram(root, findTaggedModules(root));
    const fn = requireFixture(
      requireFixture(
        ir.modules.find((m) => m.module === "greeter"),
        'gen.test.ts:365: expected ir.modules.find((m) => m.module === "greeter")',
      ).service,
      'gen.test.ts:365: expected ir.modules.find((m) => m.module === "greeter")!.service',
    ).functions[0];
    expect(fn.params[0].type).toMatchObject({
      k: "enum",
      options: ["inline", "overlay", "padded"],
    });
  });

  test("a String-keyed record of scalars is a map; of anything else it fails", () => {
    const root = fixture({
      "sdk/greeter.ts": service(`/** Sends headers. */
export function send(headers: Readonly<Record<string, string>>, counts: { [k: string]: number }, mixed: Record<string, string | number | boolean>, lists: Record<string, string[]>): void {
  void headers;
  void counts;
  void mixed;
  void lists;
}`),
    });
    const fn = requireFixture(
      readProgram(root, findTaggedModules(root)).modules[0].service,
      "gen.test.ts:382: expected readProgram(root, findTaggedModules(root)).modules[0].service",
    ).functions[0];
    expect(fn.params.map((p) => p.type)).toEqual([
      { k: "map", of: { k: "string" } },
      { k: "map", of: { k: "num" } },
      { k: "map", of: { k: "oneOf", of: [{ k: "string" }, { k: "num" }, { k: "bool" }] } },
      { k: "map", of: { k: "list", of: { k: "string" } } },
    ]);
    const found = problems({
      "sdk/greeter.ts": service(`/** Sends mixed maps. */
export function send(mixed: Record<string, string | string[]>): void {
  void mixed;
}`),
    });
    expect(found.length).toBe(1);
    expect(found[0]).toContain("a Map's values must be scalars");
  });

  test("a Map of plain values converts each entry", () => {
    const root = fixture({
      "sdk/greeter.ts": service(`/** A place. */
export interface Place {
  /** Its name. */
  readonly name: string;
  /** Its floor, when known. */
  readonly floor?: number;
}
/** Where each person is. */
export function where(): Record<string, Place> {
  return {};
}`),
    });
    const ir = readProgram(root, findTaggedModules(root));
    const fn = requireFixture(
      ir.modules[0].service,
      "gen.test.ts:414: expected ir.modules[0].service",
    ).functions[0];
    expect(fn.returns).toEqual({ k: "map", of: { k: "value", cls: "Place" } });
    const emitted = [...emitProgram(ir).values()].join("\n");
    expect(emitted).toContain("t.map(t.value(Place))");
  });

  test("a bus property is a read-only static property with an on<Name>Change function", () => {
    const root = fixture({
      "sdk/system/bus.ts": `export interface BusProperty<T> {
  get(): T;
  set(next: T): void;
  on(fn: (next: T, prev: T | undefined) => void): () => boolean;
}
export function property<T>(topic: string, initial: T): BusProperty<T> {
  let v = initial;
  void topic;
  return { get: () => v, set: (n) => void (v = n), on: () => () => true };
}`,
      "sdk/greeter.ts": service(`import { property } from "./system/bus.ts";
/** The greeter's mood. */
export const mood = property<"calm" | "busy">("t.mood", "calm");
/** The people listening. */
export const listeners = property<string[]>("t.listeners", []);`),
    });
    const m = requireFixture(
      readProgram(root, findTaggedModules(root)).modules.find((x) => x.file === "sdk/greeter.ts"),
      'gen.test.ts:436: expected readProgram(root, findTaggedModules(root)).modules.find( (x) => x.file === "sdk/greeter.ts", )',
    );
    expect(
      requireFixture(m.service, "gen.test.ts:439: expected m.service").props.map((p) => [
        p.name,
        p.type,
      ]),
    ).toEqual([
      ["mood", { k: "enum", options: ["calm", "busy"] }],
      ["listeners", { k: "list", of: { k: "string" } }],
    ]);
    const change = requireFixture(
      requireFixture(m.service, "gen.test.ts:442: expected m.service").functions.find(
        (f) => f.name === "onMoodChange",
      ),
      'gen.test.ts:442: expected m.service!.functions.find((f) => f.name === "onMoodChange")',
    );
    const emitted = [...emitProgram(readProgram(root, findTaggedModules(root))).values()].join(
      "\n",
    );
    expect(emitted).toContain("previous: ((value) => value == null ? null : [...value])(prev)");
    expect(change.busChange).toBe("mood");
    expect(change.params.map((p) => p.context ?? p.type.k)).toEqual(["fn", "signal"]);
    const sample = requireFixture(
      m.classes.find((c) => c.name === "MoodChangeEvent"),
      'gen.test.ts:445: expected m.classes.find((c) => c.name === "MoodChangeEvent")',
    );
    expect(sample.fields.map((f) => [f.name, !!f.type.optional])).toEqual([
      ["value", false],
      ["previous", true],
    ]);
  });

  test("unknown is not a wire type", () => {
    const found = problems({
      "sdk/greeter.ts": service(`/** Keeps anything. */
export function keep(value: unknown): void {
  void value;
}`),
    });
    expect(found.join("\n")).toContain("is not a wire type: tighten the TypeScript signature");
  });

  test("an unknown tag fails generation", () => {
    const found = problems({
      "sdk/greeter.ts": service(`/** Says hello.
 *  @wren-nmae greet */
export function hello(): string {
  return "hi";
}`),
    });
    expect(found.join("\n")).toContain("@wren-nmae is not a @wren-* tag");
  });
});

describe("a public module re-exports its internals (tree-reorg plan § 0)", () => {
  const internalFiles = {
    "sdk/files/internal/entry.ts": `/** A file's name and size. */
export class Entry {
  /** Makes an entry. */
  constructor(
    /** The name. */
    readonly name: string,
  ) {}
}
`,
    "sdk/files/internal/open.ts": `import { Entry } from "./entry.ts";
/** Opens a file by name. */
export function open(name: string): Entry {
  return new Entry(name);
}
`,
    "sdk/other.ts": service(`/** Says hi. */
export function hi(): string {
  return "hi";
}`),
  };

  test("re-exported functions and classes are the public module's own", () => {
    const root = fixture({
      ...internalFiles,
      "sdk/files.ts": service(`export { open } from "./files/internal/open.ts";
export { Entry } from "./files/internal/entry.ts";
export { hi } from "./other.ts";`),
    });
    const ir = readProgram(root, findTaggedModules(root));
    const files = requireFixture(
      ir.modules.find((m) => m.module === "files"),
      'gen.test.ts:505: expected ir.modules.find((m) => m.module === "files")',
    );
    expect(files.service?.functions.map((f) => f.name)).toEqual(["open"]);
    expect(files.classes.map((c) => [c.name, c.module, c.file])).toEqual([
      ["Entry", "files", "sdk/files/internal/entry.ts"],
    ]);
    // A re-export of another PUBLIC module stays that module's.
    expect(
      requireFixture(
        ir.modules.find((m) => m.module === "other"),
        'gen.test.ts:512: expected ir.modules.find((m) => m.module === "other")',
      ).service?.functions.map((f) => f.name),
    ).toEqual(["hi"]);
    expect(ir.modules.map((m) => m.module)).not.toContain("files/internal/entry");
  });

  test("a class under internal/ reached without a re-export is an error", () => {
    expect(
      problems({
        ...internalFiles,
        "sdk/files.ts": service(`export { open } from "./files/internal/open.ts";`),
      }),
    ).toEqual([
      "sdk/files/internal/entry.ts: Entry: a member's type reaches this class under internal/, and no public module re-exports it; export it from the area's public file.",
    ]);
  });
});

describe("widgets: classes a script makes and chains", () => {
  const files = {
    "sdk/ui.ts": `/**
 * A fixture toolkit.
 *
 * @wren-service
 */
export { Label, Base } from "./ui/internal/widgets.ts";
`,
    "sdk/ui/internal/widgets.ts": `/** The root. */
export class Base {
  #text = "";
  protected constructor() {}
  /** Sets the text. */
  text(value: string): this {
    this.#text = value;
    return this;
  }
  /** The text. */
  getText(): string {
    return this.#text;
  }
  /** Puts children inside. */
  children(list: readonly Base[]): this {
    void list;
    return this;
  }
  /** The user clicked it. */
  onClick(handler: (sample: { readonly x: number; readonly y: number }) => void): this {
    void handler;
    return this;
  }
  /** The value changed. */
  onInput(handler: (value: number) => void): this {
    void handler;
    return this;
  }
}
/** A label. */
export class Label extends Base {
  /** Makes a label with its text. */
  constructor(text?: string) {
    super();
    if (text !== undefined) this.text(text);
  }
}
`,
  };

  test("a public constructor, fluent members, a reader-backed property, events", () => {
    const ir = readProgram(fixture(files), ["sdk/ui.ts"]);
    const ui = requireFixture(
      ir.modules.find((m) => m.module === "ui"),
      'gen.test.ts:580: expected ir.modules.find((m) => m.module === "ui")',
    );
    const base = requireFixture(
      ui.classes.find((c) => c.name === "Base"),
      'gen.test.ts:581: expected ui.classes.find((c) => c.name === "Base")',
    );
    const label = requireFixture(
      ui.classes.find((c) => c.name === "Label"),
      'gen.test.ts:582: expected ui.classes.find((c) => c.name === "Label")',
    );
    expect(base.constructor).toBeNull();
    expect(label.constructor?.params.map((p) => p.name)).toEqual(["text"]);
    expect(label.extends).toBe("Base");
    expect(label.methods).toEqual([]);
    expect(base.methods.filter((m) => m.fluent).map((m) => m.name)).toEqual([
      "text",
      "children",
      "each",
    ]);
    // A container follows a list through std/signal (a VM member).
    expect(base.methods.find((m) => m.name === "each")?.vm).toEqual({ kind: "each" });
    expect(base.props.map((p) => [p.name, p.sugar])).toEqual([
      ["text", { get: "getText", set: "text" }],
    ]);
    expect(base.events.map((e) => [e.name, e.sample, e.spread])).toEqual([
      ["Click", "BaseClickEvent", false],
      ["Input", "BaseInputEvent", true],
    ]);
    // Every event sample carries `source`: the object whose event it is,
    // named (not imported) as the classes that fire it share — the sample's
    // type parameter, bounded by that class (`BaseInputEvent(of T as Base)`).
    const input = requireFixture(
      ui.classes.find((c) => c.name === "BaseInputEvent"),
      'gen.test.ts:604: expected ui.classes.find((c) => c.name === "BaseInputEvent")',
    );
    expect(input.fields.map((f) => f.name)).toEqual(["value", "source"]);
    expect(input.typeParams).toEqual([{ name: "T", bound: "Base" }]);
    expect(input.fields[1].type).toEqual({
      k: "handle",
      cls: "Base",
      byName: true,
      optional: true,
      param: "T",
    });
  });

  test("@wren-coalesce reaches the event; on anything but an event hook it fails", () => {
    const tagged = {
      ...files,
      "sdk/ui/internal/widgets.ts": files["sdk/ui/internal/widgets.ts"].replace(
        "  /** The value changed. */",
        "  /**\n   * The value changed.\n   *\n   * @wren-coalesce\n   */",
      ),
    };
    const ir = readProgram(fixture(tagged), ["sdk/ui.ts"]);
    const base = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Base"),
      'gen.test.ts:625: expected ir.modules[0].classes.find((c) => c.name === "Base")',
    );
    expect(base.events.map((e) => [e.name, e.coalesce])).toEqual([
      ["Click", undefined],
      ["Input", {}],
    ]);
    const misplaced = {
      ...files,
      "sdk/ui/internal/widgets.ts": files["sdk/ui/internal/widgets.ts"].replace(
        "  /** Sets the text. */",
        "  /**\n   * Sets the text.\n   *\n   * @wren-coalesce\n   */",
      ),
    };
    expect<unknown[]>(problems(misplaced)).toEqual([
      expect.stringContaining("@wren-coalesce is for an on<Stem>(handler) event hook"),
    ]);
  });

  test("@wren-borrowed marks a frame-scoped event and rejects an ordinary method", () => {
    const tagged = {
      ...files,
      "sdk/ui/internal/widgets.ts": files["sdk/ui/internal/widgets.ts"].replace(
        "  /** The value changed. */",
        "  /**\n   * The value changed.\n   * @wren-borrowed\n   */",
      ),
    };
    const ir = readProgram(fixture(tagged), ["sdk/ui.ts"]);
    const base = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Base"),
      'gen.test.ts:651: expected ir.modules[0].classes.find((c) => c.name === "Base")',
    );
    expect(base.events.find((e) => e.name === "Input")?.borrowed).toBe(true);
    const misplaced = {
      ...files,
      "sdk/ui/internal/widgets.ts": files["sdk/ui/internal/widgets.ts"].replace(
        "  /** Sets the text. */",
        "  /**\n   * Sets the text.\n   * @wren-borrowed\n   */",
      ),
    };
    expect<unknown[]>(problems(misplaced)).toEqual([
      expect.stringContaining("@wren-borrowed is for an on<Stem>(handler) event hook"),
    ]);
  });

  test("@wren-coalesce names a block parameter and rejects a scalar", () => {
    const named = {
      "sdk/ticks.ts": service(`/** Repeats a block.
 * @wren-coalesce fn
 */
export function every(fn: () => void): void { fn(); }`),
    };
    const ir = readProgram(fixture(named), ["sdk/ticks.ts"]);
    expect(ir.modules[0].service.functions[0].params[0].type).toMatchObject({
      k: "fn",
      coalesce: {},
    });
    const scalar = {
      "sdk/ticks.ts": service(`/** Repeats a number.
 * @wren-coalesce ms
 */
export function every(ms: number): void {}`),
    };
    expect<unknown[]>(problems(scalar)).toEqual([
      expect.stringContaining("@wren-coalesce ms is for a block parameter"),
    ]);
  });

  test("@wren-hold key requires a local preventDefault flag on its sample", () => {
    const tagged = {
      ...files,
      "sdk/ui/internal/widgets.ts": files["sdk/ui/internal/widgets.ts"].replace(
        "  /** The value changed. */",
        "  /**\n   * The value changed.\n   * @wren-hold key\n   */",
      ),
    };
    expect<unknown[]>(problems(tagged)).toEqual([
      expect.stringContaining(
        "Base.onInput: @wren-hold key needs a sample with an @wren-local preventDefault flag",
      ),
    ]);
  });

  describe("@wren-local <field>.<member>", () => {
    const dragging = (tag: string) => ({
      "sdk/ui.ts": files["sdk/ui.ts"].replace(
        'export { Label, Base } from "./ui/internal/widgets.ts";',
        'export { Label, Base, type DragSample } from "./ui/internal/widgets.ts";',
      ),
      "sdk/ui/internal/widgets.ts": files["sdk/ui/internal/widgets.ts"].replace(
        "/** The root. */\nexport class Base {",
        `/** A drag began. */
export interface DragSample {
  /** Where it was pressed. */
  readonly x: number;
  /**
   * Stops the drag.
   *
   * ${tag}
   */
  preventDefault(): void;
}
/** The root. */
export class Base {
  /** Stops a drag of it. */
  cancel(): this {
    return this;
  }
  /** A drag of it began. */
  onDrag(handler: (e: DragSample) => void): this {
    void handler;
    return this;
  }`,
      ),
    });

    test("the VM body records the call, then calls the field's member", () => {
      const ir = readProgram(fixture(dragging("@wren-local source.cancel")), ["sdk/ui.ts"]);
      const sample = requireFixture(
        ir.modules[0].classes.find((c) => c.name === "DragSample"),
        'gen.test.ts:738: expected ir.modules[0].classes.find((c) => c.name === "DragSample")',
      );
      expect(sample.flags).toEqual([
        { name: "preventDefault", description: "Stops the drag.", alsoCalls: "source.cancel" },
      ]);
      const emitted = [...emitProgram(ir).values()].join("\n");
      expect(emitted).toContain(
        String.raw`{ wren: "_called_preventDefault = Answers_.report_(answer_, \"preventDefault\")\nif (source != null) source.cancel()" }`,
      );
    });

    test("a field the value lacks, a member its class lacks, or a bad argument is an error", () => {
      expect<unknown[]>(problems(dragging("@wren-local origin.cancel"))).toEqual([
        expect.stringContaining(
          "DragSample.preventDefault: @wren-local origin.cancel: DragSample has no field origin.",
        ),
      ]);
      expect<unknown[]>(problems(dragging("@wren-local source.vanish"))).toEqual([
        expect.stringContaining(
          "DragSample.preventDefault: @wren-local source.vanish: source is a Base, which has no vanish() to call.",
        ),
      ]);
      expect<unknown[]>(problems(dragging("@wren-local x.cancel"))).toEqual([
        expect.stringContaining("@wren-local x.cancel: x is not a handle."),
      ]);
      expect<unknown[]>(problems(dragging("@wren-local cancel"))).toEqual([
        expect.stringContaining("takes nothing, or the field and member the VM body also calls"),
      ]);
    });
  });

  // A declaration is left out of Wren by its own tag, with the reason Help
  // shows: no name list, so the class and member names are the fixture's.
  const leaving = (tag: string, reason = "It reads too late for a script.") => ({
    ...files,
    "sdk/ui/internal/widgets.ts": files["sdk/ui/internal/widgets.ts"].replace(
      "  /** Puts children inside. */",
      `  /** Puts children inside.\n   * @${tag} ${reason}\n   */`,
    ),
  });

  test("@wren-ts-only and @wren-after-release leave a member out, with the reason, on the IR", () => {
    for (const [tag, kind] of [
      ["wren-ts-only", "ts-only"],
      ["wren-after-release", "after-release"],
    ] as const) {
      const ir = readProgram(fixture(leaving(tag)), ["sdk/ui.ts"]);
      const base = requireFixture(
        ir.modules[0].classes.find((c) => c.name === "Base"),
        'gen.test.ts:856: expected ir.modules[0]!.classes.find((c) => c.name === "Base")',
      );
      expect(base.methods.map((m) => m.name)).not.toContain("children");
      expect(ir.leftOut).toEqual([
        {
          key: "Base.children",
          kind,
          reason: "It reads too late for a script.",
          file: "sdk/ui/internal/widgets.ts",
        },
      ]);
    }
    expect(readProgram(fixture(files), ["sdk/ui.ts"]).leftOut).toEqual([]);
  });

  test("a left-out class drops out of Wren; a member whose type reaches it must be left out too", () => {
    const withPanel = (panelTag: string, memberTag: string) => ({
      "sdk/ui.ts": `/**
 * A fixture toolkit.
 *
 * @wren-service
 */
export { Shelf, Panel } from "./ui/internal/shelf.ts";
`,
      "sdk/ui/internal/shelf.ts": `/** A panel.
 * ${panelTag}
 */
export class Panel {
  /** Makes one. */
  constructor() {}
}
/** A shelf. */
export class Shelf {
  /** Makes one. */
  constructor() {}
  /** Its panel.${memberTag ? `\n   * ${memberTag}` : ""}
   */
  panel(): Panel { return new Panel(); }
}
`,
    });
    const ir = readProgram(
      fixture(
        withPanel(
          "@wren-after-release Panels come later.",
          "@wren-after-release Panels come later.",
        ),
      ),
      ["sdk/ui.ts"],
    );
    expect(ir.modules[0].classes.map((c) => c.name)).toEqual(["Shelf"]);
    expect(ir.leftOut.map((x) => x.key)).toEqual(["Panel", "Shelf.panel"]);
    expect<unknown[]>(problems(withPanel("@wren-after-release Panels come later.", ""))).toEqual([
      expect.stringContaining(
        "a member's type reaches this @wren-after-release class; leave the member out too",
      ),
    ]);
  });

  test("the reason is a sentence, and a declaration is left out for one reason", () => {
    expect<unknown[]>(problems(leaving("wren-ts-only", ""))).toEqual([
      expect.stringContaining("@wren-ts-only takes the reason Wren does not have it"),
    ]);
    expect<unknown[]>(problems(leaving("wren-ts-only", "too late"))).toEqual([
      expect.stringContaining("@wren-ts-only takes the reason Wren does not have it"),
    ]);
    expect<unknown[]>(
      problems(leaving("wren-ts-only", "It is late.\n   * @wren-after-release It is later.")),
    ).toEqual([expect.stringContaining("@wren-after-release contradicts @wren-ts-only")]);
    expect<unknown[]>(
      problems(leaving("wren-ts-only", "It is late.\n   * @wren-hidden it is gone")),
    ).toEqual([expect.stringContaining("@wren-ts-only and @wren-hidden contradict")]);
  });
});

describe("on-request lists: items and selectedItem by shape, @wren-template", () => {
  /** A list class (not named Repeater) with the on-request rows API. */
  const feed = (template: string) => ({
    "sdk/feed.ts": `/**
 * A fixture list.
 *
 * @wren-service
 */
export { Feed, Story, Slot, type SlotRequest } from "./feed/internal/feed.ts";
`,
    "sdk/feed/internal/feed.ts": `/** A row the program fills. */
export class Slot {
  protected constructor() {}
  /** Puts a child in. */
  child(w: Slot): this {
    void w;
    return this;
  }
}
/** A row request. */
export interface SlotRequest {
  /** Where. */
  readonly index: number;
  /** Its key. */
  readonly key: string | number;
  /** The row. */
  readonly row: Slot;
}
/** A list of rows on request. */
export class Feed {
  /** Makes one. */
  constructor() {}
  /** Gives the rows their keys. */
  rowKeys(keys: readonly (string | number)[]): this {
    void keys;
    return this;
  }
  /** Changes the keys in one place. */
  spliceRowKeys(
    at: number,
    removed: number,
    keys: readonly (string | number)[],
    expected: number,
  ): this {
    void at;
    void removed;
    void keys;
    void expected;
    return this;
  }
  /** Picks the row with that key. */
  selectedKey(key: string | number | null): this {
    void key;
    return this;
  }
  /** The picked key. */
  getSelectedKey(): string | number | null {
    return null;
  }
  /**
   * A row is needed.${template}
   */
  onRowNeeded(handler: (request: SlotRequest) => void): this {
    void handler;
    return this;
  }
  /** A row went back. */
  onRowReleased(handler: (request: SlotRequest) => void): this {
    void handler;
    return this;
  }
  /** The pick changed. */
  onSelectionChange(handler: (selectedIndex: number | null) => void): this {
    void handler;
    return this;
  }
}
/** A feed of stories, with no members of its own. */
export class Story extends Feed {}
`,
  });

  test("a class with the on-request rows API gets items and selectedItem by shape", () => {
    const ir = readProgram(fixture(feed("")), ["sdk/feed.ts"]);
    const cls = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Feed"),
      'gen.test.ts:1001: expected ir.modules[0]!.classes.find((c) => c.name === "Feed")',
    );
    expect(cls.methods.find((m) => m.name === "items")?.vm).toEqual({ kind: "items" });
    expect(cls.methods.find((m) => m.name === "items")?.fluent).toBe(true);
    expect(cls.props.find((p) => p.name === "selectedItem")?.vm).toEqual({
      kind: "selectedItem",
    });
    expect(cls.methods.find((m) => m.name === "linkSelectedItem")?.vm).toEqual({
      kind: "selectedItem",
      mode: "link",
    });
    expect(cls.methods.find((m) => m.name === "bindSelectedItem")?.vm).toEqual({
      kind: "selectedItem",
      mode: "bind",
    });
    // Its own pick made in code is followed in the VM after the post.
    expect(cls.methods.find((m) => m.name === "selectedKey")?.after).toBe(
      "Signal.codePick_(this, key)",
    );
    // A subclass inherits them through Wren's own inheritance.
    const story = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Story"),
      'gen.test.ts:1020: expected ir.modules[0]!.classes.find((c) => c.name === "Story")',
    );
    expect(story.extends).toBe("Feed");
    expect(story.methods.map((m) => m.name)).not.toContain("items");
    // Without @wren-template the class declares no row template.
    expect(cls.template).toBeUndefined();
    // And the Repeater the toolkit ships has them too.
    const generated = readFileSync(join(REPO, "sdk/wren/generated/gui/lists/Repeater.ts"), "utf8");
    expect(generated).toContain("return Signal.rows_(this, source, render)");
    expect(generated).toContain("Signal.pickLink_(this, cell)");
  });

  /** The feed with a member that makes a row from an item's text. */
  const withDefaultRow = (files: Record<string, string>) => ({
    ...files,
    "sdk/feed/internal/feed.ts": files["sdk/feed/internal/feed.ts"].replace(
      "  /** A row went back. */",
      "  /** The row an item gets with no row of its own. */\n  defaultRow(label: string): Slot {\n    void label;\n    return new Slot();\n  }\n  /** A row went back. */",
    ),
  });

  test("@wren-template records the template in designer metadata", async () => {
    const ir = readProgram(
      fixture(withDefaultRow(feed("\n   *\n   * @wren-template default=defaultRow"))),
      ["sdk/feed.ts"],
    );
    const cls = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Feed"),
      'gen.test.ts:1045: expected ir.modules[0]!.classes.find((c) => c.name === "Feed")',
    );
    expect(cls.template).toEqual({ default: "defaultRow" });
    // default= gives items(source) with no block, rendering the item's text:
    // on a class that declares the rows API itself, as one member whose
    // block is optional (a descriptor holds one member per name).
    const items = cls.methods.filter((m) => m.name === "items");
    expect(items).toHaveLength(1);
    expect(items[0].vm).toEqual({
      kind: "items",
      default: { render: "defaultRow", alignment: false },
    });
    expect(items[0].params.map((p) => [p.name, p.type.optional ?? false])).toEqual([
      ["source", false],
      ["render", true],
    ]);
    // The shipped Select is such a class: one items, with or without a block.
    const select = readFileSync(join(REPO, "sdk/wren/generated/gui/lists/Select.ts"), "utf8");
    expect(select.match(/^    items: method\(/gm)).toHaveLength(1);
    expect(select).toContain("render == null ? Fn.new {|item, index| defaultRow(item.toString)");
    // A default= naming nothing that makes a row is an error.
    expect<unknown[]>(problems(feed("\n   *\n   * @wren-template default=defaultRow"))).toEqual([
      expect.stringContaining("default=defaultRow names no method"),
    ]);
    const { RepeaterDesign } = await import("../generated/designer/Repeater.ts");
    expect(RepeaterDesign.template).toEqual({
      items: "items",
      selected: "selectedItem",
      across: { key: "direction", value: "row" },
      picks: "rowsSelectable",
    });
    // On a class without the rows API it is an error.
    expect<unknown[]>(
      problems({
        ...feed(""),
        "sdk/feed/internal/feed.ts": feed("")
          ["sdk/feed/internal/feed.ts"].replace(
            "  /** A row went back. */",
            "  /**\n   * Something.\n   *\n   * @wren-template\n   */\n  onOther(handler: () => void): this {\n    void handler;\n    return this;\n  }\n  /** A row went back. */",
          )
          .replace(/  \/\*\* Gives the rows their keys\. \*\/\n  rowKeys[^}]*}\n/, ""),
      }),
    ).toEqual([expect.stringContaining("@wren-template")]);
  });

  test("a subclass declares its own default row on the hook it overrides", () => {
    const files = withDefaultRow(feed(""));
    files["sdk/feed/internal/feed.ts"] = files["sdk/feed/internal/feed.ts"].replace(
      "/** A feed of stories, with no members of its own. */\nexport class Story extends Feed {}",
      "/** A feed of stories, with a default row. */\nexport class Story extends Feed {\n  /**\n   * A row is needed.\n   *\n   * @wren-template default=defaultRow\n   */\n  override onRowNeeded(handler: (request: SlotRequest) => void): this {\n    return super.onRowNeeded(handler);\n  }\n}",
    );
    const ir = readProgram(fixture(files), ["sdk/feed.ts"]);
    const story = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Story"),
      'gen.test.ts:1091: expected ir.modules[0]!.classes.find((c) => c.name === "Story")',
    );
    expect(story.template).toEqual({ default: "defaultRow" });
    expect(story.methods.map((m) => m.name)).toEqual(["items"]);
    expect(story.methods[0].vm).toEqual({
      kind: "itemsDefault",
      render: "defaultRow",
      alignment: false,
    });
    // The shipped ListView renders an item's text by default, and still
    // takes Widget's alignment as a String.
    const generated = readFileSync(join(REPO, "sdk/wren/generated/gui/lists/ListView.ts"), "utf8");
    expect(generated).toContain("if (source is String) return super.items(source)");
    expect(generated).toContain("defaultRow(item.toString).bindText(Fn.new { item.toString })");
  });
  /** The feed with an enum setter and a boolean setter a template can name. */
  const withRowSetters = (files: Record<string, string>) => ({
    ...files,
    "sdk/feed/internal/feed.ts": files["sdk/feed/internal/feed.ts"]
      .replace(
        "/** A list of rows on request. */",
        '/** Which way the rows go. */\nexport type Flowing = "down" | "across";\n/** A list of rows on request. */',
      )
      .replace(
        "  /** A row went back. */",
        "  /** Which way the rows go. */\n  flowing(value: Flowing): this {\n    void value;\n    return this;\n  }\n  /** Whether a row may be picked. */\n  pickable(on = true): this {\n    void on;\n    return this;\n  }\n  /** A row went back. */",
      ),
  });

  test("@wren-template names the rows that lay the rows across and let one be picked", async () => {
    const tag = "\n   *\n   * @wren-template across=flowing:across picks=pickable";
    const ir = readProgram(fixture(withRowSetters(feed(tag))), ["sdk/feed.ts"]);
    const cls = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Feed"),
      "gen.test.ts: expected the Feed class",
    );
    expect(cls.template).toEqual({
      across: { key: "flowing", value: "across" },
      picks: "pickable",
    });
    expect<unknown[]>(problems(withRowSetters(feed(tag)))).toEqual([]);
    // Each must name a setter of the right shape, and the value must be one it takes.
    expect<unknown[]>(
      problems(withRowSetters(feed("\n   *\n   * @wren-template across=flowing:sideways"))),
    ).toEqual([
      expect.stringContaining(
        'across=flowing:sideways names no fluent setter of one enum that takes "sideways"',
      ),
    ]);
    expect<unknown[]>(
      problems(withRowSetters(feed("\n   *\n   * @wren-template picks=flowing"))),
    ).toEqual([expect.stringContaining("picks=flowing names no fluent setter of one Bool")]);
    // A word it does not know, a repeat, or across without its value fails.
    for (const bad of ["across=flowing", "picks=pickable picks=pickable", "sideways=flowing"])
      expect<unknown[]>(
        problems(withRowSetters(feed(`\n   *\n   * @wren-template ${bad}`))),
      ).toEqual([expect.stringContaining("@wren-template")]);
    // A subclass's own @wren-template keeps the fields it does not give:
    // the shipped ListView declares only its default row.
    const { ListViewDesign } = await import("../generated/designer/ListView.ts");
    expect(ListViewDesign.template).toEqual({
      items: "items",
      selected: "selectedItem",
      default: "defaultRow",
      across: { key: "direction", value: "row" },
      picks: "rowsSelectable",
    });
  });
});

describe("a tray item's disposal is the @wren-tray-dispose declaration", () => {
  /** A tray class under another name, whose own member lets it go. */
  const ticker = (tags: string, members = "") => ({
    "sdk/ticker.ts": service(`/** What a Ticker is made with. */
export interface TickerRows {
  /** Whether it counts. Default true. */
  readonly on?: boolean;
}

/**
 * Counts on a schedule.
 *
 * ${tags}
 */
export class Ticker {
  #on = true;
  /** Makes one from its rows. */
  constructor(rows: TickerRows = {}) {
    this.#on = rows.on !== false;
  }
  /** Whether it counts. */
  get on(): boolean {
    return this.#on;
  }
  set on(value: boolean) {
    this.#on = value;
  }
  /** Stops it for good. */
  halt(): void {
    this.#on = false;
  }
${members}
}`),
  });

  test("the declared member reaches the IR and the tray kind's designer record", async () => {
    const ir = readProgram(fixture(ticker("@wren-tray icon=clock\n * @wren-tray-dispose halt")), [
      "sdk/ticker.ts",
    ]);
    const cls = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Ticker"),
      'gen.test.ts:1146: expected ir.modules[0]!.classes.find((c) => c.name === "Ticker")',
    );
    expect(cls.trayDispose).toBe("halt");
    const { controls, problems: found } = await probeDesigner(ir, () => Promise.resolve({}));
    expect(found).toEqual([]);
    expect(controls.find((c) => c.widget === "Ticker")).toMatchObject({
      tray: true,
      trayDispose: "halt",
    });
    // Recorded only when declared.
    const bare = readProgram(fixture(ticker("@wren-tray icon=clock")), ["sdk/ticker.ts"]);
    const { controls: plain } = await probeDesigner(bare, () => Promise.resolve({}));
    expect(plain.find((c) => c.widget === "Ticker")).not.toHaveProperty("trayDispose");
  });

  test("it needs @wren-tray and an instance method of the class that takes nothing", () => {
    expect<unknown[]>(problems(ticker("@wren-tray-dispose halt"))).toEqual([
      expect.stringContaining("@wren-tray-dispose is for a @wren-tray class"),
    ]);
    expect<unknown[]>(
      problems(ticker("@wren-tray icon=clock\n * @wren-tray-dispose stop")),
    ).toEqual([
      expect.stringContaining(
        "@wren-tray-dispose stop names no instance method of the class that takes nothing",
      ),
    ]);
    expect<unknown[]>(
      problems(
        ticker(
          "@wren-tray icon=clock\n * @wren-tray-dispose pause",
          "  /** Pauses it for ms. */\n  pause(ms: number): void {\n    void ms;\n  }",
        ),
      ),
    ).toEqual([
      expect.stringContaining(
        "@wren-tray-dispose pause names no instance method of the class that takes nothing",
      ),
    ]);
    expect<unknown[]>(
      problems(ticker("@wren-tray icon=clock\n * @wren-tray-dispose halt now")),
    ).toEqual([expect.stringContaining("@wren-tray-dispose takes one name")]);
  });
});

describe("designer capabilities are declarations, not names", () => {
  /** A fixture toolkit whose controls are named like none of the toolkit's:
   *  `Choice` (tagged with `choiceTags`), `Fancy` (a Choice with nothing of
   *  its own) and `Crate` (tagged with `crateTags`). */
  const kit = (choiceTags: string, crateTags = "") => ({
    "sdk/kit.ts": `/**
 * A fixture toolkit.
 *
 * @wren-service
 */
export { Widget, Choice, Fancy, Crate } from "./kit/internal/widgets.ts";
`,
    "sdk/kit/internal/widgets.ts": `/** The root. */
export class Widget {
  protected constructor() {}
  /** Clips what overflows. */
  overflow(value: string): this {
    void value;
    return this;
  }
  /** The least width. */
  minW(value: number): this {
    void value;
    return this;
  }
  /** Keeps the text on one line. */
  nowrap(): this {
    return this;
  }
}
/**
 * One of a set of choices.
 *
 * @wren-control icon=square size=10x10
 * ${choiceTags}
 */
export class Choice extends Widget {
  #lit = false;
  /** Makes one. */
  constructor() {
    super();
  }
  /** Names its set. */
  join(name: string): this {
    void name;
    return this;
  }
  /** How many. */
  count(n: number): this {
    void n;
    return this;
  }
  /** Lights it. */
  lit(value: boolean): this {
    this.#lit = value;
    return this;
  }
  /** Whether it is lit. */
  isLit(): boolean {
    return this.#lit;
  }
}
/** A fancy choice, with nothing of its own. */
export class Fancy extends Choice {
  /** Makes one. */
  constructor() {
    super();
  }
}
/**
 * A crate.
 *
 * @wren-control icon=square size=10x10
 * @wren-container
 * ${crateTags}
 */
export class Crate extends Widget {
  /** Makes one. */
  constructor() {
    super();
  }
}
`,
  });
  const facts = (files: Record<string, string>) => {
    const ir = readProgram(fixture(files), ["sdk/kit.ts"]);
    const classes = new Map(ir.modules.flatMap((m) => m.classes.map((c) => [c.name, c] as const)));
    return (name: string) =>
      designerFacts(
        requireFixture(classes.get(name), "gen.test.ts:1274: expected classes.get(name)"),
        classes,
      );
  };

  test("@wren-exclusive-group names the member that sets a control's set; a subclass inherits it", async () => {
    const of = facts(kit("@wren-exclusive-group join"));
    expect(of("Choice").exclusiveGroup).toBe("join");
    expect(of("Fancy").exclusiveGroup).toBe("join");
    expect(of("Crate").exclusiveGroup).toBeUndefined();
    // The member must be a fluent method of one String.
    expect<unknown[]>(problems(kit("@wren-exclusive-group count"))).toEqual([
      expect.stringContaining("@wren-exclusive-group count names no fluent method of one String"),
    ]);
    expect<unknown[]>(problems(kit("@wren-exclusive-group nothing"))).toEqual([
      expect.stringContaining("@wren-exclusive-group nothing"),
    ]);
    // The toolkit's Radio declares it; nothing else does.
    const { RadioDesign } = await import("../generated/designer/Radio.ts");
    expect(RadioDesign.exclusiveGroup).toBe("group");
    const { DESIGNER_CONTROLS } = await import("../generated/designer/index.ts");
    expect(DESIGNER_CONTROLS.filter((d) => d.exclusiveGroup).map((d) => d.widget)).toEqual([
      "Radio",
    ]);
  });

  test("@wren-placed lists the fluent calls a control gets in a fixed box; a subclass inherits them", async () => {
    const of = facts(kit("@wren-placed overflow=hidden minW=0 nowrap count=1.5"));
    const calls = [["overflow", "hidden"], ["minW", 0], ["nowrap"], ["count", 1.5]];
    expect(of("Choice").placed).toEqual(calls);
    expect(of("Fancy").placed).toEqual(calls);
    expect(of("Crate").placed).toBeUndefined();
    // A subclass's own list replaces its ancestor's.
    const files = kit("@wren-placed overflow=hidden");
    files["sdk/kit/internal/widgets.ts"] = files["sdk/kit/internal/widgets.ts"].replace(
      "/** A fancy choice, with nothing of its own. */",
      "/**\n * A fancy choice.\n *\n * @wren-placed nowrap\n */",
    );
    expect(facts(files)("Fancy").placed).toEqual([["nowrap"]]);
    // Each call names a fluent method of the lineage.
    expect<unknown[]>(problems(kit("@wren-placed overflow=hidden glow"))).toEqual([
      expect.stringContaining("@wren-placed glow names no fluent method"),
    ]);
    expect<unknown[]>(
      readTags([{ name: "wren-placed", text: "a=b=c" }], "class", "x").errors,
    ).toEqual([expect.stringContaining("@wren-placed")]);
    // The toolkit's own: a Button, the check controls, a Text, the fields;
    // the Buttons and the Text under other names inherit theirs.
    const { DESIGNER_CONTROLS } = await import("../generated/designer/index.ts");
    const placed = (w: string) =>
      requireFixture(
        DESIGNER_CONTROLS.find((d) => d.widget === w),
        "gen.test.ts:1321: expected DESIGNER_CONTROLS.find((d) => d.widget === w)",
      ).placed;
    const button = [["minW", 0], ["minH", 0], ["overflow", "hidden"], ["nowrap"]];
    const text = [["overflow", "hidden"], ["preWrap"], ["lineHeight", 1.2]];
    expect(placed("Button")).toEqual(button);
    expect(placed("ColorPicker")).toEqual(button);
    expect(placed("StatusToggle")).toEqual(button);
    expect(placed("Checkbox")).toEqual([["overflow", "hidden"], ["nowrap"]]);
    expect(placed("Radio")).toEqual([["overflow", "hidden"], ["nowrap"]]);
    expect(placed("Text")).toEqual(text);
    expect(placed("EmptyState")).toEqual(text);
    expect(placed("Select")).toEqual([["minW", 0]]);
    expect(placed("Input")).toEqual([["minW", 0]]);
    expect(placed("TextArea")).toEqual([
      ["minH", 0],
      ["resizable", "none"],
    ]);
    expect(DESIGNER_CONTROLS.filter((d) => d.placed).length).toBe(10);
  });

  test("@wren-design-outline names the reader that says a control shows itself; a subclass inherits it", async () => {
    const of = facts(kit("@wren-design-outline isLit"));
    expect(of("Choice").designOutline).toBe("isLit");
    expect(of("Fancy").designOutline).toBe("isLit");
    expect(of("Crate").designOutline).toBeUndefined();
    expect<unknown[]>(problems(kit("@wren-design-outline lit"))).toEqual([
      expect.stringContaining("@wren-design-outline lit names no reader"),
    ]);
    const { DESIGNER_CONTROLS } = await import("../generated/designer/index.ts");
    expect(
      DESIGNER_CONTROLS.filter((d) => d.designOutline).map((d) => [d.widget, d.designOutline]),
    ).toEqual([
      ["Box", "isBordered"],
      ["Image", "getFile"],
    ]);
  });

  test("@wren-role container marks the one plain container; it is not inherited", async () => {
    const of = facts(kit("@wren-role container"));
    expect(of("Choice").role).toBe("container");
    // A subclass is not the container too.
    expect(of("Fancy").role).toBeUndefined();
    expect<unknown[]>(readTags([{ name: "wren-role", text: "box" }], "class", "x").errors).toEqual([
      expect.stringContaining('@wren-role takes "container"'),
    ]);
    // Exactly one control holds it, and it takes placed controls itself.
    const { DESIGNER_CONTROLS } = await import("../generated/designer/index.ts");
    expect(DESIGNER_CONTROLS.filter((d) => d.role).map((d) => [d.widget, d.role])).toEqual([
      ["Box", "container"],
    ]);
    expect(checkDesigners(DESIGNER_CONTROLS)).toEqual([]);
    const { order: _order, ...frame } = requireFixture(
      DESIGNER_CONTROLS.find((d) => d.widget === "Frame"),
      'gen.test.ts:1371: expected DESIGNER_CONTROLS.find((d) => d.widget === "Frame")',
    );
    const crate = { ...frame, widget: "Crate" };
    const none = DESIGNER_CONTROLS.map(({ role: _, ...d }) => d);
    expect<unknown[]>(checkDesigners(none)).toEqual([
      expect.stringContaining("@wren-role container"),
    ]);
    expect<unknown[]>(
      checkDesigners([...DESIGNER_CONTROLS, { ...crate, role: "container" }]),
    ).toEqual([expect.stringContaining("Box, Crate")]);
    const split = requireFixture(
      DESIGNER_CONTROLS.find((d) => d.widget === "SplitView"),
      'gen.test.ts:1378: expected DESIGNER_CONTROLS.find((d) => d.widget === "SplitView")',
    );
    expect<unknown[]>(checkDesigners([...none, { ...split, role: "container" }])).toEqual([
      expect.stringContaining("SplitView"),
    ]);
  });

  test("@wren-control order=<n> places a control in the Toolbox; it is not inherited, and two may not share one", async () => {
    const files = kit("");
    files["sdk/kit/internal/widgets.ts"] = files["sdk/kit/internal/widgets.ts"].replace(
      "One of a set of choices.\n *\n * @wren-control icon=square size=10x10",
      "One of a set of choices.\n *\n * @wren-control icon=square size=10x10 order=30",
    );
    const of = facts(files);
    expect(of("Choice").order).toBe(30);
    expect(of("Fancy").order).toBeUndefined();
    expect(of("Crate").order).toBeUndefined();
    const { DESIGNER_CONTROLS } = await import("../generated/designer/index.ts");
    const ordered = DESIGNER_CONTROLS.filter((d) => d.order !== undefined)
      .sort(
        (a, b) =>
          requireFixture(a.order, "gen.test.ts:1396: expected a.order") -
          requireFixture(b.order, "gen.test.ts:1396: expected b.order"),
      )
      .map((d) => d.widget);
    expect(ordered).toEqual([
      "Canvas",
      "Text",
      "Input",
      "TextArea",
      "Frame",
      "Button",
      "Checkbox",
      "Radio",
      "Select",
      "ListView",
      "Slider",
      "Image",
      "Progress",
      "FolderList",
      "FileList",
      "Shape",
      "Box",
    ]);
    const text = requireFixture(
      DESIGNER_CONTROLS.find((d) => d.widget === "Text"),
      'gen.test.ts:1417: expected DESIGNER_CONTROLS.find((d) => d.widget === "Text")',
    );
    expect<unknown[]>(
      checkDesigners([...DESIGNER_CONTROLS, { ...text, widget: "Caption" }]),
    ).toEqual([expect.stringContaining("order=20")]);
  });

  describe("@wren-paint-surface", () => {
    /** A fixture whose paint surfaces are named like none of the toolkit's:
     *  `Easel` (tagged with `easelTags`) and `Mural` (an Easel with nothing
     *  of its own) are painted by a program; `Splat` paints itself, through
     *  a private ancestor `Blot` (tagged with `blotTags`) that folds into it. */
    const easels = (easelTags: string, blotTags = "@wren-paint-surface") => ({
      "sdk/paint.ts": `/**
 * A fixture toolkit.
 *
 * @wren-service
 */
export { Widget, Brush, Easel, Mural, Splat, Splotch } from "./paint/internal/widgets.ts";
export type { EaselStroke, EaselTick } from "./paint/internal/widgets.ts";
`,
      "sdk/paint/internal/widgets.ts": `/** The root. */
export class Widget {
  protected constructor() {}
  /** Clips what overflows. */
  overflow(value: string): this {
    void value;
    return this;
  }
}
/** What draws. */
export class Brush {
  private constructor() {}
  /** Draws a dot. */
  dot(x: number, y: number): this {
    void x;
    void y;
    return this;
  }
}
/** The easel needs its picture. */
export interface EaselStroke {
  /** What draws it. */
  readonly brush: Brush;
  /** How wide it is. */
  readonly width: number;
}
/** A frame is starting. */
export interface EaselTick {
  /** Seconds since the last. */
  readonly elapsed: number;
  /** The clock. */
  readonly now: number;
}
/**
 * A surface a program paints.
 *
 * @wren-control icon=square size=10x10
 * ${easelTags}
 */
export class Easel extends Widget {
  /** Makes one. */
  constructor() {
    super();
  }
  /** The easel needs its picture. */
  onStroke(handler: (e: EaselStroke) => void): this {
    void handler;
    return this;
  }
  /** A frame is starting. */
  onTick(handler: (e: EaselTick) => void): this {
    void handler;
    return this;
  }
}
/** A mural, with nothing of its own. */
export class Mural extends Easel {
  /** Makes one. */
  constructor() {
    super();
  }
}
/**
 * A widget that paints itself.
 *
 * ${blotTags}
 */
export abstract class Blot extends Widget {
  protected constructor() {
    super();
  }
}
/**
 * A splat.
 *
 * @wren-control icon=square size=10x10
 */
export class Splat extends Blot {
  /** Makes one. */
  constructor() {
    super();
  }
}
/**
 * Another splat.
 *
 * @wren-control icon=square size=10x10
 */
export class Splotch extends Blot {
  /** Makes one. */
  constructor() {
    super();
  }
}
`,
    });
    const of = (files: Record<string, string>) => {
      const ir = readProgram(fixture(files), ["sdk/paint.ts"]);
      const classes = new Map(
        ir.modules.flatMap((m) => m.classes.map((c) => [c.name, c] as const)),
      );
      return (name: string) =>
        designerFacts(
          requireFixture(classes.get(name), "gen.test.ts:1538: expected classes.get(name)"),
          classes,
        ).paintSurface;
    };
    const factsOf = (files: Record<string, string>) => {
      const ir = readProgram(fixture(files), ["sdk/paint.ts"]);
      const classes = new Map(
        ir.modules.flatMap((m) => m.classes.map((c) => [c.name, c] as const)),
      );
      return (name: string) =>
        designerFacts(
          requireFixture(classes.get(name), "gen.test.ts:1545: expected classes.get(name)"),
          classes,
        );
    };

    test("names the event a program paints it in, the painter field and the frame event; a subclass inherits it", () => {
      const surface = of(easels("@wren-paint-surface event=Stroke painter=brush update=Tick"));
      expect(surface("Easel")).toEqual({ event: "Stroke", painter: "brush", update: "Tick" });
      expect(surface("Mural")).toEqual({ event: "Stroke", painter: "brush", update: "Tick" });
      // Bare on a private ancestor: the control paints itself.
      expect(surface("Splat")).toEqual({});
      // Without the declaration, nothing.
      const plain = of(easels("", ""));
      expect(plain("Easel")).toBeUndefined();
      expect(plain("Splat")).toBeUndefined();
    });

    test("a private ancestor folds every inherited designer fact into its subclasses, never an own-only one", () => {
      const of = factsOf(
        easels(
          "",
          "@wren-paint-surface\n * @wren-placed overflow=hidden\n * @wren-exclusive-group overflow\n * @wren-role container",
        ),
      );
      for (const name of ["Splat", "Splotch"]) {
        expect(of(name).paintSurface).toEqual({});
        expect(of(name).placed).toEqual([["overflow", "hidden"]]);
        expect(of(name).exclusiveGroup).toBe("overflow");
        // `@wren-role` is the class's own: it does not fold.
        expect(of(name).role).toBeUndefined();
      }
      // `@wren-control order=` on a private ancestor does not fold either.
      const ordered = easels("", "@wren-control icon=square size=10x10 order=7");
      expect(factsOf(ordered)("Splat").order).toBeUndefined();
      // A subclass's own declaration wins over the folded one.
      const own = easels("", "@wren-placed overflow=hidden");
      own["sdk/paint/internal/widgets.ts"] = own["sdk/paint/internal/widgets.ts"].replace(
        " * A splat.\n *\n * @wren-control icon=square size=10x10",
        " * A splat.\n *\n * @wren-control icon=square size=10x10\n * @wren-placed overflow=clip",
      );
      expect(factsOf(own)("Splat").placed).toEqual([["overflow", "clip"]]);
      expect(factsOf(own)("Splotch").placed).toEqual([["overflow", "hidden"]]);
    });

    test("a private ancestor's tag error is reported once, however many subclasses fold it", () => {
      const found = problems(easels("", "@wren-placed a=b=c"));
      expect<unknown[]>(found.filter((p) => p.includes("@wren-placed"))).toEqual([
        expect.stringContaining("Blot: @wren-placed"),
      ]);
    });

    test("an event, painter or frame event the class does not have is an error", () => {
      expect<unknown[]>(problems(easels("@wren-paint-surface event=Paint painter=brush"))).toEqual([
        expect.stringContaining("@wren-paint-surface event=Paint names no event"),
      ]);
      expect<unknown[]>(problems(easels("@wren-paint-surface event=Stroke painter=pen"))).toEqual([
        expect.stringContaining(
          "@wren-paint-surface painter=pen: EaselStroke has no field pen holding an object",
        ),
      ]);
      expect<unknown[]>(problems(easels("@wren-paint-surface event=Stroke painter=width"))).toEqual(
        [
          expect.stringContaining(
            "@wren-paint-surface painter=width: EaselStroke has no field width holding an object",
          ),
        ],
      );
      expect<unknown[]>(
        problems(easels("@wren-paint-surface event=Stroke painter=brush update=Stroke")),
      ).toEqual([expect.stringContaining("@wren-paint-surface update=Stroke")]);
      expect<unknown[]>(
        readTags([{ name: "wren-paint-surface", text: "painter=brush" }], "class", "x").errors,
      ).toEqual([expect.stringContaining("@wren-paint-surface")]);
      expect<unknown[]>(
        readTags([{ name: "wren-paint-surface", text: "event=Stroke" }], "class", "x").errors,
      ).toEqual([expect.stringContaining("@wren-paint-surface")]);
      expect<unknown[]>(
        readTags([{ name: "wren-paint-surface", text: "colour=red" }], "class", "x").errors,
      ).toEqual([expect.stringContaining("@wren-paint-surface")]);
    });

    test("the toolkit's: a Canvas is painted in Paint, a Shape paints itself", async () => {
      const { DESIGNER_CONTROLS } = await import("../generated/designer/index.ts");
      expect(
        DESIGNER_CONTROLS.filter((d) => d.paintSurface).map((d) => [d.widget, d.paintSurface]),
      ).toEqual([
        ["Canvas", { event: "Paint", painter: "painter", update: "Update" }],
        ["Shape", {}],
      ]);
    });
  });
});

describe("a union of handle classes", () => {
  test("each is told by its wrapper, a subclass before the class it extends", () => {
    const root = fixture({
      "sdk/shapes.ts": service(`/** What the thing is. */
export function describe(thing: Shape | Picture): string { return String(thing); }

/** Which shape it is. */
export function which(thing: Circle | Shape): string { return String(thing); }

/** A round shape.
 * @wren-handle
 */
export class Circle extends Shape {
  /** Makes a circle. */
  constructor() { super(); }
}

/** A shape.
 * @wren-handle
 */
export class Shape {
  /** Makes a shape. */
  constructor() {}
  /** Its name. */
  name(): string { return "shape"; }
}

/** A picture.
 * @wren-handle
 */
export class Picture {
  /** Makes a picture. */
  constructor() {}
  /** Its title. */
  title(): string { return "picture"; }
}

`),
    });
    const ir = readProgram(root, ["sdk/shapes.ts"]);
    const hostOf = (program: typeof ir) =>
      requireFixture(
        emitProgram(program).get("sdk/wren/generated/shapes/host.ts"),
        'gen.test.ts:819: expected emitProgram(program).get("sdk/wren/generated/shapes/host.ts")',
      ).replace(/\s+/g, " ");
    const flat = hostOf(ir);
    // Whatever order TypeScript lists the union in, the subclass is tested
    // first: the same adapter with the alternatives reversed.
    const reversed = {
      ...ir,
      modules: ir.modules.map((m) => ({
        ...m,
        service: m.service && {
          ...m.service,
          functions: m.service.functions.map((f) => ({
            ...f,
            params: f.params.map((p) =>
              p.type.k === "oneOf"
                ? { ...p, type: { ...p.type, of: [...p.type.of].reverse() } }
                : p,
            ),
          })),
        },
      })),
    };
    expect(hostOf(reversed)).toContain(
      "M.which((wrapCircle.is(a.thing) ? wrapCircle.unwrap(a.thing) : wrapShape.unwrap(a.thing)))",
    );
    expect(flat).toContain(
      "M.describe((wrapPicture.is(a.thing) ? wrapPicture.unwrap(a.thing) : wrapShape.unwrap(a.thing)))",
    );
    // A Circle is a Shape too: it is tested first.
    expect(flat).toContain(
      "M.which((wrapCircle.is(a.thing) ? wrapCircle.unwrap(a.thing) : wrapShape.unwrap(a.thing)))",
    );
  });
});

describe("subscript operators: @wren-operator []", () => {
  test("a TS method has a Wren operator name and keeps its TS call target", () => {
    const parsed = readTags(
      [{ name: "wren-operator", text: "[]" }],
      "member",
      "sdk/catalog.ts: Catalog.lookup",
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.tags.operator).toBe("[]");
    const root = fixture({ "sdk/catalog.ts": indexedSource });
    const ir = readProgram(root, ["sdk/catalog.ts"]);
    const cls = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Catalog"),
      'gen.test.ts:864: expected ir.modules[0].classes.find((c) => c.name === "Catalog")',
    );
    expect(cls.methods.map((m) => [m.name, m.tsName])).toEqual([
      ["[]", "lookup"],
      ["label", "label"],
    ]);
    const files = emitProgram(ir);
    expect(files.get("sdk/wren/generated/catalog/Catalog.ts")).toContain('"[]": method(');
    expect(files.get("sdk/wren/generated/catalog/host.ts")).toContain(
      '"[]": (a, _c) => o.lookup(a.name)',
    );
    expect(files.get("sdk/wren/generated/catalog/Catalog.ts")).not.toContain('"lookup":');
  });

  test("@wren-name may rename the index parameter; the host still gets its TS parameter", () => {
    const root = fixture({
      "sdk/catalog.ts": catalog(`  /** Reads the item named name.
   * @wren-operator []
   * @wren-name key name
   */
  lookup(key: string): string { return "item:" + key; }`),
    });
    const ir = readProgram(root, ["sdk/catalog.ts"]);
    const op = requireFixture(
      ir.modules[0].classes.find((c) => c.name === "Catalog"),
      'gen.test.ts:886: expected ir.modules[0].classes.find((c) => c.name === "Catalog")',
    ).methods[0];
    expect([op.name, op.tsName, op.params.map((p) => [p.name, p.tsName])]).toEqual([
      "[]",
      "lookup",
      [["name", "key"]],
    ]);
    const files = emitProgram(ir);
    expect(files.get("sdk/wren/generated/catalog/host.ts")).toContain(
      '"[]": (a, _c) => o.lookup(a.name)',
    );
  });

  // [what, the source, the declaration the diagnostic names, its reason]
  const tagged = (tags: string, decl: string) => `  /** Reads the item named name.
${tags
  .split("\n")
  .map((t) => `   * ${t}`)
  .join("\n")}
   */
  ${decl}`;
  const lookup = "lookup(name: string): string { return name; }";
  test.each([
    ["no operator", catalog(tagged("@wren-operator", lookup)), "Catalog.lookup", 'takes "[]"'],
    ["+", catalog(tagged("@wren-operator +", lookup)), "Catalog.lookup", 'got "+"'],
    ["[]=", catalog(tagged("@wren-operator []=", lookup)), "Catalog.lookup", 'got "[]="'],
    ["extra words", catalog(tagged("@wren-operator [] x", lookup)), "Catalog.lookup", 'got "[] x"'],
    [
      "a duplicate tag",
      catalog(tagged("@wren-operator []\n@wren-operator []", lookup)),
      "Catalog.lookup",
      "is given twice",
    ],
    [
      "a module",
      `/**
 * A fixture service.
 *
 * @wren-service
 * @wren-operator []
 */
/** Says hi. */
export function hi(): string { return "hi"; }
`,
      "sdk/catalog.ts",
      "does not apply to a module",
    ],
    [
      "a class",
      service(`/** A named catalogue.
 * @wren-handle
 * @wren-operator []
 */
export class Catalog {
  /** Makes a catalogue. */
  constructor() {}
  /** Reads one. */
  ${lookup}
}`),
      "Catalog",
      "does not apply to a class",
    ],
    ["a field", catalog(tagged("@wren-operator []", "count = 1;")), "Catalog.count", "not a field"],
    [
      "an accessor",
      catalog(tagged("@wren-operator []", 'get first(): string { return ""; }')),
      "Catalog.first",
      "not an accessor",
    ],
    [
      "a setter",
      catalog(`  /** The first. */
  get first(): string { return ""; }
${tagged("@wren-operator []", "set first(v: string) { void v; }")}`),
      "Catalog.first",
      "not an accessor",
    ],
    [
      "a constructor",
      service(`/** A named catalogue.
 * @wren-handle
 */
export class Catalog {
${tagged("@wren-operator []", "constructor() {}")}
  /** Reads one. */
  ${lookup}
}`),
      "Catalog constructor",
      "not a constructor",
    ],
    [
      "an interface method",
      service(`/** Something that reads. */
export interface Reader {
${tagged("@wren-operator []", "lookup(name: string): string;")}
}
/** Opens one. */
export function open(): Reader { return { lookup: (n) => n }; }`),
      "Reader.lookup",
      "not an interface's member",
    ],
    [
      "a module function",
      service(
        tagged(
          "@wren-operator []",
          `export function lookup(name: string): string { return name; }`,
        ),
      ),
      "sdk/catalog.ts: lookup",
      "not a module function",
    ],
    [
      "a static method",
      catalog(tagged("@wren-operator []", `static ${lookup}`)),
      "Catalog.lookup",
      "not a static method",
    ],
    [
      "no parameter",
      catalog(tagged("@wren-operator []", 'lookup(): string { return ""; }')),
      "Catalog.lookup",
      "exactly one index parameter, not 0",
    ],
    [
      "two parameters",
      catalog(
        tagged("@wren-operator []", "lookup(a: string, b: string): string { return a + b; }"),
      ),
      "Catalog.lookup",
      "exactly one index parameter, not 2",
    ],
    [
      "an optional parameter",
      catalog(tagged("@wren-operator []", 'lookup(name?: string): string { return name ?? ""; }')),
      "Catalog.lookup",
      "name is optional",
    ],
    [
      "a defaulted parameter",
      catalog(tagged("@wren-operator []", 'lookup(name = "x"): string { return name; }')),
      "Catalog.lookup",
      "name is optional (or has a default)",
    ],
    [
      "a rest parameter",
      catalog(
        tagged(
          "@wren-operator []",
          'lookup(...names: string[]): string { return names.join(""); }',
        ),
      ),
      "Catalog.lookup",
      "the rest parameter names",
    ],
    [
      "a hidden parameter",
      catalog(
        tagged(
          "@wren-operator []\n@wren-hidden name",
          'lookup(name?: string): string { return name ?? ""; }',
        ),
      ),
      "Catalog.lookup",
      "name is @wren-hidden",
    ],
    [
      "a context parameter",
      catalog(
        tagged(
          "@wren-operator []",
          "lookup(signal: AbortSignal): string { return String(signal); }",
        ),
      ),
      "Catalog.lookup",
      "supplied by the caller's context",
    ],
    [
      "a void result",
      catalog(tagged("@wren-operator []", "lookup(name: string): void { void name; }")),
      "Catalog.lookup",
      "needs a result",
    ],
    [
      "a fluent result",
      catalog(
        tagged("@wren-operator []", "lookup(name: string): this { void name; return this; }"),
      ),
      "Catalog.lookup",
      "a fluent method",
    ],
    [
      "a value class",
      service(`/** A pair.
 * @wren-value
 */
export class Pair {
  /** Makes one. */
  constructor(
    /** Its key. */
    readonly key: string,
  ) {}
${tagged("@wren-operator []", lookup)}
}`),
      "Pair.lookup",
      "not a value class's method",
    ],
    [
      "two subscripts",
      catalog(`${tagged("@wren-operator []", lookup)}
${tagged("@wren-operator []", "find(name: string): string { return name; }")}`),
      "Catalog.find",
      "already Catalog.lookup's",
    ],
    ...(
      [
        ["@wren-name read", "the operator is its Wren name"],
        ["@wren-static", "a subscript is an instance member"],
        ["@wren-instance", "it is already an instance method"],
        ["@wren-nowait", "a subscript answers a value"],
        ["@wren-local", "answered by the host"],
        ["@wren-hidden not for scripts", "a hidden member has no operator"],
        ["@wren-reads value", "not a reader"],
        ["@wren-event Read", "not an event"],
        ["@wren-design", "not a designer row"],
        ["@wren-default x", "not a designer row"],
        ["@wren-slot name a", "not a designer slot"],
        ["@wren-callback name once", "not a block"],
      ] as const
    ).map(
      ([tag, why]) =>
        [
          tag,
          // Both orders: the tag read after the operator, and before it.
          catalog(tagged(`${tag}\n@wren-operator []`, lookup)),
          "Catalog.lookup",
          why,
        ] as const,
    ),
  ])("refuses @wren-operator on %s", (_what, source, decl, why) => {
    const found = problems({ "sdk/catalog.ts": source });
    expect(
      found.some((p) => p.includes("sdk/catalog.ts") && p.includes(decl) && p.includes(why)),
    ).toBe(true);
  });

  test("a generated subscript compiles, dispatches and describes the same member", async () => {
    const root = fixture({ "sdk/catalog.ts": indexedSource });
    const files = emitProgram(readProgram(root, ["sdk/catalog.ts"]));
    for (const [path, text] of files) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    // Generated imports resolve to the real binding machinery, not a test wrapper.
    symlinkSync(join(REPO, "sdk/wren/bindings"), join(root, "sdk/wren/bindings"));
    const { Catalog } = (await import(
      pathToFileURL(join(root, "sdk/wren/generated/catalog/Catalog.ts")).href
    )) as { Catalog: ClassDesc };
    const { bindings } = (await import(
      pathToFileURL(join(root, "sdk/wren/generated/catalog/host.ts")).href
    )) as { bindings: ServiceBinding[] };
    expect(lintDescriptor(Catalog)).toEqual([]);
    expect(bindingSignatures(Catalog).find((s) => s.signature === "[_]")).toMatchObject({
      display: "[name]",
      kind: "operator",
      isStatic: false,
      wire: "catalog.Catalog.[]",
      typed: "[name as String] as String",
    });
    expect(signaturesMarkdown([Catalog])).toContain("`[_]`");
    expect(signaturesMarkdown([Catalog])).toContain("`[name as String] as String`");
    const declaration = classSource(bindingLangClass(Catalog, null)).lines.join("\n");
    expect(declaration).toContain("[name as String] as String");
    expect(declaration).not.toContain("lookup(");
    const source = emitWren([Catalog]);
    expect(source).toContain("[name] {");
    expect(source).not.toContain("[](name)");
    const host = bindHost(bindings);
    const vm = await createTestVM({ stdlib: true, library: source, methods: host.methods });
    try {
      expect(
        await vm.interpret(
          'var catalog = Catalog.new()\nSystem.print(catalog["milk"])\nSystem.print(catalog.label("milk"))',
        ),
      ).toBe(0);
      expect(vm.output()).toBe("item:milk\nlabel:milk\n");
      expect(await vm.interpret("catalog[42]")).toBe(2);
      expect(vm.errors().some((e) => e.message.includes("Expected 'String' argument"))).toBe(true);
    } finally {
      await vm.dispose();
      host.dispose();
    }

    // The editor reads the same generated descriptor.
    const library = await loadWrenLibrary((path) => Bun.file(join(REPO, path)).text(), {});
    const fixtureLibrary = {
      ...library,
      classes: new Map([...library.classes, ["Catalog", bindingLangClass(Catalog, null)]]),
    };
    const editorSource = 'var catalog = Catalog.new()\ncatalog["milk"].trim()\n';
    const editor = createWrenLanguageService({
      library: () => fixtureLibrary,
      provider: { units: () => [{ id: "main", source: editorSource }] },
    });
    expect(editor.hover("main", 'catalog["milk"]', { line: 2, col: 9 })?.text).toContain(
      "[name as String] as String",
    );
    expect(
      completionMembersAt(editor.completionScope("main"), ["catalog", "[]"], 2)?.map((m) => m.name),
    ).toContain("trim");
    const indexedHelp = editor.signatureHelp("main", { line: 2, col: 9 });
    expect(indexedHelp).not.toBeNull();
    expect(
      requireFixture(indexedHelp, "gen.test.ts:1194: expected indexedHelp").activeParameter,
    ).toBe(0);
    const signature = requireFixture(indexedHelp, "gen.test.ts:1195: expected indexedHelp")
      .signatures[requireFixture(indexedHelp, "gen.test.ts:1195: expected indexedHelp").active];
    expect(signature.label).toBe("Catalog.[name as String] as String");
    expect(signature.parameters.map((p) => signature.label.slice(p.start, p.end))).toEqual([
      "name as String",
    ]);
  }, 60_000);

  test("a conflict is found whatever the tags' order", () => {
    for (const order of [
      ["wren-static", "wren-operator"],
      ["wren-operator", "wren-static"],
    ]) {
      const { errors } = readTags(
        order.map((name) => ({ name, text: name === "wren-operator" ? "[]" : "" })),
        "member",
        "sdk/catalog.ts: Catalog.lookup",
      );
      expect(errors).toEqual([
        "sdk/catalog.ts: Catalog.lookup: @wren-operator [] cannot be combined with @wren-static: a subscript is an instance member.",
      ]);
    }
  });
});

describe("generated class names are global", () => {
  test("two modules may not generate classes with one name", () => {
    const handle = (doc: string) =>
      service(`/** ${doc}
 * @wren-handle
 */
export class Run {
  /** Makes one. */
  constructor() {}
  /** Its text. */
  text(): string { return ""; }
}`);
    expect<unknown[]>(
      problems({ "sdk/a.ts": handle("A run."), "sdk/b.ts": handle("Another run.") }),
    ).toEqual([expect.stringContaining("Run")]);
    expect(
      problems({ "sdk/a.ts": handle("A run."), "sdk/b.ts": handle("Another run.") })[0],
    ).toMatch(/sdk\/b\.ts.*Run.*already.*sdk\/a\.ts|sdk\/a\.ts.*Run.*already.*sdk\/b\.ts/);
  });
});

describe("--check", () => {
  /** A fixture tree the real script can run in: its formatter config and
   *  binaries, and a SIGNATURES stand-in (that document has its own gate). */
  function scriptRoot(): string {
    const root = fixture({
      "sdk/greeter.ts": service(`/** Says hello to name. */
export function hello(name: string): string {
  return "hi " + name;
}`),
      "sdk/wren/signatures-document.ts": `export async function signaturesDocument(): Promise<string> {
  return "signatures\\n";
}
`,
    });
    cpSync(join(REPO, ".oxfmtrc.json"), join(root, ".oxfmtrc.json"));
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
    return root;
  }
  // Each run is a subprocess that type-checks and formats: seconds, more on
  // a loaded runner, hence the explicit test timeouts below.
  const run = (root: string, ...args: string[]) =>
    spawnSync("bun", [join(REPO, "scripts/build-wren-bindings.mjs"), "--root", root, ...args], {
      encoding: "utf8",
    });

  test("passes on a fresh tree and fails once it goes stale or grows a stray file", () => {
    const root = scriptRoot();
    const generated = run(root);
    expect(generated.stderr).toBe("");
    expect(generated.status).toBe(0);
    const service = join(root, "sdk", "wren", "generated", "greeter", "Greeter.ts");
    expect(readFileSync(service, "utf8")).toContain('defineService("Greeter"');

    expect(run(root, "--check").status).toBe(0);

    writeFileSync(service, readFileSync(service, "utf8").replace("Says hello", "Says goodbye"));
    const stale = run(root, "--check");
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain("stale sdk/wren/generated/greeter/Greeter.ts");

    run(root);
    writeFileSync(join(root, "sdk", "wren", "generated", "greeter", "Old.ts"), "// gone\n");
    const stray = run(root, "--check");
    expect(stray.status).toBe(1);
    expect(stray.stderr).toContain("left over sdk/wren/generated/greeter/Old.ts");
  }, 60_000);

  test("fails when generation errors", () => {
    const root = scriptRoot();
    writeFileSync(
      join(root, "sdk/greeter.ts"),
      service(`/** Keeps anything. */
export function keep(value: unknown): void {
  void value;
}`),
    );
    const result = run(root, "--check");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Wren binding generation failed");
  }, 60_000);
});

describe("handle classes that name each other", () => {
  const shelfSource = service(`/** A shelf of books.
 * @wren-handle
 */
export class Shelf {
  /** The shelf's name. */
  readonly name: string;
  /** Makes a shelf. */
  constructor(name: string) { this.name = name; }
  /** A book on this shelf. */
  book(title: string): Book { return new Book(this, title); }
}

/** A book on a shelf.
 * @wren-handle
 */
export class Book {
  /** The book's title. */
  readonly title: string;
  /** The shelf it is on. */
  readonly shelf: Shelf;
  /** Puts a book on a shelf. */
  constructor(shelf: Shelf, title: string) { this.shelf = shelf; this.title = title; }
}`);

  /** The generated tree in a fresh fixture, its real binding machinery linked in. */
  function generated() {
    const root = fixture({ "sdk/shelf.ts": shelfSource });
    const files = emitProgram(readProgram(root, ["sdk/shelf.ts"]));
    for (const [path, text] of files) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    symlinkSync(join(REPO, "sdk/wren/bindings"), join(root, "sdk/wren/bindings"));
    return { root, files };
  }
  const url = (root: string, name: string) =>
    pathToFileURL(join(root, `sdk/wren/generated/shelf/${name}.ts`)).href;

  test("one edge of the cycle is named, not imported", () => {
    const { files } = generated();
    // Book sorts first: Shelf names it by classRef, Book imports Shelf.
    const shelf = requireFixture(
      files.get("sdk/wren/generated/shelf/Shelf.ts"),
      'gen.test.ts:1344: expected files.get("sdk/wren/generated/shelf/Shelf.ts")',
    );
    const book = requireFixture(
      files.get("sdk/wren/generated/shelf/Book.ts"),
      'gen.test.ts:1345: expected files.get("sdk/wren/generated/shelf/Book.ts")',
    );
    expect(shelf).toContain('t.handle(classRef("Book"))');
    expect(shelf).not.toContain('from "./Book.ts"');
    expect(book).toContain('from "./Shelf.ts"');
  });

  test.each([
    ["Book", "Shelf"],
    ["Shelf", "Book"],
  ])(
    "the descriptors load importing %s first, and a VM calls through each",
    async (first) => {
      const { root } = generated();
      const loaded = (await import(url(root, first))) as Record<string, ClassDesc>;
      expect(loaded[first].name).toBe(first);
      const { Shelf } = (await import(url(root, "Shelf"))) as { Shelf: ClassDesc };
      const { Book } = (await import(url(root, "Book"))) as { Book: ClassDesc };
      const { bindings } = (await import(
        pathToFileURL(join(root, "sdk/wren/generated/shelf/host.ts")).href
      )) as { bindings: ServiceBinding[] };
      expect(lintDescriptor(Shelf)).toEqual([]);
      expect(lintDescriptor(Book)).toEqual([]);
      const host = bindHost(bindings);
      const vm = await createTestVM({
        stdlib: true,
        library: emitWren([Shelf, Book]),
        methods: host.methods,
      });
      try {
        const rc = await vm.interpret(`var shelf = Shelf.new("Home")
var book = shelf.book("Dune")
System.print(book.title)
System.print(book.shelf.name)
System.print(book.shelf is Shelf)
System.print(shelf.book("Emma") is Book)`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("Dune\nHome\ntrue\ntrue\n");
      } finally {
        await vm.dispose();
        host.dispose();
      }
    },
    60_000,
  );
});

describe("value rows and structured design properties are declarations, not names", () => {
  /** A fixture table named like none of the toolkit's: `Ledger` takes its
   *  rows as values (`@wren-rows` on `entries`) and its layout as a spec
   *  (`@wren-spec` on `layout`); `Journal` is a Ledger with nothing of its
   *  own. `rowsTag`, `specTags` and `formulaTag` vary per test. */
  const ledger = (
    rowsTag = "@wren-rows",
    specTags = '@wren-spec layout\n   * @wren-editor ledger-layout\n   * @wren-default {"lines": []}',
    formulaTag = "@wren-formula values",
    fromTag = "@wren-rows-from fed",
  ) => ({
    "sdk/ledger.ts": `/**
 * A fixture toolkit.
 *
 * @wren-service
 */
export { Ledger, Journal } from "./ledger/internal/ledger.ts";
export type { LedgerEntry, LedgerLine, LedgerLayout } from "./ledger/internal/ledger.ts";
`,
    "sdk/ledger/internal/ledger.ts": `/** One row. */
export interface LedgerEntry {
  /** Its id. */
  readonly id: string;
  /** Its values. */
  readonly values: readonly (string | number)[];
}
/** One line of a layout. */
export interface LedgerLine {
  /** Its id. */
  readonly id: string;
  /**
   * What it shows for an item.
   *
   * ${formulaTag}
   */
  readonly show: string;
  /** How wide it is. */
  readonly width: number;
}
/** A layout. */
export interface LedgerLayout {
  /**
   * Where its rows come from.
   *
   * ${fromTag}
   */
  readonly mode?: "own" | "fed";
  /** Its lines. */
  readonly lines: readonly LedgerLine[];
}
/** A fixture table. */
export class Ledger {
  /** Makes one. */
  constructor() {}
  /**
   * Sets the rows.
   *
   * ${rowsTag}
   */
  entries(rows: readonly LedgerEntry[]): this {
    void rows;
    return this;
  }
  /**
   * Lays it out.
   *
   * ${specTags}
   */
  layout(spec: LedgerLayout): this {
    void spec;
    return this;
  }
  /** Picks a row. */
  selectedKey(key: string | null): this {
    void key;
    return this;
  }
  /** The picked row. */
  getSelectedKey(): string | null {
    return null;
  }
  /** The pick changed. */
  onSelectionChange(handler: (key: string | null) => void): this {
    void handler;
    return this;
  }
}
/** A journal, with nothing of its own. */
export class Journal extends Ledger {}
`,
  });
  const read = (files: Record<string, string>) => {
    const ir = readProgram(fixture(files), ["sdk/ledger.ts"]);
    const classes = new Map(ir.modules.flatMap((m) => m.classes.map((c) => [c.name, c] as const)));
    return {
      classes,
      facts: (name: string) =>
        designerFacts(
          requireFixture(classes.get(name), "gen.test.ts:2363: expected classes.get(name)"),
          classes,
        ),
    };
  };

  test("@wren-rows gives items (rows handed to the setter) and selectedItem; a subclass inherits them", () => {
    const { classes, facts } = read(ledger());
    const cls = requireFixture(
      classes.get("Ledger"),
      'gen.test.ts:2368: expected classes.get("Ledger")',
    );
    expect(cls.methods.find((m) => m.name === "items")?.vm).toEqual({
      kind: "items",
      values: "entries",
    });
    expect(cls.props.find((p) => p.name === "selectedItem")?.vm).toEqual({ kind: "selectedItem" });
    expect(cls.methods.find((m) => m.name === "selectedKey")?.after).toBe(
      "Signal.codePick_(this, key)",
    );
    // Its link's words name only the code picks it has.
    const link = requireFixture(
      cls.methods.find((m) => m.name === "linkSelectedItem"),
      'gen.test.ts:2378: expected cls.methods.find((m) => m.name === "linkSelectedItem")',
    ).description;
    expect(link).toContain("made in code with selectedKey)");
    expect(link).not.toContain("selectedIndex");
    expect(facts("Ledger").rowValues).toEqual({
      items: "items",
      selected: "selectedItem",
      setter: "entries",
    });
    expect(facts("Journal").rowValues).toEqual(facts("Ledger").rowValues);
    // The toolkit's DataTable declares it, and its items hands rows to data.
    const generated = readFileSync(join(REPO, "sdk/wren/generated/gui/lists/DataTable.ts"), "utf8");
    expect(generated).toContain(
      "return Signal.valueRows_(this, source, render) {|rows| this.data(rows) }",
    );
    // Without the declaration, nothing.
    expect(read(ledger("")).facts("Ledger").rowValues).toBeUndefined();
  });

  test("@wren-spec, @wren-editor and @wren-formula record the spec's schema, default, editor and formulas", () => {
    const { facts } = read(ledger());
    const [spec] = requireFixture(
      facts("Ledger").specs,
      'gen.test.ts:2398: expected facts("Ledger").specs',
    );
    expect(spec).toMatchObject({
      key: "layout",
      label: "Layout",
      member: "layout",
      editor: "ledger-layout",
      default: { lines: [] },
      formulas: [{ path: ["lines"], field: "show", target: "values" }],
      rowsFrom: { field: "mode", value: "fed" },
    });
    expect(requireFixture(spec, "gen.test.ts:2408: expected spec").schema).toEqual({
      k: "record",
      fields: [
        { name: "mode", schema: { k: "enum", options: ["own", "fed"] }, optional: true },
        {
          name: "lines",
          schema: {
            k: "list",
            of: {
              k: "record",
              fields: [
                { name: "id", schema: { k: "string" } },
                { name: "show", schema: { k: "string" } },
                { name: "width", schema: { k: "number" } },
              ],
            },
          },
        },
      ],
    });
    expect(facts("Journal").specs).toEqual(facts("Ledger").specs);
  });

  /** What generation and the Ledger's designer metadata report wrong. */
  const wrong = (files: Record<string, string>): string[] => {
    const found = problems(files);
    if (found.length) return found;
    const { classes } = read(files);
    const out: string[] = [];
    designerFacts(
      requireFixture(classes.get("Ledger"), 'gen.test.ts:2437: expected classes.get("Ledger")'),
      classes,
      out,
    );
    return out;
  };

  test("each declaration's shape is checked", () => {
    // A default that does not fit the schema.
    expect<unknown[]>(
      wrong(ledger("@wren-rows", '@wren-spec layout\n   * @wren-default {"lines": 3}')),
    ).toEqual([expect.stringContaining("its @wren-default.lines must be a list.")]);
    // A formula target that is no list field of the row.
    expect<unknown[]>(wrong(ledger("@wren-rows", undefined, "@wren-formula id"))).toEqual([
      expect.stringContaining("id is no list field of the row entries takes"),
    ]);
    // A formula target with no rows to fill.
    expect<unknown[]>(wrong(ledger(""))).toEqual([
      expect.stringContaining("a target needs @wren-rows on the class"),
      expect.stringContaining("@wren-rows-from on mode needs @wren-rows on the class"),
    ]);
    // A @wren-rows-from value the field never holds.
    expect<unknown[]>(
      wrong(ledger("@wren-rows", undefined, undefined, "@wren-rows-from other")),
    ).toEqual([
      expect.stringContaining("@wren-rows-from other on mode: the field never holds that value"),
    ]);
    // A dim= that is no boolean field of the row.
    expect<unknown[]>(wrong(ledger("@wren-rows dim=values"))).toEqual([
      expect.stringContaining("dim=values is no boolean field of the row"),
    ]);
    // An editor with no spec; an editor id that is not one.
    expect<unknown[]>(wrong(ledger("@wren-rows", "@wren-editor ledger-layout"))).toEqual([
      expect.stringContaining("@wren-editor names the editor of a @wren-spec"),
    ]);
    expect<unknown[]>(
      wrong(ledger("@wren-rows", "@wren-spec layout\n   * @wren-editor Ledger_Layout")),
    ).toEqual([expect.stringContaining("takes an editor id")]);
  });
});

describe("app services (apps/<id>/wren.ts)", () => {
  /** The committed fixture app, as `apps/demo/` of a fixture tree. */
  const demoApp = (): Record<string, string> => {
    const dir = join(import.meta.dir, "fixtures/apps/demo");
    return {
      "apps/demo/wren.ts": readFileSync(join(dir, "wren.ts"), "utf8"),
      "apps/demo/index.ts": readFileSync(join(dir, "index.ts"), "utf8"),
    };
  };

  test("an app service's module is its app id", () => {
    expect(wrenModulePath("apps/atlas/wren.ts")).toBe("atlas");
    expect(wrenServiceName("apps/atlas/wren.ts")).toBe("Atlas");
    expect(wrenModulePath("apps/settings-packages/wren.ts")).toBe("settings-packages");
    expect(appOfServiceFile("apps/atlas/wren.ts")).toBe("atlas");
    expect(appOfServiceFile("sdk/system/files.ts")).toBeNull();
    // No other file under apps/ names a module.
    expect(() => wrenModulePath("apps/atlas/view.ts")).toThrow("apps/<id>/wren.ts");
  });

  test("generation of a fixture app service", () => {
    const root = fixture(demoApp());
    expect(findTaggedModules(root)).toEqual(["apps/demo/wren.ts"]);
    const ir = readProgram(root, findTaggedModules(root));
    const m = requiredFixtureValue(
      ir.modules.find((x) => x.file === "apps/demo/wren.ts"),
      'ir.modules.find((x) => x.file === "apps/demo/wren.ts")',
    );
    expect(m.module).toBe("demo");
    expect(m.app).toBe("demo");
    expect(requiredFixtureValue(m.service, "m.service").name).toBe("Demo");
    expect(requiredFixtureValue(m.service, "m.service").functions.map((f) => f.name)).toEqual([
      "echo",
      "place",
    ]);
    expect(m.classes.map((c) => [c.name, c.kind])).toEqual([["DemoPlace", "value"]]);

    const files = emitProgram(ir);
    const dir = "sdk/wren/generated/apps/demo";
    expect([...files.keys()].filter((f) => f.startsWith(dir)).sort()).toEqual([
      `${dir}/Demo.ts`,
      `${dir}/DemoPlace.ts`,
      `${dir}/host.ts`,
      `${dir}/index.ts`,
    ]);
    expect(files.get(`${dir}/index.ts`)).toContain('path: "demo"');
    const host = requiredFixtureValue(files.get(`${dir}/host.ts`), "files.get(`${dir}/host.ts`)");
    // Reached at run time through the app, on the caller's behalf; the app
    // itself is never imported.
    expect(host).not.toMatch(/from "[^"]*apps\/demo\//);
    expect(host).toContain('appWrenService<Service>("demo", "echo", c.signal)');
    expect(host).toContain("readonly echo:");
    expect(files.get("sdk/wren/generated/index.ts")).toContain('from "./apps/demo/index.ts"');
    expect(files.get("sdk/wren/generated/host.ts")).toContain('from "./apps/demo/host.ts"');
  });

  test("the app's create() must publish a matching wrenService", () => {
    const { "apps/demo/wren.ts": wren } = demoApp();
    const missing = problems({
      "apps/demo/wren.ts": requiredFixtureValue(wren, "wren"),
      "apps/demo/index.ts": "export function create() { return {}; }\n",
    });
    expect(missing.join("\n")).toContain("create()'s instance has no wrenService");
    const partial = problems({
      "apps/demo/wren.ts": requiredFixtureValue(wren, "wren"),
      "apps/demo/index.ts": `export function create() {
  return { wrenService: { echo: (n: number) => String(n) } };
}
`,
    });
    expect(partial.join("\n")).toContain("wrenService has no place");
    expect(partial.join("\n")).toContain("wrenService.echo is");
    expect(
      problems({ "apps/demo/wren.ts": requiredFixtureValue(wren, "wren") }).join("\n"),
    ).toContain("apps/demo/index.ts must export create()");
  });

  test("an app service crosses data only, under a free name, beside no hand-written module", () => {
    const { "apps/demo/index.ts": index } = demoApp();
    const classy = problems({
      "apps/demo/wren.ts": service(`/** A thing. */
export class Thing {
  /** Makes one. */
  constructor() {}
  /** Its name. */
  name(): string { return ""; }
}
/** Makes a thing. */
export function make(): Thing { return new Thing(); }`),
      "apps/demo/index.ts": `export function create() {
  return { wrenService: { make: () => ({}) as never } };
}
`,
    });
    expect(classy.join("\n")).toContain("an app's Wren service crosses data only");
    const reserved = problems({
      "apps/random/wren.ts": requiredFixtureValue(
        demoApp()["apps/demo/wren.ts"],
        'demoApp()["apps/demo/wren.ts"]',
      ),
      "apps/random/index.ts": requiredFixtureValue(index, "index"),
    });
    expect(reserved.join("\n")).toContain('the Wren module "random" is reserved');
    const taken = problems({
      ...demoApp(),
      "sdk/demo.ts": service(`/** Says hi. */
export function hi(): string { return "hi"; }`),
    });
    expect(taken.join("\n")).toContain(`the Wren module "demo" is sdk/demo.ts's`);
    const handWritten = problems({
      ...demoApp(),
      "apps/demo/manifest.ts": "export default { wrenModule: async () => '' };\n",
    });
    expect(handWritten.join("\n")).toContain("hand-written wrenModule");
  });

  const fakeBus = {
    "sdk/system/bus.ts": `export interface BusProperty<T> {
  get(): T;
  set(next: T): void;
  on(fn: (next: T, prev: T) => void): () => boolean;
}
export function property<T>(topic: string, initial: T): BusProperty<T> {
  let v = initial;
  void topic;
  return { get: () => v, set: (n) => void (v = n), on: () => () => true };
}`,
  };

  test("an app service's bus property is its topic's cell, read for the reader", () => {
    const root = fixture({
      "sdk/system/bus.ts": `export interface BusProperty<T> {
  get(): T;
  set(next: T): void;
  on(fn: (next: T, prev: T) => void): () => boolean;
}
export function property<T>(topic: string, initial: T): BusProperty<T> {
  let v = initial;
  void topic;
  return { get: () => v, set: (n) => void (v = n), on: () => () => true };
}`,
      "apps/demo/wren.ts": service(`import { property } from "../../sdk/system/bus.ts";
/** The demo's mood. */
export const mood = property<string>("t.mood", "calm");`),
      "apps/demo/index.ts": `import { mood } from "./wren.ts";
export function create() {
  return { wrenService: { mood } };
}
`,
    });
    const ir = readProgram(root, findTaggedModules(root));
    expect(
      requiredFixtureValue(
        requiredFixtureValue(
          requiredFixtureValue(
            ir.modules.find((m) => m.app),
            "ir.modules.find((m) => m.app)",
          ).service,
          'requiredFixtureValue(ir.modules.find((m) => m.app), "ir.modules.find((m) => m.app)").service',
        ).props[0],
        'requiredFixtureValue(requiredFixtureValue(ir.modules.find((m) => m.app), "ir.modules.find((m) => m.app)").service, "requiredFixtureValue(ir.modules.find((m) => m.app), \\"ir.modules.find((m) => m.app)\\").service").props[0]',
      ).bus,
    ).toEqual({
      topic: "t.mood",
      initial: '"calm"',
    });
    const files = emitProgram(ir);
    const host = requiredFixtureValue(
      files.get("sdk/wren/generated/apps/demo/host.ts"),
      'files.get("sdk/wren/generated/apps/demo/host.ts")',
    );
    // Never through the app (its instance would be created): the topic's
    // own cell, after the reader's permission.
    expect(host).not.toContain("appWrenService");
    expect(host).toContain("property<");
    expect(host).toContain('("t.mood", "calm")');
    expect(host).toContain(
      'await appAccess("demo", "mood", c.signal); const r = cell_mood().get()',
    );
    expect(host).toContain("cell_mood().on(");
    // A caller that ended while it was asked subscribes nothing; each change
    // is delivered only while the caller is still allowed.
    expect(host.indexOf("if (c.signal.aborted)")).toBeLessThan(host.indexOf("cell_mood().on("));
    expect(host).toContain('appStillAllowed("demo", c.signal)');
  });

  test("an app service's bus property names its topic and initial value literally", () => {
    const found = problems({
      ...fakeBus,
      "apps/demo/wren.ts": service(`import { property } from "../../sdk/system/bus.ts";
const TOPIC = "t." + "mood";
/** The demo's mood. */
export const mood = property<string>(TOPIC, "calm");`),
      "apps/demo/index.ts": "export function create() { return { wrenService: {} }; }\n",
    });
    expect(found.join("\n")).toContain('is `property("<topic>", <literal>)`');
  });

  test("an app service's bus property is sdk/system/bus.ts's property, however it is imported", () => {
    // Renamed on import: still the bus's property, so it is accepted.
    const renamed = problems({
      ...fakeBus,
      "apps/demo/wren.ts": service(`import { property as cell } from "../../sdk/system/bus.ts";
/** The demo's mood. */
export const mood = cell<string>("t.mood", "calm");`),
      "apps/demo/index.ts": "export function create() { return { wrenService: {} }; }\n",
    });
    expect(renamed).toEqual([]);
    // A function of the same name from anywhere else is refused: the
    // adapter would open a bus cell the app never writes.
    const lookalike = problems({
      ...fakeBus,
      "apps/demo/cells.ts": `import type { BusProperty } from "../../sdk/system/bus.ts";
export function property<T>(topic: string, initial: T): BusProperty<T> {
  void topic;
  let v = initial;
  return { get: () => v, set: (n) => void (v = n), on: () => () => true };
}`,
      "apps/demo/wren.ts": service(`import { property } from "./cells.ts";
/** The demo's mood. */
export const mood = property<string>("t.mood", "calm");`),
      "apps/demo/index.ts": "export function create() { return { wrenService: {} }; }\n",
    });
    expect(lookalike.join("\n")).toContain("from sdk/system/bus.ts");
  });

  test("an app service never hands a script a handle", () => {
    const found = problems({
      "sdk/rooms.ts": service(`/** A room.
 * @wren-handle
 */
export class Room {
  /** Makes one. */
  constructor() {}
  /** Leaves. */
  leave(): void {}
}
/** Joins one. */
export function join(): Room { return new Room(); }`),
      "apps/demo/wren.ts": service(`import { Room } from "../../sdk/rooms.ts";
/** The app's room. */
export function room(): Room { return new Room(); }`),
      "apps/demo/index.ts": `import { room } from "./wren.ts";
export function create() { return { wrenService: { room } }; }
`,
    });
    expect(found.join("\n")).toContain("room passes Room; an app's service crosses data only");
  });

  test("a worker app cannot publish a Wren service", () => {
    const found = problems({
      ...demoApp(),
      "apps/demo/manifest.ts": 'export default { worker: "./worker.ts" };\n',
    });
    expect(found.join("\n")).toContain("runs the app in a worker");
  });

  test("an app service whose adapter would import the app fails", () => {
    const root = fixture({
      "apps/demo/wren.ts": service(`/** A length: pixels or automatic. */
export type Size = { readonly unit: "px"; readonly value: number } | { readonly unit: "auto" };
/** Sizes something. */
export function size(s: Size): string { return s.unit; }`),
      "apps/demo/index.ts": `import { size } from "./wren.ts";
export function create() {
  return { wrenService: { size } };
}
`,
    });
    const ir = readProgram(root, findTaggedModules(root));
    expect(() => emitProgram(ir)).toThrow("would import the app for Size");
  });

  test("reading an app service leaves an SDK enum's order alone", () => {
    const sdk = {
      "sdk/greeter.ts": service(`/** Picks a side. */
export function pick(side: "left" | "right"): string { return side; }`),
    };
    const alone = readProgram(fixture(sdk), ["sdk/greeter.ts"]);
    const files = {
      ...sdk,
      "apps/demo/wren.ts": service(`/** Picks a side. */
export function side(s: "right" | "left"): string { return s; }`),
      "apps/demo/index.ts": `export function create() {
  return { wrenService: { side: (s: "right" | "left") => s } };
}
`,
    };
    const root = fixture(files);
    const both = readProgram(root, findTaggedModules(root));
    const params = (ir: typeof alone) =>
      requiredFixtureValue(
        requiredFixtureValue(
          requiredFixtureValue(
            requiredFixtureValue(
              ir.modules.find((m) => m.file === "sdk/greeter.ts"),
              'ir.modules.find((m) => m.file === "sdk/greeter.ts")',
            ).service,
            'requiredFixtureValue(ir.modules.find((m) => m.file === "sdk/greeter.ts"), "ir.modules.find((m) => m.file === \\"sdk/greeter.ts\\")").service',
          ).functions[0],
          'requiredFixtureValue(requiredFixtureValue(ir.modules.find((m) => m.file === "sdk/greeter.ts"), "ir.modules.find((m) => m.file === \\"sdk/greeter.ts\\")").service, "requiredFixtureValue(ir.modules.find((m) => m.file === \\"sdk/greeter.ts\\"), \\"ir.modules.find((m) => m.file === \\\\\\"sdk/greeter.ts\\\\\\")\\").service").functions[0]',
        ).params[0],
        'requiredFixtureValue(requiredFixtureValue(requiredFixtureValue(ir.modules.find((m) => m.file === "sdk/greeter.ts"), "ir.modules.find((m) => m.file === \\"sdk/greeter.ts\\")").service, "requiredFixtureValue(ir.modules.find((m) => m.file === \\"sdk/greeter.ts\\"), \\"ir.modules.find((m) => m.file === \\\\\\"sdk/greeter.ts\\\\\\")\\").service").functions[0], "requiredFixtureValue(requiredFixtureValue(ir.modules.find((m) => m.file === \\"sdk/greeter.ts\\"), \\"ir.modules.find((m) => m.file === \\\\\\"sdk/greeter.ts\\\\\\")\\").service, \\"requiredFixtureValue(ir.modules.find((m) => m.file === \\\\\\"sdk/greeter.ts\\\\\\"), \\\\\\"ir.modules.find((m) => m.file === \\\\\\\\\\\\\\"sdk/greeter.ts\\\\\\\\\\\\\\")\\\\\\").service\\").functions[0]").params[0]',
      ).type;
    expect(params(both)).toEqual(params(alone));
    expect(params(both)).toEqual({ k: "enum", options: ["left", "right"] });
  });
});
