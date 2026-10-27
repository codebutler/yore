import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { createTestVM, type TestVM } from "../../sdk/wren/test-vm.ts";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";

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

async function tasksVM(): Promise<TestVM> {
  const source = await readFile(new URL("./tasks.wap", import.meta.url), "utf8");
  const project = parseProject(source);
  expect(project.project.app?.entries[0]?.startup).toBe("f_tasks");
  const model = project.modules.find((module) => module.name === "TasksModel");
  expect(model).toBeDefined();
  const vm = await createTestVM({ stdlib: true, modules: { "system/files": MEMORY_FILES } });
  expect(await vm.interpret(model!.code)).toBe(0);
  expect(vm.errors()).toEqual([]);
  vm.reset();
  return vm;
}

async function output(vm: TestVM, source: string): Promise<string> {
  vm.reset();
  expect(await vm.interpret(source)).toBe(0);
  expect(vm.errors()).toEqual([]);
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
        `${key}\n`,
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
    vm.dispose();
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
    vm.dispose();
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
    vm.dispose();
  }
});
