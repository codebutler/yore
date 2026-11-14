import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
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
  expect(project.project.app.entries[0]?.startup).toBe("f_tasks");
  const model = project.modules.find((module) => module.name === "TasksModel");
  expect(model).toBeDefined();
  const vm = await createTestVM({ stdlib: true, modules: { "system/files": files } });
  const rc = await vm.interpret(
    requiredFixtureValue(model, "apps/tasks/tasks-wrap.test.ts requires model").code,
  );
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

test("Tasks WAP validates calendar dates and classifies date boundaries", async () => {
  const vm = await tasksVM();
  try {
    for (const [due, key] of [
      ["2003-12-31", 20031231],
      ["2004-01-01", 20040101],
      ["2004-02-29", 20040229],
      ["2000-02-29", 20000229],
      ["1900-02-29", 0],
      ["2003-02-29", 0],
      ["2004-02-30", 0],
      ["2003-13-01", 0],
      ["2003-00-01", 0],
      ["2003-01-00", 0],
      ["2003-01-32", 0],
      ["2003-5-1", 0],
      ["2003-01-0x", 0],
      ["2026-999", 0],
      ["1", 0],
    ] as const) {
      expect(await output(vm, `System.print(TaskDates.key(${JSON.stringify(due)}))`)).toBe(
        `${String(key)}\n`,
      );
    }
    expect(await output(vm, "System.print(TaskDates.key(null))")).toBe("0\n");
    expect(
      await output(
        vm,
        `var todayKey = TaskDates.key("2003-12-31")
System.print(TaskDates.dueToday("2003-12-30", todayKey))
System.print(TaskDates.dueToday("2003-12-31", todayKey))
System.print(TaskDates.dueToday("2004-01-01", todayKey))
System.print(TaskDates.upcoming("2004-01-01", todayKey))
System.print(TaskDates.upcoming("2003-02-30", todayKey))
System.print(TaskDates.sortKey(null))
System.print(TaskDates.sortKey("2004-01-01"))
System.print(TaskDates.label(TaskDates.today))
System.print(TaskDates.label(TaskDates.tomorrow))`,
      ),
    ).toBe("true\ntrue\nfalse\ntrue\nfalse\n99991231\n20040101\nToday\nTomorrow\n");
  } finally {
    await vm.dispose();
  }
});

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
  const model = requiredFixtureValue(
    parseProject(source).modules.find((module) => module.name === "TasksModel"),
    'Tasks file work ignores a different block\'s errors during reads and removals requires parseProject(source).modules.find((module) => module.name === "TasksModel")',
  );
  const reading = deferred<string>();
  const removing = deferred<undefined>();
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
      `${files}\n${model.code.replace('import "system/files" for Files', "")}`,
    );
    expect({ compiled, errors: vm.errors() }).toEqual({ compiled: 0, errors: [] });
    expect(await vm.interpret("TaskStore.shared.start()")).toBe(0);
    const running = vm.interpret(`Files.setEntries([Files.entry("one", "one")], null)
TasksProbe.keep { Fiber.abort("other event") }
TaskStore.shared.reload()
System.print(TaskStore.shared.get("one") != null)`);
    for (
      let i = 0;
      i < 100 &&
      !requiredFixtureValue<HostBindings>(
        bindings,
        "Tasks file work ignores a different block's errors during reads and removals requires bindings",
      ).parked();
      i++
    )
      await tick();
    expect({
      parked: requiredFixtureValue<HostBindings>(
        bindings,
        "Tasks file work ignores a different block's errors during reads and removals requires bindings",
      ).parked(),
      errors: vm.errors(),
      output: vm.output(),
    }).toEqual({
      parked: true,
      errors: [],
      output: "",
    });
    requiredFixtureValue(
      block,
      "Tasks file work ignores a different block's errors during reads and removals requires block",
    )({});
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
    for (
      let i = 0;
      i < 100 &&
      !requiredFixtureValue<HostBindings>(
        bindings,
        "Tasks file work ignores a different block's errors during reads and removals requires bindings",
      ).parked();
      i++
    )
      await tick();
    expect(
      requiredFixtureValue<HostBindings>(
        bindings,
        "Tasks file work ignores a different block's errors during reads and removals requires bindings",
      ).parked(),
    ).toBe(true);
    requiredFixtureValue(
      block,
      "Tasks file work ignores a different block's errors during reads and removals requires block",
    )({});
    for (let i = 0; i < 100 && !vm.errors().length; i++) await tick();
    expect(vm.errors().map((error) => error.message)).toContain("other removal event");
    removing.resolve(undefined);
    expect(await clearing).toBe(0);
    expect(vm.output()).toBe("1\ntrue\n");
  } finally {
    reading.resolve('{"id":"one","done":false}');
    removing.resolve(undefined);
    await vm.dispose();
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
    await vm.dispose();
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
    await vm.dispose();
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
    await vm.dispose();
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
    await vm.dispose();
  }
});

test("Tasks sorts five thousand records by due date then creation time", async () => {
  const vm = await tasksVM();
  try {
    const started = performance.now();
    expect(
      await output(
        vm,
        `var tasks = []
for (i in 0...5000) tasks.add({"id": i, "due": null, "createdAt": 5000 - i})
tasks.add({"id": "later", "due": "2027-01-01", "createdAt": 0})
tasks.add({"id": "earlier", "due": "2026-01-01", "createdAt": 0})
var sorted = TaskDates.sortedTasks(tasks)
System.print("%(sorted.count) %(sorted[0]["id"]) %(sorted[1]["id"]) %(sorted[2]["id"]) %(sorted[sorted.count - 1]["id"])")`,
      ),
    ).toBe("5002 earlier later 4999 0\n");
    expect(performance.now() - started).toBeLessThan(5000);
  } finally {
    await vm.dispose();
  }
});

test("Tasks WAP verbs reject malformed dates and preserve pending/completion behavior", async () => {
  const vm = await tasksVM();
  try {
    expect(
      await output(
        vm,
        `var bad = Verbs.add({"title": "Invalid", "due": "2003-02-30"})
System.print(bad["$error"]["code"])
System.print(Verbs.pending({}).count)
System.print(TaskStore.shared.create("Also invalid", "2003-13-01") == null)
var id = Verbs.add({"title": "Valid", "due": "2004-01-01"})
System.print(id is String)
System.print(Verbs.pending({}).count)
System.print(Verbs.pending({})[0]["due"])
Verbs.complete({"id": id})
System.print(Verbs.pending({}).count)`,
      ),
    ).toBe("BAD_ARGS\n0\ntrue\ntrue\n1\n2004-01-01\n0\n");
  } finally {
    await vm.dispose();
  }
});
