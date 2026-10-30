import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";
import { createTestVM } from "../../sdk/wren/test-vm.ts";

const project = parseProject(
  readFileSync(
    new URL("../../test-fixtures/wrench/legacy-samples/telnet.wrench", import.meta.url),
    "utf8",
  ),
);

const shipped = parseProject(
  readFileSync(new URL("../telnet/telnet.wap", import.meta.url), "utf8"),
);

const TEST_FORM = `
class Form {
  terminal { FakeTerminal.shared }
}
class FormLoadEvent {}
class FormUnloadEvent {}
class FakeSize {
  construct new(cols, rows) {
    _cols = cols
    _rows = rows
  }
  cols { _cols }
  rows { _rows }
}
class FakeTerminal {
  __shared as FakeTerminal or Null
  construct new() {}
  static shared {
    if (__shared == null) __shared = FakeTerminal.new()
    return __shared
  }
  fit() { FakeSize.new(80, 24) }
  write(text) { null }
  focusTerminal() { null }
}
`;

const TEST_SOCKET = `
class Connection {
  construct new() {
    _sent = []
    _data = null
  }
  onData(fn) { _data = fn }
  onClose(fn) { null }
  send(bytes) { _sent.add(bytes) }
  sent { _sent }
  emitData(bytes) { _data.call(Data.new(bytes)) }
  close() { null }
}
class Data {
  construct new(bytes) { _bytes = bytes }
  bytes { _bytes }
}
class Socket {
  __hook as Any
  __last as Connection or Null
  static onConnect(fn) { __hook = fn }
  static connect(host, port) {
    if (__hook != null) __hook.call()
    __last = Connection.new()
    return __last
  }
  static last { __last }
}
class SocketData {}
class SocketClose {}
`;

test("Telnet buffers typing and remembers a resize during connection", async () => {
  const vm = await createTestVM({
    modules: {
      "gui/form": TEST_FORM,
      "gui/engines": `class TerminalSurfaceSize {}\nclass TerminalSurfaceReady {}\nclass TerminalSurfaceDataEvent {}\nclass TerminalSurfaceErrorEvent {}`,
      "net/socket": TEST_SOCKET,
    },
  });
  try {
    for (const code of [shipped.modules[0]!.code, shipped.forms[0]!.doc.code]) {
      const rc = await vm.interpret(code);
      expect({ rc, errors: vm.errors() }).toEqual({ rc: 0, errors: [] });
    }
    vm.reset();
    const rc = await vm.interpret(`import "net/socket" for Socket, Data
import "gui/form" for FakeSize
var client = Client.new()
client.formLoad(null)
Socket.onConnect {
  client.typed(Data.new("hello\\r"))
  client.resized(FakeSize.new(101, 41))
}
client.connect()
System.print(Socket.last.sent.contains("hello\\r\\n"))
Socket.last.emitData(Telnet.bytes([255, 253, 31]))
for (bytes in Socket.last.sent) System.print(bytes.bytes.toList)`);
    expect({ rc, errors: vm.errors() }).toEqual({ rc: 0, errors: [] });
    expect(vm.output()).toBe(
      "true\n[104, 101, 108, 108, 111, 13, 10]\n[255, 251, 31, 255, 250, 31, 0, 101, 0, 41, 255, 240]\n",
    );
  } finally {
    vm.dispose();
  }
});

test("Telnet declares Favorite as a record, rather than a Wren module", () => {
  expect(
    project.records.find((record) => record.name === "Favorite")?.fields.map((field) => field.name),
  ).toEqual(["name", "host", "port", "description"]);
  expect(project.modules.some((module) => module.name === "Favorites")).toBe(false);
});

test("editing Store default data changes the dialog, including an empty favorites list", async () => {
  const { startTestRun } = await import("../../sdk/wren/runtime/test-run.ts");
  for (const rows of [
    [{ name: "Custom favorite", host: "example.org", port: 2323, description: "My server" }],
    [],
  ]) {
    const edited = {
      ...project,
      project: { ...project.project, startup: "f_connect" },
      forms: project.forms.map((form) =>
        form.id !== "f_connect"
          ? form
          : {
              ...form,
              doc: {
                ...form.doc,
                tray: form.doc.tray.map((item) => ({
                  ...item,
                  props: { ...item.props, initial: JSON.stringify(rows) },
                })),
              },
            },
      ),
    };
    const sample = await startTestRun(edited);
    try {
      expect(sample.get("Connect.favorites", "options")).toBe(rows.length ? "Custom favorite" : "");
      expect(sample.get("Connect.host", "value")).toBe(rows.length ? "example.org" : "");
      expect(sample.get("Connect.port", "value")).toBe(rows.length ? "2323" : "23");
      expect(sample.vm.errors()).toEqual([]);
    } finally {
      sample.vm.dispose();
    }
  }
});

test("every Telnet code unit passes Strict type checking", async () => {
  const { loadWrenLibrary } = await import("../../sdk/wren/language/library.ts");
  const { createWrenLanguageService } = await import("../../sdk/wren/language/service.ts");
  const { wrenchLanguageProvider } = await import("./language-provider.ts");
  const { APP_TABLE } = await import("../../shell/app-table.ts");
  const library = await loadWrenLibrary(
    (path) => Bun.file(new URL(`../../${path}`, import.meta.url)).text(),
    APP_TABLE,
  );
  const service = createWrenLanguageService({
    library: () => library,
    provider: wrenchLanguageProvider(() => project),
    typing: () => "strict",
  });
  for (const unit of [...project.forms, ...project.modules]) {
    expect({ unit: unit.id, diagnostics: service.diagnostics(unit.id) }).toEqual({
      unit: unit.id,
      diagnostics: [],
    });
  }
});
