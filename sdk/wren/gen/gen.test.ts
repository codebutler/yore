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
import { wrenModulePath, wrenServiceName } from "./module-path.ts";
import { emitProgram } from "./emit-ts.ts";
import { GenerationError, findTaggedModules, readProgram } from "./program.ts";
import { readTags } from "./tags.ts";

const REPO = join(import.meta.dir, "../../..");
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
    const [read, current] = ir.modules[0]!.service!.functions;
    // Taken: a Map literal of the variants' fields, each optional unless
    // every variant has it; the variants' literals merge into an enum.
    expect(read!.params.map((p) => p.type)).toEqual([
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
    expect(current!.returns).toEqual({ k: "value", cls: "Size" });
    const size = ir.modules[0]!.classes.find((c) => c.name === "Size")!;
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
    const fn = readProgram(root, findTaggedModules(root)).modules[0]!.service!.functions[0]!;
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
    const fn = ir.modules.find((m) => m.module === "greeter")!.service!.functions[0]!;
    expect(fn.params[0]!.type).toMatchObject({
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
    const fn = readProgram(root, findTaggedModules(root)).modules[0]!.service!.functions[0]!;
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
    const fn = ir.modules[0]!.service!.functions[0]!;
    expect(fn.returns).toEqual({ k: "map", of: { k: "value", cls: "Place" } });
    const emitted = [...emitProgram(ir).values()].join("\n");
    expect(emitted).toContain("t.map(t.value(Place))");
  });

  test("a bus property is a read-only static property with an on<Name>Change function", () => {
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
      "sdk/greeter.ts": service(`import { property } from "./system/bus.ts";
/** The greeter's mood. */
export const mood = property<"calm" | "busy">("t.mood", "calm");`),
    });
    const m = readProgram(root, findTaggedModules(root)).modules.find(
      (x) => x.file === "sdk/greeter.ts",
    )!;
    expect(m.service!.props.map((p) => [p.name, p.type])).toEqual([
      ["mood", { k: "enum", options: ["calm", "busy"] }],
    ]);
    const change = m.service!.functions.find((f) => f.name === "onMoodChange")!;
    expect(change.busChange).toBe("mood");
    expect(change.params.map((p) => p.context ?? p.type.k)).toEqual(["fn", "signal"]);
    const sample = m.classes.find((c) => c.name === "MoodChangeEvent")!;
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
    const files = ir.modules.find((m) => m.module === "files")!;
    expect(files.service?.functions.map((f) => f.name)).toEqual(["open"]);
    expect(files.classes.map((c) => [c.name, c.module, c.file])).toEqual([
      ["Entry", "files", "sdk/files/internal/entry.ts"],
    ]);
    // A re-export of another PUBLIC module stays that module's.
    expect(
      ir.modules.find((m) => m.module === "other")!.service?.functions.map((f) => f.name),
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
    const ui = ir.modules.find((m) => m.module === "ui")!;
    const base = ui.classes.find((c) => c.name === "Base")!;
    const label = ui.classes.find((c) => c.name === "Label")!;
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
    const input = ui.classes.find((c) => c.name === "BaseInputEvent")!;
    expect(input.fields.map((f) => f.name)).toEqual(["value", "source"]);
    expect(input.typeParams).toEqual([{ name: "T", bound: "Base" }]);
    expect(input.fields[1]!.type).toEqual({
      k: "handle",
      cls: "Base",
      byName: true,
      optional: true,
      param: "T",
    });
  });

  test("a member on the not-generated list is left out; a stale entry is an error", () => {
    const ir = readProgram(fixture(files), ["sdk/ui.ts"], { notGenerated: ["Base.children"] });
    const base = ir.modules[0]!.classes.find((c) => c.name === "Base")!;
    expect(base.methods.map((m) => m.name)).not.toContain("children");
    expect(() =>
      readProgram(fixture(files), ["sdk/ui.ts"], { notGenerated: ["Base.gone"] }),
    ).toThrow('"Base.gone" matches nothing any more');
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
