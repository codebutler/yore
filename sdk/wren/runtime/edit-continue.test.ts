import { required as requireFixture } from "../../std/testing/required.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { createVM } from "../index.ts";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { planSwap, restartReason } from "./edit-continue.ts";
import {
  bootSource,
  formBaseName,
  formBaseSource,
  preludeSource,
  formBasesSource,
  runnableFormCode,
  startSource,
  type BootHandler,
} from "./prelude.ts";

const LIVE = `// Hello
class Window1 is Window {
  button1_Click() {
    Dialog.alert("hi")
  }
}
var Greeting = "hi"
`;

describe("planSwap", () => {
  test("unchanged text needs nothing", () => {
    expect(planSwap(LIVE, LIVE, "Window1")).toEqual({ kind: "unchanged" });
  });

  test("a handler edit swaps the class alone, at its own lines", () => {
    const code = LIVE.replace('"hi")', '"hello")');
    const plan = planSwap(LIVE, code, "Window1");
    expect(plan.kind).toBe("swap");
    if (plan.kind !== "swap") return;
    const lines = plan.source.split("\n");
    expect(lines[0]).toBe("");
    expect(lines[1]).toBe("class Window1 is Window {");
    expect(lines[3]).toBe('    Dialog.alert("hello")');
    expect(plan.source).not.toContain("Greeting");
  });

  test("comment and blank-line edits outside the class still swap", () => {
    const code = `// Hello, edited\n\n${LIVE.slice(LIVE.indexOf("class")).replace("\nvar", "\n\n// note\nvar")}`;
    expect(planSwap(LIVE, code, "Window1").kind).toBe("swap");
  });

  test("code outside the class needs a restart", () => {
    const code = LIVE.replace('var Greeting = "hi"', 'var Greeting = "hello"');
    expect(planSwap(LIVE, code, "Window1")).toEqual({
      kind: "restart",
      reason: "changes code outside class Window1",
    });
  });

  test("a renamed class needs a restart", () => {
    expect(planSwap(LIVE, LIVE.replace("class Window1", "class Window2"), "Window1")).toEqual({
      kind: "restart",
      reason: "removes or renames class Window1",
    });
  });

  test("an unclosed class body is compiled, so the real error is reported", () => {
    const code = LIVE.replace('Dialog.alert("hi")\n  }', 'Dialog.alert("hi")');
    const plan = planSwap(LIVE, code, "Window1");
    expect(plan.kind).toBe("swap");
  });
});

describe("restartReason", () => {
  test("reads as the rest of 'This edit …'", () => {
    expect(
      restartReason(
        { status: "restart-required", reason: "fields-changed", detail: "_count" },
        "Window1",
      ),
    ).toBe("adds, removes or reorders a field of Window1 (_count)");
    expect(
      restartReason(
        { status: "restart-required", reason: "method-removed", detail: "button1_Click()" },
        "Window1",
      ),
    ).toBe("removes button1_Click() or changes its parameters");
    expect(
      restartReason(
        { status: "restart-required", reason: "superclass-changed", detail: null },
        "Window1",
      ),
    ).toBe("changes what Window1 inherits from");
  });
});

// ── Executed: a real form on the real VM (stdlib + generated prelude) ──────

// The forms show on a recorded window host.
afterAll(installDesktopEnvironment(recordingEnvironment().environment));

describe("Edit and Continue on the real VM", () => {
  const CONTROLS = [{ id: "c_btn", name: "button1", type: "Button" }];
  const CLICK = [{ method: "button1_Click", arity: 0 }];
  const FORMS = [{ id: "f_1", name: "Window1", controls: CONTROLS, handlers: CLICK }];
  /** A form's text as the run compiles it: its class on its base class. */
  const runnable = (code: string, name = "Window1") =>
    requireFixture(
      runnableFormCode(code, name),
      "edit-continue.test.ts:103: expected runnableFormCode(code, name)",
    );
  // The form seam (each form object's toolkit Form, made on its first
  // use, and its run id) and a show's entry posts: nothing to answer.
  const lifecycle = () => ({
    methods: {
      "wrench.window": () => "null",
    },
    hosts: {},
  });
  const boot = (handlers: BootHandler[] = [{ method: "button1_Click", arity: 0 }]) =>
    bootSource([
      { id: "f_1", name: "Window1", userConstructor: false, handlers, objects: CONTROLS },
    ]);
  const FORM = `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    _clicks = (_clicks || 0) + 1
    System.print("hello %(_clicks)")
  }
}
var Greeting = "hi"
`;

  async function running() {
    const out: string[] = [];
    const errors: string[] = [];
    const vm = await createVM({
      thread: "worker",
      stdlib: true,
      library: `${preludeSource(FORMS)}\n${formBasesSource(FORMS)}`,
      ...lifecycle(),
      write: (text) => out.push(text),
      onError: (type, module, line, message) =>
        errors.push(`${String(type)} ${module}:${String(line)} ${message}`),
    });
    expect(await vm.interpret(runnable(FORM))).toBe(0);
    expect(await vm.interpret(boot(), { library: true })).toBe(0);
    expect(await vm.interpret(startSource({ form: "f_1" }), { library: true })).toBe(0);
    const click = async () => {
      out.length = 0;
      const rc = await vm.interpret('WrenchWindows_.form_("f_1").raise_("button1_Click", [null])', {
        library: true,
      });
      return { rc, text: out.join("") };
    };
    return { vm, click, errors };
  }

  test("an edited handler runs next event, and the form keeps its fields", async () => {
    const { vm, click } = await running();
    try {
      expect((await click()).text).toBe("hello 1\n");
      const code = FORM.replace('"hello %(_clicks)"', '"goodbye %(_clicks)"');
      const plan = planSwap(FORM, code, "Window1");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      expect(await vm.hotSwap(runnable(plan.source), "Window1")).toEqual({ status: "ok" });
      expect((await click()).text).toBe("goodbye 2\n");
    } finally {
      await vm.dispose();
    }
  });

  test("a runtime error in the edited handler names its form line", async () => {
    const { vm, click, errors } = await running();
    try {
      const code = FORM.replace('System.print("hello %(_clicks)")', 'Fiber.abort("nope")');
      const plan = planSwap(FORM, code, "Window1");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      expect(await vm.hotSwap(runnable(plan.source), "Window1")).toEqual({ status: "ok" });
      expect((await click()).rc).toBe(2);
      expect(errors.filter((e) => e.startsWith("2 main:"))).toEqual(["2 main:5 button1_Click()"]);
    } finally {
      await vm.dispose();
    }
  });

  test("a new field needs a restart; a compile error keeps the old handler", async () => {
    const { vm, click } = await running();
    try {
      const field = FORM.replace("_clicks = (_clicks || 0) + 1", "_count = 1");
      const plan = planSwap(FORM, field, "Window1");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      const refused = await vm.hotSwap(runnable(plan.source), "Window1");
      expect(refused).toMatchObject({ status: "restart-required", reason: "fields-changed" });
      const broken = FORM.replace('"hello %(_clicks)")', '"hello %(_clicks)"');
      const brokenPlan = planSwap(FORM, broken, "Window1");
      if (brokenPlan.kind !== "swap") throw new Error(brokenPlan.kind);
      expect(await vm.hotSwap(runnable(brokenPlan.source), "Window1")).toMatchObject({
        status: "compile-error",
        // Wren reports the missing ")" where it meets the handler's "}".
        line: 6,
      });
      expect((await click()).text).toBe("hello 1\n");
    } finally {
      await vm.dispose();
    }
  });

  test("a new handler reaches raise_ once the base class is re-swapped", async () => {
    const out: string[] = [];
    const vm = await createVM({
      thread: "worker",
      stdlib: true,
      library: `${preludeSource(FORMS)}\n${formBasesSource(FORMS)}`,
      ...lifecycle(),
      write: (text) => out.push(text),
    });
    try {
      expect(await vm.interpret(runnable(FORM))).toBe(0);
      const handlers = [{ method: "button1_Click", arity: 0 }];
      expect(await vm.interpret(boot(handlers), { library: true })).toBe(0);
      const code = FORM.replace(
        "\n}\nvar Greeting",
        '\n  button1_DblClick() {\n    System.print("double")\n  }\n}\nvar Greeting',
      );
      const plan = planSwap(FORM, code, "Window1");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      expect(await vm.hotSwap(runnable(plan.source), "Window1")).toEqual({ status: "ok" });
      const raise = 'System.print(WrenchWindows_.form_("f_1").raise_("button1_DblClick", []))';
      out.length = 0;
      expect(await vm.interpret(raise, { library: true })).toBe(0);
      expect(out.join("")).toBe("null\n"); // the old table does not know it
      const table = [...handlers, { method: "button1_DblClick", arity: 0 }];
      const source = formBaseSource({
        id: "f_1",
        name: "Window1",
        handlers: table,
        objects: CONTROLS,
      });
      expect(await vm.hotSwap(source, formBaseName("Window1"), { library: true })).toEqual({
        status: "ok",
      });
      out.length = 0;
      expect(await vm.interpret(raise, { library: true })).toBe(0);
      expect(out.join("")).toBe("double\nnull\n");
      // The re-swapped base class still has the form's control getters (M2):
      // the getter asks the host for the control (this test has no host
      // for it, so the ask fails — but the getter is there).
      out.length = 0;
      expect(
        await vm.interpret(
          'System.print(Fiber.new { WrenchWindows_.form_("f_1").button1 }.try())',
          {
            library: true,
          },
        ),
      ).toBe(0);
      expect(out.join("")).not.toContain("does not implement");
    } finally {
      await vm.dispose();
    }
  });

  test("a form with a constructor: its copies run the swapped handler, with their fields", async () => {
    const out: string[] = [];
    const base = lifecycle();
    const vm = await createVM({
      thread: "worker",
      stdlib: true,
      library: `${preludeSource(FORMS)}\n${formBasesSource(FORMS)}`,
      methods: base.methods,
      hosts: base.hosts,
      write: (text) => out.push(text),
    });
    const WITH_NEW = `import "gui/toolkit" for Window
class Window1 is Window {
  construct new(name) {
    _name = name
  }
  button1_Click() {
    System.print("hello %(_name)")
  }
}
`;
    try {
      expect(await vm.interpret(runnable(WITH_NEW))).toBe(0);
      expect(await vm.interpret(boot(CLICK), { library: true })).toBe(0);
      // A copy made by the form's own constructor is a form of its own.
      expect(await vm.interpret('var copy = Window1.new("Ada")\ncopy.load()')).toBe(0);
      const click = async () => {
        out.length = 0;
        await vm.interpret('copy.raise_("button1_Click", [null])');
        return out.join("");
      };
      expect(await click()).toBe("hello Ada\n");
      const code = WITH_NEW.replace('"hello %(_name)"', '"goodbye %(_name)"');
      const plan = planSwap(WITH_NEW, code, "Window1");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      expect(await vm.hotSwap(runnable(plan.source), "Window1")).toEqual({ status: "ok" });
      expect(await click()).toBe("goodbye Ada\n");
    } finally {
      await vm.dispose();
    }
  });

  test("two forms: an edit swaps only its own form's class, in its own lines", async () => {
    const out: string[] = [];
    const errors: { line: number; message: string }[] = [];
    const TWO = [
      ...FORMS,
      {
        id: "f_2",
        name: "Window2",
        controls: [{ id: "c_b2", name: "button2", type: "Button" }],
        handlers: [{ method: "button2_Click", arity: 0 }],
      },
    ];
    const vm = await createVM({
      thread: "worker",
      stdlib: true,
      library: `${preludeSource(TWO)}\n${formBasesSource(TWO)}`,
      ...lifecycle(),
      write: (text) => out.push(text),
      onError: (type, module, line, message) => {
        if (type === 2 && module === "main") errors.push({ line, message });
      },
    });
    const FORM2 = `import "gui/toolkit" for Window
class Window2 is Window {
  button2_Click() {
    System.print("two")
  }
}
`;
    try {
      // The project's one text: Window1 at lines 1-8, Window2 at 9-14.
      expect(await vm.interpret(runnable(FORM) + runnable(FORM2, "Window2"))).toBe(0);
      const click2 = [{ method: "button2_Click", arity: 0 }];
      expect(
        await vm.interpret(
          bootSource([
            { id: "f_1", name: "Window1", userConstructor: false, handlers: [], objects: CONTROLS },
            {
              id: "f_2",
              name: "Window2",
              userConstructor: false,
              handlers: click2,
              objects: TWO[1].controls,
            },
          ]),
          { library: true },
        ),
      ).toBe(0);
      const edited = FORM2.replace('System.print("two")', 'Fiber.abort("broken two")');
      const plan = planSwap(FORM2, edited, "Window2");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      // runtime.ts compiles a swap past the project's text: here, line 100.
      const start = 100;
      expect(
        await vm.hotSwap("\n".repeat(start - 1) + runnable(plan.source, "Window2"), "Window2"),
      ).toEqual({
        status: "ok",
      });
      expect(
        await vm.interpret('WrenchWindows_.form_("f_2").raise_("button2_Click", [null])', {
          library: true,
        }),
      ).toBe(2);
      // Window2's line 4, in the swap's own range — never Window1's line 4.
      expect(errors[0]).toEqual({ line: start + 3, message: "button2_Click()" });
    } finally {
      await vm.dispose();
    }
  });
});
