import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { createTestVM, deferred, tick, type TestVM } from "../../sdk/wren/test-vm.ts";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";
import {
  defineService,
  implement,
  method,
  type WrenCallback,
} from "../../sdk/wren/bindings/index.ts";
import { emitWren, reachable } from "../../sdk/wren/bindings/emit-wren.ts";
import { t } from "../../sdk/wren/bindings/types.ts";
import type { HostBindings } from "../../sdk/wren/bindings/dispatch.ts";

const MEMORY_FILES = `
class FileEntry {
  construct new(id) { _id = id }
  id { _id }
}
class FileWatch {
  construct new() {}
  cancel() {}
}
class Files {
  static mkdir(path, opts) { null }
  static list(path) { [] }
  static watch(path, fn) { FileWatch.new() }
  static uniqueName(path, name) { name }
  static write(path, record) { FileEntry.new(path) }
  static writeById(id, record) { null }
  static removeById(id) { null }
}
`;

async function tasksVM(files = MEMORY_FILES): Promise<TestVM> {
  const source = await readFile(new URL("./tasks.wap", import.meta.url), "utf8");
  const project = parseProject(source);
  expect(project.project.app?.entries[0]?.startup).toBe("f_tasks");
  const model = project.modules.find((module) => module.name === "TasksModel");
  expect(model).toBeDefined();
  const vm = await createTestVM({ stdlib: true, modules: { "system/files": files } });
  const rc = await vm.interpret(model!.code);
  expect({ rc, errors: vm.errors() }).toEqual({ rc: 0, errors: [] });
  vm.reset();
  return vm;
}

async function output(vm: TestVM, source: string): Promise<string> {
  vm.reset();
  const rc = await vm.interpret(source);
  expect({ rc, errors: vm.errors() }).toEqual({ rc: 0, errors: [] });
  return vm.output();
}

const REENTRANT_FILES = `
class FileEntry {
  construct new(id, path, type) {
    _id = id
    _path = path
    _type = type
  }
  id { _id }
  path { _path }
  type { _type }
}
class FileWatch {
  construct new() {}
  cancel() {}
}
class Files {
  __removeHook as Any
  __uniqueHook as Any
  __readHook as Any
  __entries as Any
  __nextEntries as Any
  static mkdir(path, opts) { null }
  static list(path) {
    var result = __entries == null ? [] : __entries
    __entries = __nextEntries
    return result
  }
  static setEntries(old, fresh) {
    __entries = old
    __nextEntries = fresh
  }
  static readText(path) {
    if (__readHook != null) {
      var hook = __readHook
      __readHook = null
      hook.call()
    }
    return path == "old" ? "{\\"id\\":\\"old\\",\\"done\\":false}" : "{\\"id\\":\\"new\\",\\"done\\":false}"
  }
  static onRead(fn) { __readHook = fn }
  static watch(path, fn) { FileWatch.new() }
  static uniqueName(path, name) {
    if (__uniqueHook != null) {
      var hook = __uniqueHook
      __uniqueHook = null
      hook.call()
    }
    return name
  }
  static onUnique(fn) { __uniqueHook = fn }
  static write(path, record) { FileEntry.new(path, path, "file") }
  static writeById(id, record) { null }
  static removeById(id) {
    if (__removeHook != null) {
      var hook = __removeHook
      __removeHook = null
      hook.call()
    }
  }
  static onRemove(fn) { __removeHook = fn }
  static entry(id, path) { FileEntry.new(id, path, "file") }
}
`;

test("Tasks file work ignores a different block's errors during reads and removals", async () => {
  const Probe = defineService("TasksProbe", {
    description: "Keeps an event for a parked file read.",
    methods: {
      keep: method({ fn: t.fn({}) }, t.void, "Keep a block."),
      read: method({}, t.string, "Read a task file."),
      remove: method({}, t.void, "Remove a task file."),
    },
  });
  const source = await readFile(new URL("./tasks.wap", import.meta.url), "utf8");
  const model = parseProject(source).modules.find((module) => module.name === "TasksModel")!;
  const reading = deferred<string>();
  const removing = deferred<void>();
  let block: WrenCallback<Record<string, never>> | null = null;
  let bindings: HostBindings | null = null;
  const files = REENTRANT_FILES.replace(
    /^    return path == "old".*$/m,
    "    return TasksProbe.read()",
  ).replace("static removeById(id) {", "static removeById(id) {\n    TasksProbe.remove()");
  expect(files).toContain("TasksProbe.read()");
  const vm = await createTestVM({
    stdlib: true,
    library: emitWren(reachable([Probe])),
    hosts: {
      bindings: [
        implement(Probe, {
          keep: ({ fn }) => void (block = fn),
          read: () => reading.promise,
          remove: () => removing.promise,
        }),
      ],
      onBindings: (value) => void (bindings = value),
    },
  });
  try {
    const compiled = await vm.interpret(
      `${files}\n${model.code.replace(/import "system\/files" for Files.*/, "")}`,
    );
    expect({ compiled, errors: vm.errors() }).toEqual({ compiled: 0, errors: [] });
    expect(await vm.interpret("TaskStore.shared.start()")).toBe(0);
    const running = vm.interpret(`Files.setEntries([Files.entry("one", "one")], null)
TasksProbe.keep { Fiber.abort("other event") }
TaskStore.shared.reload()
System.print(TaskStore.shared.get("one") != null)`);
    for (let i = 0; i < 100 && !bindings!.parked(); i++) await tick();
    expect({ parked: bindings!.parked(), errors: vm.errors(), output: vm.output() }).toEqual({
      parked: true,
      errors: [],
      output: "",
    });
    block!({});
    for (let i = 0; i < 100 && !vm.errors().length; i++) await tick();
    expect(vm.errors().map((error) => error.message)).toContain("other event");
    reading.resolve('{"id":"one","done":false}');
    expect(await running).toBe(0);
    expect(vm.output()).toBe("true\n");
    expect(await vm.interpret('TaskStore.shared.setDone("one", true)')).toBe(0);
    vm.reset();
    const clearing = vm.interpret(`TasksProbe.keep { Fiber.abort("other removal event") }
System.print(TaskStore.shared.clearCompleted())
System.print(TaskStore.shared.get("one") == null)`);
    for (let i = 0; i < 100 && !bindings!.parked(); i++) await tick();
    expect(bindings!.parked()).toBe(true);
    block!({});
    for (let i = 0; i < 100 && !vm.errors().length; i++) await tick();
    expect(vm.errors().map((error) => error.message)).toContain("other removal event");
    removing.resolve();
    expect(await clearing).toBe(0);
    expect(vm.output()).toBe("1\ntrue\n");
  } finally {
    reading.resolve('{"id":"one","done":false}');
    removing.resolve();
    vm.dispose();
  }
});

test("Tasks Clear Done tolerates a Remove during its file wait", async () => {
  const vm = await tasksVM(REENTRANT_FILES);
  try {
    expect(
      await output(
        vm,
        `import "system/files" for Files
var store = TaskStore.shared
var first = store.create("First", null)
var second = store.create("Second", null)
store.setDone(first, true)
store.setDone(second, true)
Files.onRemove { store.delete(second) }
System.print(store.clearCompleted())
System.print(store.all().count)`,
      ),
    ).toBe("2\n0\n");
  } finally {
    vm.dispose();
  }
});

test("Tasks Clear Done can retry after a file removal fails", async () => {
  const vm = await tasksVM(REENTRANT_FILES);
  try {
    expect(
      await output(
        vm,
        `import "system/files" for Files
var store = TaskStore.shared
var id = store.create("First", null)
store.setDone(id, true)
Files.onRemove { Fiber.abort("removed elsewhere") }
System.print(Fiber.new { store.clearCompleted() }.try())
System.print(store.clearCompleted())
System.print(store.all().count)`,
      ),
    ).toBe("removed elsewhere\n1\n0\n");
  } finally {
    vm.dispose();
  }
});

test("Tasks merges a checkbox edit into a title edit in flight", async () => {
  const vm = await tasksVM(REENTRANT_FILES);
  try {
    expect(
      await output(
        vm,
        `import "system/files" for Files
var store = TaskStore.shared
var id = store.create("First", null)
Files.onUnique { store.setDone(id, true) }
store.update(id, {"text": "Renamed"})
System.print(store.get(id)["text"])
System.print(store.get(id)["done"])`,
      ),
    ).toBe("Renamed\ntrue\n");
  } finally {
    vm.dispose();
  }
});

test("Tasks ignores an older reload that resumes after a newer one", async () => {
  const vm = await tasksVM(REENTRANT_FILES);
  try {
    expect(
      await output(
        vm,
        `import "system/files" for Files
var store = TaskStore.shared
store.start()
Files.setEntries([Files.entry("old", "old")], [Files.entry("new", "new")])
Files.onRead { store.reload() }
store.reload()
System.print(store.get("old") == null)
System.print(store.get("new") != null)`,
      ),
    ).toBe("true\ntrue\n");
  } finally {
    vm.dispose();
  }
});

