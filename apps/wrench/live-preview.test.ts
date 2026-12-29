import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import type { BoundPreview } from "../../sdk/wren/runtime/design-preview.ts";
import {
  addModule,
  addUserControl,
  formAppProject,
  serializeProject,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import { addControl, type ControlSpec } from "../../sdk/wren/runtime/form-model.ts";
import {
  createLivePreview,
  hasCode,
  previewNeeded,
  samePreview,
  staleBindings,
  type LivePreviewOptions,
} from "./live-preview.ts";

type Values = BoundPreview["values"];
const values = (text: string): Values => new Map([["c1", { text }]]);

/** A manual clock: `fire()` runs the pending debounce timer. */
function clock() {
  let next = 1;
  const pending = new Map<number, () => void>();
  return {
    set: (fn: () => void, _ms: number) => {
      const id = next++;
      pending.set(id, fn);
      return id;
    },
    clear: (id: unknown) => void pending.delete(id as number),
    count: () => pending.size,
    fire() {
      const fns = [...pending.values()];
      pending.clear();
      for (const fn of fns) fn();
    },
  };
}

interface Call {
  project: ProjectDoc;
  form: string;
  signal: AbortSignal | undefined;
  resolve: (p: BoundPreview) => void;
  reject: (e: unknown) => void;
}

function setup(over: Partial<LivePreviewOptions> = {}) {
  const timers = clock();
  const calls: Call[] = [];
  const got: Values[] = [];
  const failures: unknown[] = [];
  const errors: string[] = [];
  const project = formAppProject();
  const preview = createLivePreview({
    project: () => project,
    form: () => "Form1",
    onValues: (v, failed) => {
      got.push(v);
      failures.push(failed);
    },
    onError: (m) => errors.push(m),
    preview: (p, form, opts) =>
      new Promise<BoundPreview>((resolve, reject) => {
        calls.push({ project: p, form, signal: opts?.signal, resolve, reject });
      }),
    timers,
    ...over,
  });
  return { preview, timers, calls, got, failures, errors, project };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test("three requests inside the debounce boot once", async () => {
  const s = setup();
  s.preview.request();
  s.preview.request();
  s.preview.request();
  expect(s.calls).toHaveLength(0);
  expect(s.timers.count()).toBe(1);
  s.timers.fire();
  expect(s.calls).toHaveLength(1);
  expect(s.calls[0].form).toBe("Form1");
  s.calls[0].resolve({ values: values("a") });
  await flush();
  expect(s.got).toHaveLength(1);
  expect(s.preview.values().get("c1")).toEqual({ text: "a" });
});

test("a row whose formula failed keeps its last good value; the other rows update", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.calls[0].resolve({
    values: new Map([
      ["c1", { text: "a" }],
      ["c2", { text: "b" }],
    ]),
  });
  await flush();
  s.preview.request();
  s.timers.fire();
  const failed = new Map([["c1", { text: "status.Text: kaboom" }]]);
  s.calls[1].resolve({ values: new Map([["c2", { text: "B" }]]), failed });
  await flush();
  expect(s.preview.values().get("c1")).toEqual({ text: "a" });
  expect(s.preview.values().get("c2")).toEqual({ text: "B" });
  expect(s.failures.at(-1)).toBe(failed);
  // Told once, not on every preview that fails the same way.
  s.preview.request();
  s.timers.fire();
  s.calls[2].resolve({ values: new Map([["c2", { text: "C" }]]), failed });
  await flush();
  expect(s.errors).toEqual(["status.Text: kaboom"]);
  expect(s.preview.values().get("c1")).toEqual({ text: "a" });
});

test("a newer request supersedes an older one still in flight; the older result is dropped", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.preview.request();
  s.timers.fire();
  expect(s.calls).toHaveLength(2);
  expect(
    requiredFixtureValue(
      s.calls[0].signal,
      "a newer request supersedes an older one still in flight; the older result is dropped requires s.calls[0].signal",
    ).aborted,
  ).toBe(true);
  expect(
    requiredFixtureValue(
      s.calls[1].signal,
      "a newer request supersedes an older one still in flight; the older result is dropped requires s.calls[1].signal",
    ).aborted,
  ).toBe(false);
  // The newer one lands first, then the older one limps in late.
  s.calls[1].resolve({ values: values("new") });
  await flush();
  s.calls[0].resolve({ values: values("old") });
  await flush();
  expect(s.got).toHaveLength(1);
  expect(s.preview.values().get("c1")).toEqual({ text: "new" });
});

test("an aborted older preview that rejects is swallowed", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.preview.request();
  s.timers.fire();
  s.calls[0].reject(new Error("the preview was cancelled"));
  s.calls[1].resolve({ values: values("n") });
  await flush();
  expect(s.errors).toEqual([]);
  expect(s.preview.values().get("c1")).toEqual({ text: "n" });
});

test("an error keeps the last good values and reports a distinct message once", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.calls[0].resolve({ values: values("good") });
  await flush();
  for (const message of ["boom", "boom", "bang"]) {
    s.preview.request();
    s.timers.fire();
    requiredFixtureValue(
      s.calls.at(-1),
      "an error keeps the last good values and reports a distinct message once requires s.calls.at(-1)",
    ).resolve({ values: new Map(), error: message });
    await flush();
  }
  expect(s.errors).toEqual(["boom", "bang"]);
  expect(s.preview.values().get("c1")).toEqual({ text: "good" });
  expect(s.got).toHaveLength(1);
});

test("an error that comes back after a success is reported again", async () => {
  const s = setup();
  const run = async (p: BoundPreview) => {
    s.preview.request();
    s.timers.fire();
    requiredFixtureValue(
      s.calls.at(-1),
      "an error that comes back after a success is reported again requires s.calls.at(-1)",
    ).resolve(p);
    await flush();
  };
  await run({ values: new Map(), error: "boom" });
  await run({ values: values("ok") });
  await run({ values: new Map(), error: "boom" });
  expect(s.errors).toEqual(["boom", "boom"]);
});

test("a preview that throws unexpectedly is an error, not a crash", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.calls[0].reject(new Error("worker spawn failed"));
  await flush();
  expect(s.errors).toEqual(["worker spawn failed"]);
});

test("no form: nothing boots, and a pending request is dropped", () => {
  let form: string | null = "Form1";
  const s = setup({ form: () => form });
  s.preview.request();
  form = null;
  s.timers.fire();
  expect(s.calls).toHaveLength(0);
});

test("cancel() ends the pending request and the one in flight but keeps the values", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.calls[0].resolve({ values: values("kept") });
  await flush();
  s.preview.request();
  s.timers.fire();
  s.preview.request();
  s.preview.cancel();
  expect(
    requiredFixtureValue(
      s.calls[1].signal,
      "cancel() ends the pending request and the one in flight but keeps the values requires s.calls[1].signal",
    ).aborted,
  ).toBe(true);
  expect(s.timers.count()).toBe(0);
  s.calls[1].resolve({ values: values("late") });
  await flush();
  expect(s.preview.values().get("c1")).toEqual({ text: "kept" });
});

test("dispose() aborts an in-flight preview and silences everything after", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.preview.dispose();
  expect(
    requiredFixtureValue(
      s.calls[0].signal,
      "dispose() aborts an in-flight preview and silences everything after requires s.calls[0].signal",
    ).aborted,
  ).toBe(true);
  s.calls[0].resolve({ values: values("late") });
  await flush();
  expect(s.got).toHaveLength(0);
  s.preview.request();
  expect(s.timers.count()).toBe(0);
});

test("the options getter supplies the file and libraries to each preview", async () => {
  const libraries = new Map([["/a.wrench", "x"]]);
  let seen: { file?: string; libraries?: ReadonlyMap<string, string> } | undefined;
  const s = setup({
    options: () => ({ file: "/p.wrench", libraries }),
    preview: (_p, _f, opts) => {
      return fixturePromise(() => {
        seen = opts;
        return { values: new Map() };
      });
    },
  });
  s.preview.request();
  s.timers.fire();
  await flush();
  expect(seen?.file).toBe("/p.wrench");
  expect(seen?.libraries).toBe(libraries);
});

test("stale() is set by a request, kept by cancel(), and cleared when a result lands", async () => {
  const s = setup();
  expect(s.preview.stale()).toBe(false);
  s.preview.request();
  expect(s.preview.stale()).toBe(true);
  s.timers.fire();
  s.preview.cancel();
  expect(s.preview.stale()).toBe(true);
  s.calls[0].resolve({ values: values("dropped") });
  await flush();
  expect(s.preview.stale()).toBe(true);
  s.preview.request();
  s.timers.fire();
  s.calls[1].resolve({ values: new Map(), error: "boom" });
  await flush();
  expect(s.preview.stale()).toBe(false);
});

test("a result that lands while a newer request waits in its debounce leaves stale() set", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.preview.request();
  s.calls[0].resolve({ values: values("first") });
  await flush();
  expect(s.preview.stale()).toBe(true);
  s.preview.cancel();
  expect(s.preview.stale()).toBe(true);
});

test("a rejection that lands while a newer request waits leaves stale() set; one with none waiting clears it", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.preview.request();
  s.calls[0].reject(new Error("worker spawn failed"));
  await flush();
  expect(s.errors).toEqual(["worker spawn failed"]);
  expect(s.preview.stale()).toBe(true);
  // The waiting request boots; its own rejection settles it.
  s.timers.fire();
  s.calls[1].reject(new Error("worker spawn failed again"));
  await flush();
  expect(s.preview.stale()).toBe(false);
});

test("samePreview compares values structurally, not by identity", () => {
  expect(samePreview(values("a"), values("a"))).toBe(true);
  expect(samePreview(values("a"), values("b"))).toBe(false);
  expect(samePreview(values("a"), new Map())).toBe(false);
  expect(samePreview(values("a"), new Map([["c1", { text: "a", checked: true }]]))).toBe(false);
  expect(samePreview(values("a"), new Map([["c2", { text: "a" }]]))).toBe(false);
});

describe("previewNeeded: a geometry-only edit does not boot the preview", () => {
  function withButton(code?: string, formula = "Signal.new(1).value"): ProjectDoc {
    const base = formAppProject();
    const form = base.forms[0];
    let { doc } = addControl(form.doc, "Button", {
      rect: { x: 10, y: 10, width: 80, height: 30 },
      id: "b",
    });
    doc = {
      ...doc,
      controls: doc.controls.map((c) => ({ ...c, binds: { text: formula } })),
      ...(code !== undefined ? { code } : {}),
    };
    return { ...base, forms: [{ ...form, doc }] };
  }
  function edit(p: ProjectDoc, change: (c: ControlSpec) => ControlSpec): ProjectDoc {
    const form = p.forms[0];
    return {
      ...p,
      forms: [{ ...form, doc: { ...form.doc, controls: form.doc.controls.map(change) } }],
    };
  }

  test("moving or resizing a control (or the form) keeps the last values", () => {
    const before = withButton();
    expect(
      previewNeeded(
        before,
        edit(before, (c) => ({ ...c, x: c.x + 10, y: 4 })),
      ),
    ).toBe(false);
    expect(
      previewNeeded(
        before,
        edit(before, (c) => ({ ...c, width: 200, height: 9 })),
      ),
    ).toBe(false);
    const form = before.forms[0];
    const wider = {
      ...before,
      forms: [{ ...form, doc: { ...form.doc, form: { ...form.doc.form, width: 999 } } }],
    };
    expect(previewNeeded(before, wider)).toBe(false);
    expect(previewNeeded(before, before)).toBe(false);
  });

  test("any other change boots", () => {
    const before = withButton();
    expect(previewNeeded(null, before)).toBe(true);
    expect(
      previewNeeded(
        before,
        edit(before, (c) => ({ ...c, props: { ...c.props, text: "x" } })),
      ),
    ).toBe(true);
    expect(
      previewNeeded(
        before,
        edit(before, (c) => ({ ...c, binds: { text: "2" } })),
      ),
    ).toBe(true);
    expect(
      previewNeeded(
        before,
        edit(before, (c) => ({ ...c, x: 1, name: "renamed" })),
      ),
    ).toBe(true);
    const form = before.forms[0];
    const recoded = {
      ...before,
      forms: [{ ...form, doc: { ...form.doc, code: form.doc.code + "\n" } }],
    };
    expect(previewNeeded(before, recoded)).toBe(true);
  });

  test("a geometry edit boots when a formula or the code reads geometry", () => {
    const byFormula = withButton(undefined, "b.width / 2");
    expect(
      previewNeeded(
        byFormula,
        edit(byFormula, (c) => ({ ...c, width: 300 })),
      ),
    ).toBe(true);
    const byCode = withButton(
      'import "gui/toolkit" for Window\nclass Form1 is Window {\n  w { panel.getWidth() }\n}\n',
    );
    expect(
      previewNeeded(
        byCode,
        edit(byCode, (c) => ({ ...c, x: 3 })),
      ),
    ).toBe(true);
  });
});

test("staleBindings marks the one selected control's failed rows for Properties", () => {
  const bound = [
    { key: "text", formula: "Data.boom" },
    { key: "visible", formula: "Data.on" },
  ];
  const failed = new Map([["c1", { text: "status.Text: kaboom" }]]);
  expect(staleBindings(bound, [{ id: "c1" }], failed)).toEqual([
    { key: "text", formula: "Data.boom", stale: "status.Text: kaboom" },
    { key: "visible", formula: "Data.on" },
  ]);
  expect(staleBindings(bound, [{ id: "c2" }], failed)).toBe(bound);
  expect(staleBindings(bound, [{ id: "c1" }, { id: "c2" }], failed)).toBe(bound);
  expect(staleBindings(bound, [{ id: "c1" }], undefined)).toBe(bound);
});

test("a control's preview is what was asked about: the project's code and its libraries' controls", () => {
  const project = addModule(formAppProject()).project;
  const library = addUserControl(formAppProject()).project;
  const helper = requiredFixtureValue(project.modules.at(-1), "the module").code;
  const dial = requiredFixtureValue(library.userControls.at(-1), "the control").doc.code;
  const may = { project, libraries: new Map([["/Home/dials.wrench", serializeProject(library)]]) };
  expect(hasCode(may, [helper, dial])).toBe(true);
  // Not imported, or the file says something else by now.
  expect(hasCode({ project }, [helper, dial])).toBe(false);
  expect(hasCode(may, [helper, `${dial}// more`])).toBe(false);
});
