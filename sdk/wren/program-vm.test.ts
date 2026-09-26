// Program answers for the program making the call — here a VM whose embedder
// named it (createVM's `program`): its title and folder read at each call,
// and end() disposing the VM once the call has returned.

import { expect, test } from "bun:test";
import { createTestVM, tick } from "./test-vm.ts";

test("Program.title()/path() are the embedder's, read at each call", async () => {
  let title = "Notes";
  const vm = await createTestVM({
    stdlib: true,
    program: { title: () => title, path: () => "/Home/Scripts" },
  });
  const read = `import "system/program" for Program
System.print([Program.title(), Program.path()])`;
  expect(await vm.interpret(read)).toBe(0);
  title = "Renamed";
  expect(await vm.interpret(read)).toBe(0);
  expect(vm.output()).toBe("[Notes, /Home/Scripts]\n[Renamed, /Home/Scripts]\n");
  vm.dispose();
});

test("a VM nobody named is a nameless program", async () => {
  const vm = await createTestVM({ stdlib: true });
  expect(
    await vm.interpret(`import "system/program" for Program
System.print([Program.title(), Program.path()])`),
  ).toBe(0);
  expect(vm.output()).toBe("[, ]\n");
  vm.dispose();
});

test("Program.end() ends the program: the VM is disposed after the call returns", async () => {
  const vm = await createTestVM({ stdlib: true, program: { title: () => "Quitter" } });
  expect(
    await vm.interpret(`import "system/program" for Program
Program.end()
System.print("still here")`),
  ).toBe(0);
  // The line after end() runs: the VM goes once the call has returned.
  expect(vm.output()).toBe("still here\n");
  await tick();
  await expect(
    Promise.resolve().then(() => vm.interpret(`System.print("after")`)),
  ).rejects.toThrow();
});
