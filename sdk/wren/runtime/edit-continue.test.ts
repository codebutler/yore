import { describe, expect, test } from "bun:test";
import { Form } from "../../gui/form.ts";
import type { HostBindings } from "../bindings/dispatch.ts";
import { wrapForm } from "../generated/gui/form/host.ts";
import { createVM } from "../index.ts";
import { planSwap, restartReason } from "./edit-continue.ts";
import {
  bootSource,
  formBaseName,
  formBaseSource,
  eventSource,
  preludeSource,
  formBasesSource,
  runnableFormCode,
  startSource,
  type BootHandler,
} from "./prelude.ts";

const LIVE = `// Hello
class Form1 is Form {
  button1_Click() {
    Dialog.alert("hi")
  }
}
var Greeting = "hi"
`;

describe("planSwap", () => {
  test("unchanged text needs nothing", () => {
    expect(planSwap(LIVE, LIVE, "Form1")).toEqual({ kind: "unchanged" });
  });

  test("a handler edit swaps the class alone, at its own lines", () => {
    const code = LIVE.replace('"hi")', '"hello")');
    const plan = planSwap(LIVE, code, "Form1");
    expect(plan.kind).toBe("swap");
    if (plan.kind !== "swap") return;
    const lines = plan.source.split("\n");
    expect(lines[0]).toBe("");
    expect(lines[1]).toBe("class Form1 is Form {");
    expect(lines[3]).toBe('    Dialog.alert("hello")');
    expect(plan.source).not.toContain("Greeting");
  });

  test("comment and blank-line edits outside the class still swap", () => {
    const code = `// Hello, edited\n\n${LIVE.slice(LIVE.indexOf("class")).replace("\nvar", "\n\n// note\nvar")}`;
    expect(planSwap(LIVE, code, "Form1").kind).toBe("swap");
  });

  test("code outside the class needs a restart", () => {
    const code = LIVE.replace('var Greeting = "hi"', 'var Greeting = "hello"');
    expect(planSwap(LIVE, code, "Form1")).toEqual({
      kind: "restart",
      reason: "changes code outside class Form1",
    });
  });

  test("a renamed class needs a restart", () => {
    expect(planSwap(LIVE, LIVE.replace("class Form1", "class Form2"), "Form1")).toEqual({
      kind: "restart",
      reason: "removes or renames class Form1",
    });
  });

  test("an unclosed class body is compiled, so the real error is reported", () => {
    const code = LIVE.replace('Dialog.alert("hi")\n  }', 'Dialog.alert("hi")');
    const plan = planSwap(LIVE, code, "Form1");
    expect(plan.kind).toBe("swap");
  });
});

describe("restartReason", () => {
  test("reads as the rest of 'This edit …'", () => {
    expect(
      restartReason(
        { status: "restart-required", reason: "fields-changed", detail: "_count" },
        "Form1",
      ),
    ).toBe("adds, removes or reorders a field of Form1 (_count)");
    expect(
      restartReason(
        { status: "restart-required", reason: "method-removed", detail: "button1_Click()" },
        "Form1",
      ),
    ).toBe("removes button1_Click() or changes its parameters");
    expect(
      restartReason(
        { status: "restart-required", reason: "superclass-changed", detail: null },
        "Form1",
      ),
    ).toBe("changes what Form1 inherits from");
  });
});

// ── Executed: a real form on the real VM (stdlib + generated prelude) ──────

describe("Edit and Continue on the real VM", () => {
  const CONTROLS = [{ id: "c_btn", name: "button1", type: "Button" }];
  const CLICK = [{ method: "button1_Click", arity: 0 }];
  const FORMS = [{ id: "f_1", name: "Form1", controls: CONTROLS, handlers: CLICK }];
  /** A form's text as the run compiles it: its class on its base class. */
  const runnable = (code: string, name = "Form1") => runnableFormCode(code, name)!;
  // The form lifecycle's host call (show() loads and shows the form), the
  // boot registering the dispatcher block a waiting dialog runs, and the
  // toolkit Form each form's Wren object adopts at boot.
  const lifecycle = () => {
    let bindings: HostBindings | null = null;
    return {
      methods: {
        "wrench.form": () => "null",
        "wrench.dispatcher": () => "null",
        "wrench.formRef": () => JSON.stringify(bindings!.ref(wrapForm.wrap(new Form()))),
      },
      hosts: { onBindings: (made: HostBindings) => (bindings = made) },
    };
  };
  const boot = (handlers: BootHandler[] = [{ method: "button1_Click", arity: 0 }]) =>
    bootSource([{ id: "f_1", name: "Form1", userConstructor: false, handlers, objects: CONTROLS }]);
  const FORM = `import "gui/form" for Form
class Form1 is Form {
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
      onError: (type, module, line, message) => errors.push(`${type} ${module}:${line} ${message}`),
    });
    expect(await vm.interpret(runnable(FORM))).toBe(0);
    expect(await vm.interpret(boot(), { library: true })).toBe(0);
    expect(await vm.interpret(startSource({ form: "f_1" }), { library: true })).toBe(0);
    const click = async () => {
      out.length = 0;
      const rc = await vm.interpret(
        eventSource("f_1", { method: "button1_Click", arity: 0, sender: null }, { type: "Click" }),
        { library: true },
      );
      return { rc, text: out.join("") };
    };
    return { vm, click, errors };
  }

  test("an edited handler runs next event, and the form keeps its fields", async () => {
    const { vm, click } = await running();
    try {
      expect((await click()).text).toBe("hello 1\n");
      const code = FORM.replace('"hello %(_clicks)"', '"goodbye %(_clicks)"');
      const plan = planSwap(FORM, code, "Form1");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      expect(await vm.hotSwap(runnable(plan.source), "Form1")).toEqual({ status: "ok" });
      expect((await click()).text).toBe("goodbye 2\n");
    } finally {
      vm.dispose();
    }
  });

  test("a runtime error in the edited handler names its form line", async () => {
    const { vm, click, errors } = await running();
    try {
      const code = FORM.replace('System.print("hello %(_clicks)")', 'Fiber.abort("nope")');
      const plan = planSwap(FORM, code, "Form1");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      expect(await vm.hotSwap(runnable(plan.source), "Form1")).toEqual({ status: "ok" });
      expect((await click()).rc).toBe(2);
      expect(errors.filter((e) => e.startsWith("2 main:"))).toEqual(["2 main:5 button1_Click()"]);
    } finally {
      vm.dispose();
    }
  });

  test("a new field needs a restart; a compile error keeps the old handler", async () => {
    const { vm, click } = await running();
    try {
      const field = FORM.replace("_clicks = (_clicks || 0) + 1", "_count = 1");
      const plan = planSwap(FORM, field, "Form1");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      const refused = await vm.hotSwap(runnable(plan.source), "Form1");
      expect(refused).toMatchObject({ status: "restart-required", reason: "fields-changed" });
      const broken = FORM.replace('"hello %(_clicks)")', '"hello %(_clicks)"');
      const brokenPlan = planSwap(FORM, broken, "Form1");
      if (brokenPlan.kind !== "swap") throw new Error(brokenPlan.kind);
      expect(await vm.hotSwap(runnable(brokenPlan.source), "Form1")).toMatchObject({
        status: "compile-error",
        // Wren reports the missing ")" where it meets the handler's "}".
        line: 6,
      });
      expect((await click()).text).toBe("hello 1\n");
    } finally {
      vm.dispose();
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
      const plan = planSwap(FORM, code, "Form1");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      expect(await vm.hotSwap(runnable(plan.source), "Form1")).toEqual({ status: "ok" });
      const raise = 'System.print(WrenchForms_.byId_("f_1").raise_("button1_DblClick", []))';
      out.length = 0;
      expect(await vm.interpret(raise, { library: true })).toBe(0);
      expect(out.join("")).toBe("null\n"); // the old table does not know it
      const table = [...handlers, { method: "button1_DblClick", arity: 0 }];
      const source = formBaseSource({
        id: "f_1",
        name: "Form1",
        handlers: table,
        objects: CONTROLS,
      });
      expect(await vm.hotSwap(source, formBaseName("Form1"), { library: true })).toEqual({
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
        await vm.interpret('System.print(Fiber.new { WrenchForms_.byId_("f_1").button1 }.try())', {
          library: true,
        }),
      ).toBe(0);
      expect(out.join("")).not.toContain("does not implement");
    } finally {
      vm.dispose();
    }
  });

  test("a form with a constructor: its copies run the swapped handler, with their fields", async () => {
    const out: string[] = [];
    let copies = 0;
    const base = lifecycle();
    const vm = await createVM({
      thread: "worker",
      stdlib: true,
      library: `${preludeSource(FORMS)}\n${formBasesSource(FORMS)}`,
      methods: {
        ...base.methods,
        "wrench.newInstance": () => JSON.stringify(`f_1~${++copies}`),
      },
      hosts: base.hosts,
      write: (text) => out.push(text),
    });
    const WITH_NEW = `import "gui/form" for Form
class Form1 is Form {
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
      expect(await vm.interpret('var copy = Form1.new("Ada")\ncopy.load()')).toBe(0);
      const click = async () => {
        out.length = 0;
        await vm.interpret(
          eventSource("f_1~1", { method: "button1_Click", arity: 0 }, { type: "Click" }),
          { library: true },
        );
        return out.join("");
      };
      expect(await click()).toBe("hello Ada\n");
      const code = WITH_NEW.replace('"hello %(_name)"', '"goodbye %(_name)"');
      const plan = planSwap(WITH_NEW, code, "Form1");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      expect(await vm.hotSwap(runnable(plan.source), "Form1")).toEqual({ status: "ok" });
      expect(await click()).toBe("goodbye Ada\n");
    } finally {
      vm.dispose();
    }
  });

  test("two forms: an edit swaps only its own form's class, in its own lines", async () => {
    const out: string[] = [];
    const errors: { line: number; message: string }[] = [];
    const TWO = [
      ...FORMS,
      {
        id: "f_2",
        name: "Form2",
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
    const FORM2 = `import "gui/form" for Form
class Form2 is Form {
  button2_Click() {
    System.print("two")
  }
}
`;
    try {
      // The project's one text: Form1 at lines 1-8, Form2 at 9-14.
      expect(await vm.interpret(runnable(FORM) + runnable(FORM2, "Form2"))).toBe(0);
      const click2 = [{ method: "button2_Click", arity: 0 }];
      expect(
        await vm.interpret(
          bootSource([
            { id: "f_1", name: "Form1", userConstructor: false, handlers: [], objects: CONTROLS },
            {
              id: "f_2",
              name: "Form2",
              userConstructor: false,
              handlers: click2,
              objects: TWO[1]!.controls,
            },
          ]),
          { library: true },
        ),
      ).toBe(0);
      const edited = FORM2.replace('System.print("two")', 'Fiber.abort("broken two")');
      const plan = planSwap(FORM2, edited, "Form2");
      if (plan.kind !== "swap") throw new Error(plan.kind);
      // runtime.ts compiles a swap past the project's text: here, line 100.
      const start = 100;
      expect(
        await vm.hotSwap("\n".repeat(start - 1) + runnable(plan.source, "Form2"), "Form2"),
      ).toEqual({
        status: "ok",
      });
      expect(
        await vm.interpret(
          eventSource(
            "f_2",
            { method: "button2_Click", arity: 0, sender: null },
            { type: "Click" },
          ),
          { library: true },
        ),
      ).toBe(2);
      // Form2's line 4, in the swap's own range — never Form1's line 4.
      expect(errors[0]).toEqual({ line: start + 3, message: "button2_Click()" });
    } finally {
      vm.dispose();
    }
  });
});
