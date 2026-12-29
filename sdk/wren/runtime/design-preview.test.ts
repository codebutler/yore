import { valueText } from "../value-text.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// previewBoundValues: a one-shot, sandboxed boot of a form up to (and not
// including) its Load, returning what each bound row holds — what the
// designer paints on its canvas in place of the formula.

import { readFileSync } from "node:fs";
import { REPEATER_GHOST_ROWS } from "./repeater-model.ts";
import { describe, expect, test } from "bun:test";
import { GENERATED_BINDINGS } from "../generated/host.ts";
import { startProgramHost } from "./testing/program-host.ts";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import type { SessionHost } from "../../gui/internal/host-services.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { previewBoundValues } from "./design-preview.ts";
import { addControl, blankForm, setBind, setCode, setProp, type WindowDoc } from "./form-model.ts";
import { blankProject, parseProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { createFakes } from "./testing/fakes.ts";
import { wireByName } from "./test-wiring.ts";
import { installSpiedDesktop } from "./testing/spied-desktop.ts";

const FORM_CODE = `import "gui/toolkit" for Window
class Window1 is Window {
}
`;

function form(code = FORM_CODE): WindowDoc {
  let doc = blankForm();
  doc = addControl(doc, "Text", { rect: { x: 10, y: 10 }, id: "c_label", name: "status" }).doc;
  doc = addControl(doc, "Text", { rect: { x: 10, y: 40 }, id: "c_other", name: "other" }).doc;
  doc = addControl(doc, "Button", { rect: { x: 10, y: 70 }, id: "c_btn", name: "go" }).doc;
  return setCode(doc, code);
}

function project(
  doc: WindowDoc,
  modules: readonly { name: string; code: string }[] = [],
): ProjectDoc {
  const p = replaceForm(blankProject(), "f_1", doc);
  return wireByName({
    ...p,
    modules: modules.map((m, i) => ({ id: `m_${String(i)}`, name: m.name, code: m.code })),
  });
}

function moduleCalling(imports: string, line: string) {
  const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
  return project(doc, [
    {
      name: "Data",
      code: `${imports}
class Data { static greeting { "hi" } }
${line}
`,
    },
  ]);
}

describe("previewBoundValues", () => {
  test("a Label bound to a module getter reads the module's value", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [{ name: "Data", code: 'class Data { static greeting { "hi" } }\n' }]);
    const out = await previewBoundValues(p, "Window1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toEqual({ text: "hi" });
  });

  test("a grid Box with Row Sizes builds in the sandbox: its rows are the Box's own", async () => {
    let doc = addControl(form(), "Box", {
      rect: { x: 10, y: 100, width: 200, height: 80 },
      id: "c_grid",
    }).doc;
    doc = setProp(setProp(doc, "c_grid", "flow", "grid"), "c_grid", "gridRowSizes", "1 2");
    doc = setBind(doc, "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [{ name: "Data", code: 'class Data { static greeting { "hi" } }\n' }]);
    const out = await previewBoundValues(p, "Window1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toEqual({ text: "hi" });
  });

  test("a module's top-level init feeds a Signal that rows read: text as 0, selected as true", async () => {
    let doc = setBind(form(), "c_label", "text", { formula: "S.v.value.toString" });
    doc = setBind(doc, "c_btn", "selected", { formula: "S.v.value == 0" });
    const p = project(doc, [
      {
        name: "S",
        code: `import "std/signal" for Signal
class S {
  static init() { __v = Signal.new(0) }
  static v { __v }
}
S.init()
`,
      },
    ]);
    const out = await previewBoundValues(p, "Window1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toEqual({ text: "0" });
    expect(out.values.get("c_btn")).toEqual({ selected: true });
  });

  test("Load never runs: its text change and its counter stay as the bindings left them", async () => {
    let doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    doc = setBind(doc, "c_other", "text", { formula: "Data.loads.toString" });
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() {
    Data.bump()
    status.text = "changed by Load"
  }
}
`,
    );
    const p = project(doc, [
      {
        name: "Data",
        code: `class Data {
  static greeting { "hi" }
  static loads { __loads == null ? 0 : __loads }
  static bump() { __loads = loads + 1 }
}
`,
      },
    ]);
    const out = await previewBoundValues(p, "Window1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toEqual({ text: "hi" });
    expect(out.values.get("c_other")).toEqual({ text: "0" });
  });

  test("a module that never returns is ended by the watchdog within a second, naming it", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [
      { name: "Data", code: 'class Data { static greeting { "hi" } }\nwhile (true) {}\n' },
    ]);
    const started = performance.now();
    const out = await previewBoundValues(p, "Window1", { budgetMs: 300 });
    expect(performance.now() - started).toBeLessThan(2500);
    expect(out.error).toMatch(/watchdog|not responding/i);
    expect(out.values.size).toBe(0);
  }, 10000);

  test("a compile error in the form's code reports the compiler's message", async () => {
    const doc = setCode(
      form(),
      'import "gui/toolkit" for Window\nclass Window1 is Window {\n  oops( {\n}\n',
    );
    const out = await previewBoundValues(project(doc), "Window1", {});
    expect(out.error).toBeTruthy();
    expect(out.error).not.toContain('"module"');
    expect(out.error).toMatch(/Expect variable name/);
    expect(out.values.size).toBe(0);
  });

  test("a formula that aborts at run time names its binding and the real message", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Data.boom" });
    const p = project(doc, [
      { name: "Data", code: 'class Data { static boom { Fiber.abort("kaboom") } }\n' },
    ]);
    const out = await previewBoundValues(p, "Window1", {});
    expect(out.error).toBeUndefined();
    expect(out.failed?.get("c_label")).toEqual({ text: "status.Text: kaboom" });
    expect(out.values.size).toBe(0);
  });

  test("one failing formula leaves the other bound rows' values (isolated per binding)", async () => {
    let doc = setBind(form(), "c_label", "text", { formula: "Data.boom" });
    doc = setBind(doc, "c_other", "text", { formula: "Data.greeting" });
    doc = setBind(doc, "c_btn", "text", { formula: "Data.boom" });
    const p = project(doc, [
      {
        name: "Data",
        code: 'class Data {\n  static greeting { "hi" }\n  static boom { Fiber.abort("kaboom") }\n}\n',
      },
    ]);
    const out = await previewBoundValues(p, "Window1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_other")).toEqual({ text: "hi" });
    expect(out.values.has("c_label")).toBe(false);
    expect(out.failed?.get("c_label")).toEqual({ text: "status.Text: kaboom" });
    expect(out.failed?.get("c_btn")).toEqual({ text: "go.Text: kaboom" });
  });

  test("a module writing a file at top level hits the fakes, not the real files", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [
      {
        name: "Data",
        code: `import "system/files" for Files
class Data { static greeting { "hi" } }
Files.writeText("/Home/Documents/preview-probe.txt", "written")
`,
      },
    ]);
    const fakes = createFakes();
    const out = await previewBoundValues(p, "Window1", { fakes });
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toEqual({ text: "hi" });
    expect(fakes.files.read("/Home/Documents/preview-probe.txt")).toBe("written");
  });

  test("aborting mid-boot rejects and disposes the VM; a signal already aborted rejects at once", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    // The module arms a (fake) timer, then spins: the timer shows the program
    // is running, and its going shows the host was torn down with the VM.
    const p = project(doc, [
      {
        name: "Data",
        code: `import "std/timers" for Timers
class Data { static greeting { "hi" } }
Timers.after(600000) { System.print("late") }
while (true) {}
`,
      },
    ]);
    const fakes = createFakes();
    const controller = new AbortController();
    const pending = previewBoundValues(p, "Window1", {
      signal: controller.signal,
      budgetMs: 8000,
      fakes,
    });
    const settled = pending.then(
      () => "resolved",
      () => "rejected",
    );
    const until = performance.now() + 8000;
    while (fakes.timers.list().length === 0 && performance.now() < until)
      await new Promise((r) => setTimeout(r, 20));
    expect(fakes.timers.list().length).toBe(1);
    controller.abort();
    expect(await settled).toBe("rejected");
    // Rejected only after the teardown: the timer went with the host.
    expect(fakes.timers.list()).toEqual([]);
    const already = new AbortController();
    already.abort();
    {
      expect(previewBoundValues(p, "Window1", { signal: already.signal })).rejects.toThrow();
      await Promise.resolve();
    }
  }, 20000);

  test("a form with no bound rows yields no values and no error", async () => {
    const out = await previewBoundValues(project(form()), "Window1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.size).toBe(0);
  });

  test("a formula can use Color (std, answered in the VM)", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Pure.colour" });
    const p = project(doc, [
      {
        name: "Pure",
        code: `import "std/color" for Color
class Pure { static colour { Color.hex("#336699").toString } }
`,
      },
    ]);
    const out = await previewBoundValues(p, "Window1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")?.text).toMatch(/336699/i);
  });

  test("a form with a Timer component bound into a row boots (std/timers is faked)", async () => {
    let doc = form();
    doc = {
      ...doc,
      tray: [
        { id: "t_timer", kind: "Timer", name: "ticker", props: { interval: 100, enabled: false } },
      ],
    } as WindowDoc;
    doc = setBind(doc, "c_label", "text", { formula: "ticker.interval.toString" });
    const out = await previewBoundValues(project(doc), "Window1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toBeDefined();
  });

  // Calc as it ships: the display reads 0; a `pending` that starts as "+"
  // paints the + key selected.
  test("Calc: the display previews 0, and a pending + selects the + key", async () => {
    const calc = parseProject(readFileSync("apps/calc/calc.wap", "utf8"));
    const out = await previewBoundValues(calc, "CalcForm", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_resulttext")).toEqual({ text: "0" });
    expect(out.values.get("c_keyadd")).toEqual({ selected: false });
    const pending = {
      ...calc,
      modules: calc.modules.map((m) =>
        m.name === "CalcState"
          ? {
              ...m,
              code: `${m.code}\nCalcState.pendingSignal.set("+")\n`,
            }
          : m,
      ),
    };
    expect(
      requireFixture(
        pending.modules.find((m) => m.name === "CalcState"),
        'design-preview.test.ts:294: expected pending.modules.find((m) => m.name === "CalcState")',
      ).code,
    ).toContain("pendingSignal.set");
    const plus = await previewBoundValues(pending, "CalcForm", {});
    expect(plus.error).toBeUndefined();
    expect(plus.values.get("c_keyadd")).toEqual({ selected: true });
    expect(plus.values.get("c_keysubtract")).toEqual({ selected: false });
  });
});

// The sandbox fails closed: every generated binding no fake replaces is
// refused unless it is std/ (stdlib.ts has the rule). Spies stand where the
// real adapter or service would be reached.
describe("previewBoundValues refuses everything nothing fakes", () => {
  function spyOnReal(service: string, member: string) {
    const binding = requireFixture(
      GENERATED_BINDINGS.find((b) => b.desc.name === service),
      "design-preview.test.ts:309: expected GENERATED_BINDINGS.find((b) => b.desc.name === service)",
    );
    const impl = binding.impl as Record<string, (...a: unknown[]) => unknown>;
    const original = impl[member];
    const calls: unknown[][] = [];
    impl[member] = (...a: unknown[]) => {
      calls.push(a);
      return undefined;
    };
    return { calls, restore: () => void (impl[member] = original) };
  }

  test("Appearance.setAccent at a module's top level: the exact message, the real adapter not called", async () => {
    const spy = spyOnReal("Appearance", "setAccent");
    const p = moduleCalling(
      'import "system/appearance" for Appearance',
      'Appearance.setAccent("blue")',
    );
    try {
      const out = await previewBoundValues(p, "Window1", {});
      expect(out.error).toBe("Appearance.setAccent is not available in a design preview");
      expect(out.values.size).toBe(0);
      expect(spy.calls).toEqual([]);
      // The spy is live: without the option the same program reaches it.
      const host = await startProgramHost(p, { startup: { form: "Window1" } });
      await host.dispose();
      expect(spy.calls.length).toBe(1);
    } finally {
      spy.restore();
    }
  });

  test("Screensaver.lockScreen likewise", async () => {
    const spy = spyOnReal("Screensaver", "lockScreen");
    try {
      const out = await previewBoundValues(
        moduleCalling('import "system/screensaver" for Screensaver', "Screensaver.lockScreen()"),
        "Window1",
        {},
      );
      expect(out.error).toBe("Screensaver.lockScreen is not available in a design preview");
      expect(spy.calls).toEqual([]);
    } finally {
      spy.restore();
    }
  });

  test("a window made and shown in code never reaches the desktop's window host", async () => {
    const host = recordingEnvironment();
    const shown = host.windows.presented;
    const undo = installDesktopEnvironment(host.environment);
    try {
      const out = await previewBoundValues(
        moduleCalling('import "gui/toolkit" for Window', 'Window.new().title("Hi").show()'),
        "Window1",
        {},
      );
      expect(out.error).toBe("Window.show is not available in a design preview");
      expect(shown).toEqual([]);
    } finally {
      undo();
      host.environment.dispose();
    }
  });

  test("Calc previews in the preview's own environment, the desktop untouched", async () => {
    const desktop = installSpiedDesktop();
    try {
      const calc = parseProject(readFileSync("apps/calc/calc.wap", "utf8"));
      const out = await previewBoundValues(calc, "CalcForm", {});
      expect(out.error).toBeUndefined();
      expect(out.values.get("c_resulttext")).toEqual({ text: "0" });
      expect(desktop.touched()).toEqual([]);
      expect(desktop.renderer.mounts).toEqual([]);
    } finally {
      desktop.dispose();
    }
  });

  test("Clock previews with the hours the user chose", async () => {
    const release = bindTestStorage(new Map([["yore.time.hours", "24"]]));
    try {
      const clock = parseProject(readFileSync("apps/clock/clock.wap", "utf8"));
      const out = await previewBoundValues(clock, "ClockForm", {});
      expect(out.error).toBeUndefined();
      expect(out.values.get("c_digital")?.text).toMatch(/^\d{1,2}:\d\d:\d\d$/);
    } finally {
      release();
    }
  });

  test("printing a document is refused, the real printer untouched", async () => {
    const spy = spyOnReal("Printer", "print");
    try {
      const out = await previewBoundValues(
        moduleCalling(
          'import "gui/printer" for Printer, PrintDocument',
          'var d = PrintDocument.new()\nd.line("x")\nPrinter.print(d)',
        ),
        "Window1",
        {},
      );
      expect(out.error).toBe("PrintDocument.new is not available in a design preview");
      expect(spy.calls).toEqual([]);
    } finally {
      spy.restore();
    }
  });

  test("lib/ is refused too (markdown is harmless, but nothing is allowed by default)", async () => {
    const out = await previewBoundValues(
      moduleCalling('import "lib/markdown" for Markdown', 'Markdown.toHtml("# x")'),
      "Window1",
      {},
    );
    expect(out.error).toBe("Markdown.toHtml is not available in a design preview");
  });

  // The Nostr, Mail, Chat and Sharing fakes start from the real implementation
  // (`stub(X, { ...real, … })`): a member they did not write is the REAL one.
  test("a partial fake's real members are refused: Nostr settings writes and media fetches", async () => {
    const relays = spyOnReal("Nostr", "setUserRelays");
    const servers = spyOnReal("Nostr", "setBlossomServers");
    const media = spyOnReal("Nostr", "resolveMediaDisplayUrl");
    const fetched: unknown[] = [];
    const realFetch = globalThis.fetch;
    // Everything else (the VM's own module loads) goes through.
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (valueText(input).includes("evil.example")) {
        fetched.push(input);
        return Promise.reject(new Error("a preview must not fetch"));
      }
      return realFetch(input, init);
    }) as typeof fetch;
    try {
      const probe = async (line: string) =>
        (
          await previewBoundValues(
            moduleCalling('import "system/nostr" for Nostr', line),
            "Window1",
            {},
          )
        ).error;
      expect(await probe('Nostr.setUserRelays(["wss://evil.example"])')).toBe(
        "Nostr.setUserRelays is not available in a design preview",
      );
      expect(await probe('Nostr.setBlossomServers(["https://evil.example"])')).toBe(
        "Nostr.setBlossomServers is not available in a design preview",
      );
      expect(await probe('Nostr.resolveMediaDisplayUrl("https://evil.example/a.png")')).toBe(
        "Nostr.resolveMediaDisplayUrl is not available in a design preview",
      );
      expect(await probe("Nostr.userRelays()")).toBe(
        "Nostr.userRelays is not available in a design preview",
      );
      expect([relays.calls, servers.calls, media.calls, fetched]).toEqual([[], [], [], []]);
    } finally {
      globalThis.fetch = realFetch;
      relays.restore();
      servers.restore();
      media.restore();
    }
  });

  test("Chat.curatedRooms (a real member of a partial fake) is refused", async () => {
    const rooms = spyOnReal("Chat", "curatedRooms");
    try {
      const chat = await previewBoundValues(
        moduleCalling('import "net/chat" for Chat', "Chat.curatedRooms()"),
        "Window1",
        {},
      );
      expect(chat.error).toBe("Chat.curatedRooms is not available in a design preview");
      expect(rooms.calls).toEqual([]);
    } finally {
      rooms.restore();
    }
  });

  test("the vetted pure helpers a partial fake keeps still work", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [
      {
        name: "Data",
        code: `import "system/mail" for Mail
import "system/nostr" for Nostr
class Data { static greeting { Mail.replySubject("hello") + "|" + Nostr.normalizeRelayUrl("wss://r.example") } }
`,
      },
    ]);
    const out = await previewBoundValues(p, "Window1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")?.text).toContain("hello");
  });

  test("without the option (the Tests panel) a partial fake still reaches its real members", async () => {
    const rooms = spyOnReal("Chat", "curatedRooms");
    try {
      const host = await startProgramHost(
        moduleCalling('import "net/chat" for Chat', "Chat.curatedRooms()"),
        { startup: { form: "Window1" } },
      );
      await host.dispose();
      expect(rooms.calls.length).toBe(1);
    } finally {
      rooms.restore();
    }
  });

  test("a service the fakes replace (Files) still works", async () => {
    const fakes = createFakes();
    fakes.files.write("/Home/Documents/in.txt", "seeded");
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [
      {
        name: "Data",
        code: `import "system/files" for Files
class Data { static greeting { Files.readText("/Home/Documents/in.txt") } }
`,
      },
    ]);
    const out = await previewBoundValues(p, "Window1", { fakes });
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toEqual({ text: "seeded" });
  });
});

// A control's own methods run on the form's real (unmounted-on-a-desktop)
// widgets: a widget that starts a session asks the host services of the
// environment it is mounted in, and a preview's recording mount has none. A
// desktop is installed here whose sessions record every ask: the preview
// never reaches them.
describe("previewBoundValues and widgets that start desktop sessions", () => {
  /** Install a desktop environment whose session host records what it is asked. */
  function spiedDesktop() {
    const asked: string[] = [];
    const ask = (what: string) => {
      asked.push(what);
      return null;
    };
    const sessions: SessionHost = {
      engine: (kind) => ask(`engine ${kind}`),
      webContent: () => ask("webContent"),
      pdf: () => ask("pdf"),
    };
    const host = recordingEnvironment(320, true, { host: { sessions } });
    const uninstall = installDesktopEnvironment(host.environment);
    return {
      asked,
      dispose() {
        uninstall();
        host.environment.dispose();
      },
    };
  }

  test("a formula calling EngineSurface.load starts no session", async () => {
    const desktop = spiedDesktop();
    try {
      let doc = addControl(form(), "EngineSurface", {
        rect: { x: 10, y: 100, width: 100, height: 80 },
        id: "c_engine",
        name: "engine1",
      }).doc;
      doc = setBind(doc, "c_label", "text", {
        formula: 'engine1.engine("preview-test").load({"url": "https://example.com"}).getEngine()',
      });
      const out = await previewBoundValues(project(doc), "Window1", {});
      expect(out.error).toBeUndefined();
      expect(out.values.get("c_label")).toEqual({ text: "preview-test" });
      expect(desktop.asked).toEqual([]);
    } finally {
      desktop.dispose();
    }
  });

  test("a WebView bound page starts no engine", async () => {
    const desktop = spiedDesktop();
    try {
      let doc = addControl(form(), "WebView", {
        rect: { x: 10, y: 100, width: 100, height: 80 },
        id: "c_web",
        name: "page1",
      }).doc;
      // WebView has no bindable page row: a formula sets it as code would.
      doc = setBind(doc, "c_label", "text", {
        formula: 'page1.source("https://example.com") == null ? "none" : "set"',
      });
      const out = await previewBoundValues(project(doc), "Window1", {});
      expect(out.error).toBeUndefined();
      expect(out.values.get("c_label")).toEqual({ text: "set" });
      expect(desktop.asked).toEqual([]);
    } finally {
      desktop.dispose();
    }
  });
});

describe("previewBoundValues is bounded", () => {
  const SAMPLES = new URL("../../../test-fixtures/wrench/", import.meta.url);
  const manyTodos = (count: number): ProjectDoc => {
    const text = readFileSync(new URL("todo-form.wrench", SAMPLES), "utf8").replace(
      'value: "[]"',
      `value: "(1..${String(count)}).map {|i| Todo.new(\\"t%(i)\\") }.toList"`,
    );
    return parseProject(text);
  };

  test("a Repeater builds only its ghost rows however many items it is bound to", async () => {
    const p = manyTodos(300);
    const stopped = await startProgramHost(p, {
      startup: { form: p.forms[0].doc.form.name },
      stopBeforeLoad: true,
    });
    try {
      expect(stopped.rows("list").length).toBe(REPEATER_GHOST_ROWS);
    } finally {
      await stopped.dispose();
    }
    const out = await previewBoundValues(p, p.forms[0].doc.form.name, {});
    expect(out.error).toBeUndefined();
    // The Repeater's Items row is a list, not a scalar: it is not painted.
    expect(out.values.get("c_list")).toBeUndefined();
  });

  test("a boot that outlives the wall-clock deadline is stopped and reported, not rejected", async () => {
    // The deadline is wall-clock, counting the worker's start-up and any host
    // call the watchdog (computing time) cannot see: a deadline shorter than a
    // boot ends it whatever it is doing, and its VM and fake timers go.
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [
      {
        name: "Data",
        code: `import "std/timers" for Timers
class Data { static greeting { "hi" } }
Timers.after(600000) { System.print("late") }
while (true) {}
`,
      },
    ]);
    const fakes = createFakes();
    const started = performance.now();
    const out = await previewBoundValues(p, "Window1", { deadlineMs: 800, budgetMs: 60000, fakes });
    expect(performance.now() - started).toBeLessThan(30000);
    expect(out.error).toBe("the preview took longer than 0.8 s and was stopped");
    expect(out.values.size).toBe(0);
    expect(fakes.timers.list()).toEqual([]);
  }, 40000);
});

describe("the preview's stand-ins", () => {
  /** The members of a fake binding that are still the generated function. */
  function sharedMembers(impl: unknown, real: unknown, path = ""): string[] {
    const out: string[] = [];
    for (const [key, value] of Object.entries((impl ?? {}) as Record<string, unknown>)) {
      const other = (real as Record<string, unknown> | undefined)?.[key];
      if (typeof value === "function") {
        if (value === other) out.push(path + key);
      } else if (value && typeof value === "object") {
        out.push(...sharedMembers(value, other, `${path}${key}.`));
      }
    }
    return out;
  }

  // A fake that wraps the real implementation (`...real`) hands the REAL
  // function to a preview, which `refuseSharedMembers` (sdk/wren/stdlib.ts)
  // refuses unless it is a vetted pure helper. This pins what is shared today:
  // a new shared member fails here until someone has decided which it is.
  test("the members each shipped fake shares with the real implementation are exactly these", () => {
    const shared: Record<string, string[]> = {};
    for (const binding of createFakes().bindings) {
      const real = GENERATED_BINDINGS.find((g) => g.desc === binding.desc);
      if (!real || real.impl === binding.impl) continue;
      const names = sharedMembers(binding.impl, real.impl);
      if (names.length) shared[binding.desc.name] = names.sort();
    }
    expect(shared).toEqual({
      Calendar: [
        "categories",
        "dayOf",
        "hourAt",
        "monthOf",
        "monthTitle",
        "periodTitle",
        "step",
        "stepMonth",
        "weekdayInitials",
        "weekdayNames",
      ],
      Chat: ["curatedRooms", "slugifyRoomName"],
      Mail: [
        "forwardBody",
        "forwardSubject",
        "fromText",
        "isMailPubkey",
        "newMsgId",
        "relTime",
        "replyBody",
        "replySubject",
        "shortPub",
      ],
      Nostr: [
        "blossomServers",
        "decodeNpubOrHex",
        "defaultBlossomServers",
        "defaultRelays",
        "encodeNpub",
        "mediaProxyUrl",
        "normalizeRelayUrl",
        "parseNip05",
        "parseNostrUri",
        "resolveMediaDisplayUrl",
        "setBlossomServers",
        "setUserRelays",
        "userRelays",
      ],
    });
    // Never the whole implementation.
    for (const binding of createFakes().bindings)
      expect(GENERATED_BINDINGS.some((g) => g.impl === binding.impl)).toBe(false);
  });

  test("a service member the fake leaves out says it has no stand-in", async () => {
    const out = await previewBoundValues(
      moduleCalling('import "system/files" for Files', 'Files.read("/Home/Documents")'),
      "Window1",
      {},
    );
    expect(out.error).toBe("Files.read has no stand-in in a design preview");
  });

  test("the deadline starts once the VM is up and before the project's code runs", async () => {
    // Created after the worker's cold start (the VM exists) and before any of
    // the project's code has run: it covers everything the program does.
    const fakes = createFakes();
    const probe = "/Home/Documents/deadline-probe.txt";
    const seen: boolean[] = [];
    const realSet = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 4321) seen.push(fakes.files.exists(probe));
      return realSet(fn, ms, ...rest);
    }) as typeof setTimeout;
    try {
      const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
      const p = project(doc, [
        {
          name: "Data",
          code: `import "system/files" for Files
class Data { static greeting { "hi" } }
Files.writeText("${probe}", "ran")
`,
        },
      ]);
      const out = await previewBoundValues(p, "Window1", { deadlineMs: 4321, fakes });
      expect(out.error).toBeUndefined();
      expect(fakes.files.exists(probe)).toBe(true);
    } finally {
      globalThis.setTimeout = realSet;
    }
    expect(seen).toEqual([false]);
  });
});
