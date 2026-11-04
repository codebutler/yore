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
import { constructDocumentCopy, type DocumentCopySteps } from "./document-copy.ts";
import type { ErrorReport } from "./run-bridge.ts";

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

/** The runtime's steps for one document copy, over this VM: what it ran,
 *  reported, dropped and closed. */
function steps(vm: Awaited<ReturnType<typeof booted>>["vm"], adopted: boolean) {
  const seen = {
    ran: [] as string[],
    reported: [] as string[],
    dropped: [] as string[],
    closed: 0,
  };
  const run: DocumentCopySteps = {
    interpret: async (source) => {
      seen.ran.push(source);
      const rc = await vm.interpret(source, { library: true });
      const reports: ErrorReport[] =
        rc === 2 ? [{ kind: "runtime", message: `rc ${rc}`, line: null }] : [];
      return { rc, reports };
    },
    reportRuntime: async (r) => void seen.reported.push(r.message),
    adopted: () => adopted,
    drop: (id) => void seen.dropped.push(id),
    close: () => void seen.closed++,
  };
  return { run, seen };
}

test("a document's copy whose constructor fails is dropped whole: its claim, its run form, its file", async () => {
  const { vm, holds } = await booted();
  try {
    expect(await vm.interpret("Form1.failing = true")).toBe(0);
    const { run, seen } = steps(vm, false);
    const copy = { formName: "Form1", docId: "f_1", id: "f_1#doc" };
    expect(await constructDocumentCopy(run, copy)).toBe(false);
    expect(seen.reported).toEqual(["rc 2"]);
    expect(seen.dropped).toEqual(["f_1#doc"]);
    expect(seen.closed).toBe(1);
    // Its claim went with it: none is left to let go.
    expect(seen.ran.at(-1)).toBe('WrenchForms_.unclaim_("f_1#doc")');
    const held = 'if (WrenchForms_.unclaim_("f_1#doc")) Fiber.abort("still claimed")';
    expect(await vm.interpret(held, { library: true })).toBe(0);
    expect(await holds("f_1#doc")).not.toBe(0);
  } finally {
    vm.dispose();
  }
});

test("a claim a failed construction left is held until the host lets it go", async () => {
  const { vm } = await booted();
  try {
    expect(await vm.interpret("Form1.failing = true")).toBe(0);
    const source = newCopySource("Form1", { docId: "f_1", fid: "f_1#doc" });
    expect(await vm.interpret(source, { library: true })).not.toBe(0);
    const unclaim = 'if (!WrenchForms_.unclaim_("f_1#doc")) Fiber.abort("none")';
    expect(await vm.interpret(unclaim, { library: true })).toBe(0);
    expect(await vm.interpret(unclaim, { library: true })).not.toBe(0);
  } finally {
    vm.dispose();
  }
});

test("a document's copy the program takes is kept, and its file stays open", async () => {
  const { vm, holds } = await booted();
  try {
    const { run, seen } = steps(vm, true);
    const copy = { formName: "Form1", docId: "f_1", id: "f_1#doc" };
    expect(await constructDocumentCopy(run, copy)).toBe(true);
    expect(seen).toEqual({ ran: [seen.ran[0]!], reported: [], dropped: [], closed: 0 });
    expect(await holds("f_1#doc")).toBe(0);
  } finally {
    vm.dispose();
  }
});
