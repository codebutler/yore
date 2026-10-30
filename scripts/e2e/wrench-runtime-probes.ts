import { documentProject, addModule, setModuleCode } from "/sdk/wren/runtime/project-model.ts";
import { startRun } from "/sdk/wren/runtime/runtime.ts";
import { addForm, blankProject, replaceForm } from "/sdk/wren/runtime/project-model.ts";
import { addControl, setCode } from "/sdk/wren/runtime/form-model.ts";
import { wireByName } from "/sdk/wren/runtime/test-wiring.ts";
import { closeWindow } from "/sdk/system/windows.ts";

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
      project.forms[0]!.doc,
      `import "gui/form" for Form
import "std/time" for Time
class Form1 is Form {
  Form_Unload() {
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
  while (run.windows().length === 0 && run.state() !== "ended")
    await new Promise((r) => setTimeout(r, 10));
  const win = run.windows()[0]!;
  const first = closeWindow(win);
  await new Promise((r) => setTimeout(r, 50));
  const second = closeWindow(win);
  await Promise.allSettled([first, second]);
  for (let n = 0; n < 20 && !log.includes("unload left"); n++)
    await new Promise((r) => setTimeout(r, 200));
  return { log, state: run.state() };
}

export async function computingApplySetup() {
  let project = blankProject();
  project = replaceForm(
    project,
    "f_1",
    setCode(
      project.forms[0]!.doc,
      `import "gui/form" for Form
import "std/time" for Time
class Form1 is Form {
  button1_Click() {
    var start = Time.now()
    while (Time.now() - start < 1200) {}
    System.print("old")
  }
}`,
    ),
  );
  project = replaceForm(project, "f_1", {
    ...project.forms[0]!.doc,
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
  let edited = project.forms[0]!.doc.code;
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
    },
  );
  const probe = {
    run,
    log,
    edit: (message: string) => {
      edited = edited.replace(
        /System\.print\("(?:old|first|latest)"\)/,
        `System.print("${message}")`,
      );
    },
    applied: () => run.appliedCode().get("f_1"),
  };
  (globalThis as unknown as { __step56: unknown }).__step56 = probe;
  while (run.windows().length === 0 && run.state() !== "ended")
    await new Promise((r) => setTimeout(r, 10));
  return { state: run.state(), windows: run.windows().length, log };
}

export async function parkedApplySetup(breakpoint = false) {
  let project = blankProject();
  project = addForm(project, "f_2").project;
  const one = addControl(project.forms[0]!.doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" });
  const two = addControl(project.forms[1]!.doc, "Button", { rect: { x: 10, y: 10 }, id: "c_2" });
  project = replaceForm(
    project,
    "f_1",
    setCode(
      one.doc,
      `import "gui/form" for Form
class Form1 is Form {
  button1_Click() {
    Forms.Form2.showDialog()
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
      `import "gui/form" for Form
class Form2 is Form {
  button1_Click() {
    System.print("old")
    close()
  }
}`,
    ),
  );
  project = wireByName(project);
  const log: string[] = [];
  let edited = project.forms[1]!.doc.code;
  const run = startRun(
    project,
    {
      output: (entry) => log.push(`output: ${entry.text}`),
      print: (entry) => log.push(entry.text),
      state: (s) => log.push(`state: ${s}`),
      paused: (p) => log.push(`paused: ${p?.unit ?? "no"}:${p?.line ?? ""}`),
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
    },
  );
  const probe = {
    run,
    log,
    edit: (message: string) => {
      edited = edited.replace(
        /System\.print\("(?:old|first|latest)"\)/,
        `System.print("${message}")`,
      );
    },
    applied: () => run.appliedCode().get("f_2"),
  };
  (globalThis as unknown as { __step56: unknown }).__step56 = probe;
  while (run.windows().length === 0 && run.state() !== "ended")
    await new Promise((r) => setTimeout(r, 10));
  if (breakpoint) run.debug.setBreakpoints(new Map([["f_2", [4]]]));
  return { state: run.state(), windows: run.windows().length, log };
}

export async function closeErrorProbe() {
  let project = blankProject();
  project = replaceForm(
    project,
    "f_1",
    setCode(
      project.forms[0]!.doc,
      `import "gui/form" for Form
class Form1 is Form {
  Form_Unload() { null.unloadBoom() }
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
      projectName: () => "Close error",
    },
    {
      app: "wrench",
      mode: "app",
      title: "Close error",
      path: "/Home/CloseError.wrench",
      placeKey: "close-error",
    },
  );
  (globalThis as unknown as { __step56: unknown }).__step56 = { run, log };
  while (run.windows().length === 0 && run.state() !== "ended")
    await new Promise((r) => setTimeout(r, 10));
  void closeWindow(run.windows()[0]!);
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
      project.forms[0]!.doc,
      `import "gui/form" for Form
import "std/time" for Time
class Form1 is Form {
  Form_Unload() { Time.sleep(2600) }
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
  while (run.windows().length === 0 && run.state() !== "ended")
    await new Promise((r) => setTimeout(r, 10));
  if (run.windows().length === 0) return { during: run.state(), after: run.state(), log };
  void closeWindow(run.windows()[0]!);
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
      project.forms[0]!.doc,
      `import "gui/form" for Form
import "std/timers" for Timers
class Form1 is Form {
  Form_Load() { Timers.every(100) { null.fail() } }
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
  const one = addControl(project.forms[0]!.doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" });
  project = replaceForm(
    project,
    "f_1",
    setCode(
      one.doc,
      `import "gui/form" for Form
import "std/time" for Time
class Form1 is Form {
  button1_Click() {
    Time.sleep(450)
    Forms.Form2.show()
    System.print("opened two")
  }
}`,
    ),
  );
  project = replaceForm(
    project,
    "f_2",
    setCode(
      project.forms[1]!.doc,
      `import "gui/form" for Form
class Form2 is Form {}`,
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
    settled: () => settled,
    closeFirst: () => closeWindow(run.windows().find((win) => win.getTitle() === "Form1")!),
  };
  while (run.windows().length === 0 && run.state() !== "ended")
    await new Promise((r) => setTimeout(r, 10));
  return { state: run.state(), settled };
}

export async function runawayCloseSetup() {
  let project = blankProject();
  const one = addControl(project.forms[0]!.doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" });
  project = replaceForm(
    project,
    "f_1",
    setCode(
      one.doc,
      `import "gui/form" for Form
class Form1 is Form {
  button1_Click() {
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
      print: () => {},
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
    closeFirst: () => closeWindow(run.windows()[0]!),
  };
  while (run.windows().length === 0 && run.state() !== "ended")
    await new Promise((r) => setTimeout(r, 10));
  return { state: run.state() };
}

export async function idleClickSetup() {
  let project = blankProject();
  const one = addControl(project.forms[0]!.doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" });
  project = replaceForm(
    project,
    "f_1",
    setCode(
      one.doc,
      `import "gui/form" for Form
class Form1 is Form {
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
  (globalThis as unknown as { __step56: unknown }).__step56 = { run, log, settled: () => settled };
  while (run.windows().length === 0 && run.state() !== "ended")
    await new Promise((r) => setTimeout(r, 10));
  return { state: run.state(), settled };
}
