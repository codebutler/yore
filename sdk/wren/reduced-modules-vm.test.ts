// A bindings source that carries only some generated modules
// (GeneratedBindingsSource.modules), on a real VM on both threads. A realm
// holds one source and this one's preload binds the complete library, so
// the VMs run in a fresh realm
// (scripts/native/scriptc/standalone/reduced-wren-check.ts), which prints
// what they did.

import { expect, test } from "bun:test";
import { STDLIB_MODULE_FILES } from "./stdlib-files.ts";

interface Step {
  readonly rc: number;
  readonly out: string;
  readonly errors: readonly string[];
}
interface Report {
  readonly carried: readonly string[];
  readonly sliderClass: string | null;
  readonly sliderFamily: string | null;
  readonly main: Readonly<Record<string, Step>>;
  readonly worker: Readonly<Record<string, Step>>;
}

const child = Bun.spawn(
  [
    process.execPath,
    new URL("../../scripts/native/scriptc/standalone/reduced-wren-check.ts", import.meta.url)
      .pathname,
  ],
  { stdout: "pipe", stderr: "pipe" },
);
const [stdout, stderr, status] = await Promise.all([
  new Response(child.stdout).text(),
  new Response(child.stderr).text(),
  child.exited,
]);

test("the realm ran to the end", () => {
  expect(stderr).toBe("");
  expect(status).toBe(0);
});

const report = (): Report => JSON.parse(stdout) as Report;
const step = (thread: "main" | "worker", name: string): Step => {
  const found = report()[thread][name];
  if (!found) throw new Error(`no ${name} step on ${thread}`);
  return found;
};

test("the uncarried subclass's family is registered, so the downgrade is not vacuous", () => {
  expect(report().carried).not.toContain("gui/values");
  expect(report().carried).not.toContain("system/files");
  expect(report().sliderClass).toBe("Slider");
  expect(report().sliderFamily).toBe("Slider");
});

for (const thread of ["main", "worker"] as const) {
  test(`${thread}: a carried module imports`, () => {
    expect(step(thread, "color")).toEqual({ rc: 0, out: "Color\n", errors: [] });
  });

  test(`${thread}: an uncarried generated module is refused at its import`, () => {
    for (const name of ["files", "filesAgain"]) {
      const { rc, errors } = step(thread, name);
      expect(rc).toBe(2);
      expect(errors[0]).toBe("system/files is not available in a standalone app");
    }
    expect(step(thread, "apps").errors[0]).toBe("apps is not available in a standalone app");
  });

  test(`${thread}: an unknown module keeps Wren's own error`, () => {
    const { rc, errors } = step(thread, "nowhere");
    expect(rc).toBe(2);
    expect(errors[0]).toContain("Could not load module 'nowhere'.");
  });

  test(`${thread}: Runtime.modules lists the carried and hand-written modules`, () => {
    const carried = report().carried;
    const expected = [...new Set([...carried, ...Object.keys(STDLIB_MODULE_FILES)])].sort();
    expect(step(thread, "modules")).toEqual({
      rc: 0,
      out: `${expected.join(",")}\n`,
      errors: [],
    });
  });

  test(`${thread}: a subclass from an uncarried module arrives as its carried ancestor`, () => {
    expect(step(thread, "handle")).toEqual({
      rc: 0,
      out: "Widget\ntrue\nknob\ntrue\n",
      errors: [],
    });
  });

  test(`${thread}: a handle with no carried class is refused by name`, () => {
    const { rc, errors } = step(thread, "uncarried");
    expect(rc).toBe(2);
    expect(errors[0]).toContain(
      "FileWatch cannot reach this program: system/files is not available in a standalone app",
    );
  });
}
