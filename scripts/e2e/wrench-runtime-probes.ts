import { required as requirePresent } from "../../sdk/std/testing/required.ts";
import {
  codeOnlyProject,
  documentProject,
  addModule,
  setModuleCode,
} from "/sdk/wren/runtime/project-model.ts";
import { startRun } from "/sdk/wren/runtime/runtime.ts";
import { editAndContinue } from "/sdk/wren/runtime/edit-continue.ts";
import { addForm, blankProject, replaceForm } from "/sdk/wren/runtime/project-model.ts";
import { addControl, setCode } from "/sdk/wren/runtime/form-model.ts";
import { wireByName } from "/sdk/wren/runtime/test-wiring.ts";
import { closeWindow } from "/sdk/system/windows.ts";
import { appWindows } from "/sdk/system/apps.ts";

async function waitForMountedWindow(run: ReturnType<typeof startRun>, extraReady = () => true) {
  while (
    (!run.windows().some((win) => win.lifecycle === "mounted") || !extraReady()) &&
    run.state() !== "ended"
  ) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

export async function coldVerbProbe() {
  const added = addModule(documentProject(), "m_verbs");
  const project = setModuleCode(
    added.project,
    "m_verbs",
    'class Verbs { static ping(args) { "pong" } }',
  );
  const log: string[] = [];
  const run = startRun(
    project,
    {
      output: (entry) => log.push(`output: ${entry.text}`),
      print: (entry) => log.push(`print: ${entry.text}`),
      state: (s) => log.push(`state: ${s}`),
      diagnostics: (d) => {
        if (d.length) log.push(`diagnostics: ${JSON.stringify(d)}`);
      },
      showCode: () => {},
      code: (unit) =>
        project.forms.find((f) => f.id === unit)?.doc.code ??
        project.modules.find((m) => m.id === unit)?.code ??
        "",
      projectName: () => "Cold document verb",
    },
    {
      app: "wrench",
      mode: "app",
      title: "Cold document verb",
      path: "/Home/Cold.wrench",
      placeKey: "cold-verb",
    },
  );
  (globalThis as unknown as { __step56: unknown }).__step56 = { run, log };
  const answer = await run.callVerb("ping", {});
  const atAnswer = { answer, state: run.state(), windows: run.windows().length, log: [...log] };
  await new Promise((r) => setTimeout(r, 1500));
  return { atAnswer, after: { state: run.state(), windows: run.windows().length, log } };
}

export async function doubleCloseProbe() {
  let project = blankProject();
  project = replaceForm(
    project,
    "f_1",
    setCode(
      project.forms[0].doc,
      `import "gui/toolkit" for Window
import "std/time" for Time
class Window1 is Window {
  Window_Unload() {
    System.print("unload entered")
    Time.sleep(500)
    System.print("unload left")
  }
}`,
    ),
  );
  project = wireByName(project);
  const log: string[] = [];
  const run = startRun(
    project,
    {
      output: (entry) => log.push(`output: ${entry.text}`),
      print: (entry) => log.push(entry.text),
      state: (s) => log.push(`state: ${s}`),
      diagnostics: () => {},
      showCode: () => {},
      code: (unit) => project.forms.find((f) => f.id === unit)?.doc.code ?? "",
      projectName: () => "Double close",
    },
    {
      app: "wrench",
      mode: "app",
      title: "Double close",
      path: "/Home/Double.wrench",
      placeKey: "double-close",
    },
  );
  (globalThis as unknown as { __step56: unknown }).__step56 = { run, log };
  await waitForMountedWindow(run);
  const win = requirePresent(
    run.windows()[0],
    `doubleCloseProbe: no window opened (state=${run.state()}, log=${JSON.stringify(log)})`,
  );
  const first = closeWindow(win);
  await new Promise((r) => setTimeout(r, 50));
  const second = closeWindow(win);
  await Promise.allSettled([first, second]);
  const afterClosePolicy = run.state();
  // Policy resolves before the host's dismissal effect finishes. Run lifetime
  // ends at teardown; keep the same bounded wait and retain both receipts.
  for (let n = 0; n < 20 && run.state() !== "ended"; n++)
    await new Promise((r) => setTimeout(r, 200));
  return { log, afterClosePolicy, state: run.state() };
}

export async function computingApplySetup() {
  let project = blankProject();
  project = replaceForm(
    project,
    "f_1",
    setCode(
      project.forms[0].doc,
      `import "gui/toolkit" for Window
import "std/time" for Time
class Window1 is Window {
  button1_Click() {
    System.print("computing")
    var start = Time.now()
    while (Time.now() - start < 2000) {}
    System.print("old")
  }
}`,
    ),
  );
  project = replaceForm(project, "f_1", {
    ...project.forms[0].doc,
    controls: [
      {
        id: "c_1",
        type: "Button",
        name: "button1",
        x: 10,
        y: 10,
        width: 100,
        height: 30,
        tabIndex: 0,
        props: {},
      },
    ],
  });
  project = wireByName(project);
  const log: string[] = [];
  let edited = project.forms[0].doc.code;
  const run = startRun(
    project,
    {
      output: (entry) => log.push(`output: ${entry.text}`),
      print: (entry) => log.push(entry.text),
      state: (s) => log.push(`state: ${s}`),
      diagnostics: () => {},
      showCode: () => {},
      code: () => edited,
      projectName: () => "Computing apply",
    },
    {
      app: "wrench",
      mode: "ide",
      title: "Computing apply",
      path: "/Home/Apply.wrench",
      placeKey: "computing-apply",
      editAndContinue,
    },
  );
  const probe = {
    run,
    log,
    project,
    edit: (message: string) => {
      edited = edited.replace(
        /System\.print\("(?:old|first|latest)"\)/,
        `System.print("${message}")`,
      );
    },
    applied: () => run.appliedCode().get("f_1"),
  };
  (globalThis as unknown as { __step56: unknown }).__step56 = probe;
  await waitForMountedWindow(run);
  return { state: run.state(), windows: run.windows().length, log };
}

export async function parkedApplySetup(breakpoint = false) {
  let project = blankProject();
  project = addForm(project, "f_2").project;
  const one = addControl(project.forms[0].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" });
  const two = addControl(project.forms[1].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_2" });
  project = replaceForm(
    project,
    "f_1",
    setCode(
      one.doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    Windows.Window2.showDialog()
    System.print("caller returned")
  }
}`,
    ),
  );
  project = replaceForm(
    project,
    "f_2",
    setCode(
      two.doc,
      `import "gui/toolkit" for Window
class Window2 is Window {
  button1_Click() {
    System.print("old")
    close()
  }
}`,
    ),
  );
  project = wireByName(project);
  const log: string[] = [];
  let edited = project.forms[1].doc.code;
  const run = startRun(
    project,
    {
      output: (entry) => log.push(`output: ${entry.text}`),
      print: (entry) => log.push(entry.text),
      state: (s) => log.push(`state: ${s}`),
      paused: (p) => log.push(`paused: ${p?.unit ?? "no"}:${String(p?.line ?? "")}`),
      diagnostics: () => {},
      showCode: () => {},
      code: (unit) =>
        unit === "f_2" ? edited : (project.forms.find((f) => f.id === unit)?.doc.code ?? ""),
      projectName: () => "Parked apply",
    },
    {
      app: "wrench",
      mode: "ide",
      title: "Parked apply",
      path: "/Home/Parked.wrench",
      placeKey: "parked-apply",
      editAndContinue,
    },
  );
  const probe = {
    run,
    log,
    project,
    edit: (message: string) => {
      edited = edited.replace(
        /System\.print\("(?:old|first|latest)"\)/,
        `System.print("${message}")`,
      );
    },
    applied: () => run.appliedCode().get("f_2"),
  };
  (globalThis as unknown as { __step56: unknown }).__step56 = probe;
  await waitForMountedWindow(run);
  if (breakpoint) run.debug.setBreakpoints(new Map([["f_2", [4]]]));
  return { state: run.state(), windows: run.windows().length, log };
}

export async function closeErrorProbe(mode: "app" | "ide" = "app") {
  let project = blankProject();
  project = replaceForm(
    project,
    "f_1",
    setCode(
      project.forms[0].doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  formUnload() { null.unloadBoom() }
}`,
    ),
  );
  project = replaceForm(project, "f_1", {
    ...project.forms[0].doc,
    form: { ...project.forms[0].doc.form, handlers: { Unload: "formUnload" } },
  });
  const log: string[] = [];
  const run = startRun(
    project,
    {
      output: (entry) => log.push(`output: ${entry.text}`),
      print: (entry) => log.push(entry.text),
      state: (s) => log.push(`state: ${s}`),
      paused: (p) => log.push(`paused: ${p?.unit ?? "no"}:${String(p?.line ?? "")}`),
      diagnostics: () => {},
      showCode: () => {},
      code: (unit) => project.forms.find((f) => f.id === unit)?.doc.code ?? "",
      projectName: () => "Close error",
    },
    {
      app: "wrench",
      mode,
      title: "Close error",
      path: "/Home/CloseError.wrench",
      placeKey: "close-error",
    },
  );
  (globalThis as unknown as { __step56: unknown }).__step56 = {
    run,
    log,
    requestClose: () => closeWindow(requirePresent(run.windows()[0], "closeErrorProbe window")),
  };
  await waitForMountedWindow(run);
  void closeWindow(
    requirePresent(
      run.windows()[0],
      `closeErrorProbe: no window opened (state=${run.state()}, log=${JSON.stringify(log)})`,
    ),
  );
  for (let n = 0; n < 15 && !log.some((line) => line.includes("Runtime error in")); n++)
    await new Promise((r) => setTimeout(r, 200));
  return { log, state: run.state() };
}

export async function slowUnloadProbe() {
  let project = blankProject();
  project = replaceForm(
    project,
    "f_1",
    setCode(
      project.forms[0].doc,
      `import "gui/toolkit" for Window
import "std/time" for Time
class Window1 is Window {
  Window_Unload() { Time.sleep(2600) }
}`,
    ),
  );
  project = wireByName(project);
  const log: string[] = [];
  const run = startRun(
    project,
    {
      output: (entry) => log.push(entry.text),
      print: () => {},
      state: () => {},
      diagnostics: (items) => log.push(JSON.stringify(items)),
      showCode: () => {},
      code: (unit) => project.forms.find((f) => f.id === unit)?.doc.code ?? "",
      projectName: () => "Slow unload",
    },
    {
      app: "wrench",
      mode: "app",
      title: "Slow unload",
      path: "/Home/Slow.wrench",
      placeKey: "slow-unload",
    },
  );
  await waitForMountedWindow(run);
  if (run.windows().length === 0) return { during: run.state(), after: run.state(), log };
  void closeWindow(run.windows()[0]);
  await new Promise((r) => setTimeout(r, 2200));
  const during = run.state();
  for (let n = 0; n < 15 && run.state() !== "ended"; n++)
    await new Promise((r) => setTimeout(r, 200));
  return { during, after: run.state(), log };
}

export async function oneErrorSheetProbe() {
  let project = blankProject();
  project = replaceForm(
    project,
    "f_1",
    setCode(
      project.forms[0].doc,
      `import "gui/toolkit" for Window
import "std/timers" for Timers
class Window1 is Window {
  Window_Load() { Timers.every(100) { null.fail() } }
}`,
    ),
  );
  project = wireByName(project);
  const log: string[] = [];
  const states: string[] = [];
  const run = startRun(
    project,
    {
      output: (entry) => log.push(entry.text),
      print: () => {},
      state: (next) => states.push(next),
      diagnostics: () => {},
      showCode: () => {},
      code: (unit) => project.forms.find((f) => f.id === unit)?.doc.code ?? "",
      projectName: () => "Timer errors",
    },
    {
      app: "wrench",
      mode: "app",
      title: "Timer errors",
      path: "/Home/TimerErrors.wrench",
      placeKey: "timer-errors",
    },
  );
  for (let n = 0; n < 20 && log.filter((line) => line.includes("Runtime error in")).length < 2; n++)
    await new Promise((r) => setTimeout(r, 200));
  const errors = log.filter((line) => line.includes("Runtime error in"));
  const sheets = document.querySelectorAll(".yore-dialog").length;
  run.end();
  return { errors, sheets, log, states };
}

export async function closingSleepSetup() {
  let project = blankProject();
  project = addForm(project, "f_2").project;
  const one = addControl(project.forms[0].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" });
  project = replaceForm(
    project,
    "f_1",
    setCode(
      one.doc,
      `import "gui/toolkit" for Window
import "std/time" for Time
class Window1 is Window {
  button1_Click() {
    System.print("sleep started")
    Time.sleep(2000)
    Windows.Window2.show()
    System.print("opened two")
  }
}`,
    ),
  );
  project = replaceForm(
    project,
    "f_2",
    setCode(
      project.forms[1].doc,
      `import "gui/toolkit" for Window
class Window2 is Window {}`,
    ),
  );
  project = wireByName(project);
  const log: string[] = [];
  let settled = 0;
  const run = startRun(
    project,
    {
      output: (entry) => log.push(entry.text),
      print: (entry) => log.push(entry.text),
      state: () => {},
      settled: () => settled++,
      diagnostics: () => {},
      showCode: () => {},
      code: (unit) => project.forms.find((f) => f.id === unit)?.doc.code ?? "",
      projectName: () => "Close during sleep",
    },
    {
      app: "wrench",
      mode: "app",
      title: "Close during sleep",
      path: "/Home/CloseSleep.wrench",
      placeKey: "close-sleep",
    },
  );
  (globalThis as unknown as { __step56: unknown }).__step56 = {
    run,
    log,
    project,
    settled: () => settled,
    closeFirst: () =>
      closeWindow(
        requirePresent(
          run.windows().find((win) => win.getTitle() === "Window1"),
          'run.windows().find((win) => win.getTitle() === "Window1")',
        ),
      ),
  };
  await waitForMountedWindow(run, () => settled > 0);
  return { state: run.state(), settled };
}

export async function runawayCloseSetup() {
  let project = blankProject();
  const one = addControl(project.forms[0].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" });
  project = replaceForm(
    project,
    "f_1",
    setCode(
      one.doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    System.print("runaway started")
    while (true) {}
  }
}`,
    ),
  );
  project = wireByName(project);
  const log: string[] = [];
  const run = startRun(
    project,
    {
      output: (entry) => log.push(entry.text),
      print: (entry) => log.push(entry.text),
      state: () => {},
      diagnostics: () => {},
      showCode: () => {},
      code: (unit) => project.forms.find((f) => f.id === unit)?.doc.code ?? "",
      projectName: () => "Runaway close",
    },
    {
      app: "wrench",
      mode: "app",
      title: "Runaway close",
      path: "/Home/Runaway.wrench",
      placeKey: "runaway-close",
    },
  );
  (globalThis as unknown as { __step56: unknown }).__step56 = {
    run,
    log,
    project,
    closeFirst: () => closeWindow(requirePresent(run.windows()[0], "runawayCloseSetup window")),
  };
  await waitForMountedWindow(run);
  return { state: run.state() };
}

export async function idleClickSetup() {
  let project = blankProject();
  const one = addControl(project.forms[0].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" });
  project = replaceForm(
    project,
    "f_1",
    setCode(
      one.doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() { System.print("clicked") }
}`,
    ),
  );
  project = wireByName(project);
  const log: string[] = [];
  let settled = 0;
  const run = startRun(
    project,
    {
      output: (entry) => log.push(entry.text),
      print: (entry) => log.push(entry.text),
      state: () => {},
      settled: () => settled++,
      diagnostics: () => {},
      showCode: () => {},
      code: (unit) => project.forms.find((f) => f.id === unit)?.doc.code ?? "",
      projectName: () => "Idle click",
    },
    {
      app: "wrench",
      mode: "app",
      title: "Idle click",
      path: "/Home/Idle.wrench",
      placeKey: "idle-click",
    },
  );
  (globalThis as unknown as { __step56: unknown }).__step56 = {
    run,
    log,
    project,
    settled: () => settled,
  };
  await waitForMountedWindow(run, () => settled > 0);
  return { state: run.state(), settled };
}

export async function failingDialogSetup() {
  let project = blankProject();
  project = addForm(project, "f_2").project;
  const one = addControl(project.forms[0].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" });
  const two = addControl(project.forms[1].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_2" });
  project = replaceForm(
    project,
    "f_1",
    setCode(
      one.doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  button1_Click() {
    Windows.Window2.showDialog()
    System.print("caller returned")
  }
}`,
    ),
  );
  project = replaceForm(
    project,
    "f_2",
    setCode(
      two.doc,
      `import "gui/toolkit" for Window
class Window2 is Window {
  button1_Click() {
    System.print("failing click")
    null.boom()
  }
}`,
    ),
  );
  project = wireByName(project);
  const log: string[] = [];
  const run = startRun(
    project,
    {
      output: (entry) => log.push(entry.text),
      print: (entry) => log.push(entry.text),
      state: () => {},
      diagnostics: () => {},
      showCode: () => {},
      code: (unit) => project.forms.find((f) => f.id === unit)?.doc.code ?? "",
      projectName: () => "Failing dialog",
    },
    {
      app: "wrench",
      mode: "app",
      title: "Failing dialog",
      path: "/Home/FailingDialog.wrench",
      placeKey: "failing-dialog",
    },
  );
  (globalThis as unknown as { __step56: unknown }).__step56 = { run, log, project };
  await waitForMountedWindow(run);
  return { state: run.state() };
}

export async function codeWindowProbe() {
  const project = setModuleCode(
    codeOnlyProject(),
    "m_main",
    `import "gui/toolkit" for Window, Box
class Main {
  static run() { Window.new().title("Side").setBodySize(100, 60).children([Box.new()]).show() }
}`,
  );
  const log: string[] = [];
  const run = startRun(
    project,
    {
      output: (entry) => log.push(entry.text),
      print: (entry) => log.push(entry.text),
      state: () => {},
      diagnostics: () => {},
      showCode: () => {},
      code: (unit) => project.modules.find((m) => m.id === unit)?.code ?? "",
      projectName: () => "Code window",
    },
    {
      app: "wrench",
      mode: "app",
      title: "Code window",
      path: "/Home/CodeWindow.wrench",
      placeKey: "code-window",
    },
  );
  for (
    let n = 0;
    n < 100 &&
    !appWindows("wrench").some((win) => win.getTitle() === "Side" && win.lifecycle === "mounted");
    n++
  )
    await new Promise((r) => setTimeout(r, 20));
  const side = appWindows("wrench").find((win) => win.getTitle() === "Side");
  const during = {
    state: run.state(),
    codeWindow: !!side,
    windowCount: run.windows().length,
    formCount: project.forms.length,
  };
  if (side) void closeWindow(side);
  for (let n = 0; n < 100 && run.state() !== "ended"; n++)
    await new Promise((r) => setTimeout(r, 20));
  return { during, after: run.state(), log };
}
