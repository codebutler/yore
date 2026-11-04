// A copy of a form the host made first (a document app's window for one
// file): the copy the program constructs next adopts that run id, so the
// file travels with the id and never through state read by whichever copy
// asks next. On the real VM (stdlib + generated prelude).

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
  construct new() {}
}
`;

test("a copy made for a run id the host made adopts that id, not a new one", async () => {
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
  try {
    expect(await vm.interpret(runnableFormCode(CODE, "Form1")!)).toBe(0);
    expect(
      await vm.interpret(
        bootSource([
          { id: "f_1", name: "Form1", userConstructor: true, handlers: [], objects: [] },
        ]),
        { library: true },
      ),
    ).toBe(0);
    // The host made run id f_1#doc for a file; the next Form1 is that copy.
    const source = newCopySource("Form1", { docId: "f_1", fid: "f_1#doc" });
    expect(await vm.interpret(source, { library: true })).toBe(0);
    expect(asked).toEqual([]);
    expect(
      await vm.interpret('System.print(WrenchForms_.byId_("f_1#doc") is Form1)', { library: true }),
    ).toBe(0);
    // A plain new window still asks the host for an id of its own.
    expect(await vm.interpret(newCopySource("Form1"), { library: true })).toBe(0);
    expect(asked).toEqual(["newInstance"]);
  } finally {
    vm.dispose();
  }
});
