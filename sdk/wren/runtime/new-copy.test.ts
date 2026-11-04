// A copy of a form the host made first (a document app's window for one
// file): the copy the program constructs next adopts that run id, so the
// file travels with the id and never through state read by whichever copy
// asks next — and a construction that fails leaves no id waiting for the
// next one. On the real VM (stdlib + generated prelude).

import { expect, test } from "bun:test";
import { Form } from "../../gui/form.ts";
import type { HostBindings } from "../bindings/dispatch.ts";
import { wrapForm } from "../generated/gui/form/host.ts";
import { createVM } from "../index.ts";
import {
  bootSource,
  formBasesSource,
  newCopySource,
  preludeSource,
  runnableFormCode,
} from "./prelude.ts";

const FORMS = [{ id: "f_1", name: "Form1", controls: [], handlers: [] }];
const CODE = `import "gui/form" for Form
class Form1 is Form {
  static failing=(value) { __failing = value }
  construct new() {
    if (__failing == true) Fiber.abort("the file could not be read")
  }
}
`;

async function booted() {
  let bindings: HostBindings | null = null;
  const asked: string[] = [];
  const vm = await createVM({
    stdlib: true,
    library: `${preludeSource(FORMS)}\n${formBasesSource(FORMS)}`,
    methods: {
      "wrench.form": () => "null",
      "wrench.formRef": () => JSON.stringify(bindings!.ref(wrapForm.wrap(new Form()))),
      "wrench.newInstance": () => {
        asked.push("newInstance");
        return JSON.stringify(`f_1#${asked.length}`);
      },
    },
    hosts: { onBindings: (made: HostBindings) => (bindings = made) },
  });
  expect(await vm.interpret(runnableFormCode(CODE, "Form1")!)).toBe(0);
  expect(
    await vm.interpret(
      bootSource([{ id: "f_1", name: "Form1", userConstructor: true, handlers: [], objects: [] }]),
      { library: true },
    ),
  ).toBe(0);
  /** Whether run id `fid` is a Form1 the program holds (aborts otherwise). */
  const holds = (fid: string) =>
    vm.interpret(
      `if (!(WrenchForms_.byId_(${JSON.stringify(fid)}) is Form1)) Fiber.abort("no Form1 at ${fid}")`,
      { library: true },
    );
  return { vm, asked, holds };
}

test("a copy made for a run id the host made adopts that id, not a new one", async () => {
  const { vm, asked, holds } = await booted();
  try {
    // The host made run id f_1#doc for a file; the next Form1 is that copy.
    const source = newCopySource("Form1", { docId: "f_1", fid: "f_1#doc" });
    expect(await vm.interpret(source, { library: true })).toBe(0);
    expect(asked).toEqual([]);
    expect(await holds("f_1#doc")).toBe(0);
    expect(await holds("f_1#nothing")).not.toBe(0);
    // A plain new window still asks the host for an id of its own.
    expect(await vm.interpret(newCopySource("Form1"), { library: true })).toBe(0);
    expect(asked).toEqual(["newInstance"]);
    expect(await holds("f_1#1")).toBe(0);
  } finally {
    vm.dispose();
  }
});

test("a copy whose construction fails leaves no id waiting for the next one", async () => {
  const { vm, asked, holds } = await booted();
  try {
    expect(await vm.interpret("Form1.failing = true")).toBe(0);
    const source = newCopySource("Form1", { docId: "f_1", fid: "f_1#doc" });
    expect(await vm.interpret(source, { library: true })).not.toBe(0);
    expect(await vm.interpret("Form1.failing = false")).toBe(0);
    // The next window is a plain one, with an id of its own: never the
    // failed file's.
    expect(await vm.interpret(newCopySource("Form1"), { library: true })).toBe(0);
    expect(asked).toEqual(["newInstance"]);
    expect(await holds("f_1#1")).toBe(0);
    expect(await holds("f_1#doc")).not.toBe(0);
  } finally {
    vm.dispose();
  }
});
