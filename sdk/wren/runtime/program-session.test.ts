import { expect, spyOn, test } from "bun:test";
import { Form } from "../../gui/form.ts";
import { createSandboxEnvironment } from "../../gui/internal/sandbox-environment.ts";
import type { Window } from "../../gui/internal/widgets/window.ts";
import { blankProject } from "./project-model.ts";
import { prepareProgram } from "./program-source.ts";
import { ProgramSession } from "./program-session.ts";
import * as wren from "../index.ts";

async function prepare() {
  const result = await prepareProgram(blankProject(), { readLibrary: async () => null });
  if (!result.ok) throw new Error("fixture preparation failed");
  return result.program;
}

function session(onWindow?: (window: Window) => void) {
  const { environment } = createSandboxEnvironment({
    onWindow: (shown) => onWindow?.(shown.window),
  });
  const owner = new ProgramSession({
    environment,
    program: { title: "Session", path: "" },
  });
  return { owner, environment };
}

test("a form keeps its lifetime through awaited Unload, then a fresh copy gets a fresh lifetime", async () => {
  const { owner, environment } = session();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const form = new Form().onUnload(async () => {
    entered.resolve();
    await release.promise;
  });
  const adopted = owner.adopt("f_1", form);
  try {
    await form.show(null, owner.signal, undefined, undefined, environment);
    const closing = form.close();
    await entered.promise;
    expect(adopted.signal.aborted).toBe(false);
    expect(owner.form("f_1")).toBe(adopted);
    release.resolve();
    await closing;
    expect(adopted.signal.aborted).toBe(true);
    expect(owner.form("f_1")).toBeNull();
    const next = owner.adopt("f_1", new Form());
    expect(next.signal).not.toBe(adopted.signal);
    expect(next.signal.aborted).toBe(false);
  } finally {
    release.resolve();
    await owner.dispose();
    environment.dispose();
  }
});

test("End disposes an unshown loaded form and tolerates a reentrant End", async () => {
  const { owner, environment } = session();
  const form = new Form();
  const adopted = owner.adopt("f_1", form);
  await form.load();
  let repeated: Promise<void> | undefined;
  owner.signal.addEventListener("abort", () => {
    repeated = owner.dispose();
  });
  const ended = owner.dispose();
  expect(repeated).toBe(ended);
  await ended;
  expect(adopted.signal.aborted).toBe(true);
  expect(form.lifecycle).toBe("disposed");
  expect(owner.forms()).toEqual([]);
  expect(environment.disposed).toBe(false);
  environment.dispose();
});

for (const thread of ["main", "worker"] as const) {
  test(`${thread}: Wren Program.end ends only its own session and leaves the other usable`, async () => {
    const firstWindows: Window[] = [];
    const secondWindows: Window[] = [];
    const first = session((window) => firstWindows.push(window));
    const second = session((window) => secondWindows.push(window));
    const prepared = await prepare();
    const output: string[] = [];
    try {
      const one = await first.owner.open(prepared, { thread });
      const two = await second.owner.open(prepared, { thread, write: (text) => output.push(text) });
      const show = 'import "gui/toolkit" for Window\nvar win = Window.new()\nwin.show()';
      expect(await one.interpret(show)).toBe(0);
      expect(await two.interpret(show)).toBe(0);
      expect(firstWindows).toHaveLength(1);
      expect(secondWindows).toHaveLength(1);
      const ending = new Promise<void>((resolve) =>
        first.owner.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      expect(await one.interpret('import "system/program" for Program\nProgram.end()')).toBe(0);
      await ending;
      await first.owner.dispose();
      expect(one.alive()).toBe(false);
      expect(firstWindows[0]!.lifecycle).toBe("disposed");
      expect(secondWindows[0]!.lifecycle).toBe("mounted");
      expect(first.environment.disposed).toBe(false);
      expect(second.environment.disposed).toBe(false);
      expect(await two.interpret('System.print("still running")')).toBe(0);
      expect(output.join("")).toBe("still running\n");
    } finally {
      await first.owner.dispose();
      await second.owner.dispose();
      first.environment.dispose();
      second.environment.dispose();
    }
  });

  test(`${thread}: a VM that finishes acquisition after End is disposed before it can start`, async () => {
    const { owner, environment } = session();
    const prepared = await prepare();
    const acquired = Promise.withResolvers<wren.WrenVM>();
    const release = Promise.withResolvers<void>();
    const create = wren.createVM;
    const factory = spyOn(wren, "createVM").mockImplementation(async (options) => {
      const vm = await create(options);
      acquired.resolve(vm);
      await release.promise;
      return vm;
    });
    const opening = owner.open(prepared, { thread });
    try {
      const vm = await acquired.promise;
      const disposed = spyOn(vm, "dispose");
      const ended = owner.dispose();
      expect(owner.signal.aborted).toBe(true);
      release.resolve();
      await expect(opening).rejects.toThrow("The program has ended");
      await ended;
      expect(disposed).toHaveBeenCalledTimes(1);
      expect(owner.vm).toBeNull();
      expect(owner.bindings).toBeNull();
      await expect(owner.open(prepared, { thread })).rejects.toThrow("The program has ended");
      expect(environment.disposed).toBe(false);
    } finally {
      release.resolve();
      factory.mockRestore();
      await owner.dispose();
      environment.dispose();
    }
  });
}

for (const phase of ["ending", "released", "cleanup", "form"] as const)
  test(`a ${phase} failure cannot strand forms or the VM during End`, async () => {
    const { environment } = createSandboxEnvironment();
    const owner = new ProgramSession({
      environment,
      program: { title: "Throwing observer", path: "" },
      ...(phase === "form"
        ? {}
        : {
            [phase]: () => {
              throw new Error("observer failed");
            },
          }),
    });
    const first = owner.adopt("f_1", new Form());
    const second = owner.adopt("f_2", new Form());
    if (phase === "form") {
      const dispose = first.host.dispose.bind(first.host);
      spyOn(first.host, "dispose").mockImplementation(() => {
        dispose();
        throw new Error("form failed");
      });
    }
    const vm = await owner.open(await prepare(), { thread: "main" });
    try {
      const ending = owner.dispose();
      await expect(ending).rejects.toThrow("Program teardown failed");
      expect(owner.dispose()).toBe(ending);
      expect(first.host.lifecycle).toBe("disposed");
      expect(second.host.lifecycle).toBe("disposed");
      expect(first.signal.aborted).toBe(true);
      expect(second.signal.aborted).toBe(true);
      expect(owner.forms()).toEqual([]);
      expect(vm.alive()).toBe(false);
      expect(environment.disposed).toBe(false);
    } finally {
      await owner.dispose().catch(() => {});
      environment.dispose();
    }
  });
