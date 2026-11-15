// See the project document runtime for copy/claim ownership.
// What waits for the next copy of a form (WrenchForms_.next_: the default
// copy's run id, or a document app's document, R8): the copy the program
// constructs next takes it onto itself, so it never travels through state
// read by whichever copy asks next — and a construction that fails leaves
// nothing waiting for the next one. On the real VM (stdlib + generated
// prelude): each form object makes its toolkit Form on first use and tells
// the host its run id (wrench.form), as runtime.ts hears it.
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";

import { afterAll, expect, test } from "bun:test";
import { createVM } from "../index.ts";
import {
  bootSource,
  formBasesSource,
  newCopySource,
  preludeSource,
  runnableFormCode,
} from "./prelude.ts";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";

// The forms show on a recorded window host.
const desk = recordingEnvironment();
afterAll(installDesktopEnvironment(desk.environment));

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
  /** The run ids the program's form objects told the host, in order. */
  const adopted: string[] = [];
  const vm = await createVM({
    stdlib: true,
    library: `${preludeSource(FORMS)}\n${formBasesSource(FORMS)}`,
    methods: {
      "wrench.form": (arg: string) => {
        adopted.push((JSON.parse(arg) as [unknown, string])[1]);
        return "null";
      },
    },
  });
  expect(
    await vm.interpret(
      requireFixture(
        runnableFormCode(CODE, "Form1"),
        'new-copy.test.ts:52: expected runnableFormCode(CODE, "Form1")',
      ),
    ),
  ).toBe(0);
  expect(
    await vm.interpret(
      bootSource([{ id: "f_1", name: "Form1", userConstructor: true, handlers: [], objects: [] }]),
      { library: true },
    ),
  ).toBe(0);
  /** Whether a Form1 the program holds took run id `fid`. */
  const holds = (fid: string) => adopted.includes(fid);
  return { vm, adopted, holds };
}

/** The next Form1 its run class makes takes run id `fid`. */
const claimed = (fid: string) =>
  `WrenchForms_.next_("f_1", "${fid}", null)\n${newCopySource("Form1")}`;

test("a copy made for a run id waiting for it takes that id, not a new one", async () => {
  const { vm, adopted, holds } = await booted();
  try {
    // Run id f_1~d1 waits; the next Form1 is that copy.
    const source = claimed("f_1~d1");
    expect(await vm.interpret(source, { library: true })).toBe(0);
    expect(adopted).toEqual(["f_1~d1"]);
    // A plain new window makes an id of its own.
    expect(await vm.interpret(newCopySource("Form1"), { library: true })).toBe(0);
    expect(adopted).toEqual(["f_1~d1", "f_1~1"]);
    // The default copy keeps the designer form's id.
    expect(await vm.interpret("Forms.Form1.title", { library: true })).toBe(0);
    expect(holds("f_1")).toBe(true);
  } finally {
    await vm.dispose();
  }
});

test("a copy whose construction fails leaves no id waiting for the next one", async () => {
  const { vm, adopted, holds } = await booted();
  try {
    expect(await vm.interpret("Form1.failing = true")).toBe(0);
    const source = claimed("f_1~d1");
    expect(await vm.interpret(source, { library: true })).not.toBe(0);
    expect(await vm.interpret("Form1.failing = false")).toBe(0);
    // The next window is a plain one, with an id of its own: never the
    // failed copy's.
    expect(await vm.interpret(newCopySource("Form1"), { library: true })).toBe(0);
    expect(adopted).toEqual(["f_1~1"]);
    expect(holds("f_1~d1")).toBe(false);
  } finally {
    await vm.dispose();
  }
});
