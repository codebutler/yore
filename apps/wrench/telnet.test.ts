import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";
import { createTestVM, deferred, tick } from "../../sdk/wren/test-vm.ts";
import {
  defineService,
  implement,
  method,
  type WrenCallback,
} from "../../sdk/wren/bindings/index.ts";
import { emitWren, reachable } from "../../sdk/wren/bindings/emit-wren.ts";
import { t } from "../../sdk/wren/bindings/types.ts";
import type { HostBindings } from "../../sdk/wren/bindings/dispatch.ts";

const project = parseProject(
  readFileSync(
    new URL("../../test-fixtures/wrench/legacy-samples/telnet.wrench", import.meta.url),
    "utf8",
  ),
);

const shipped = parseProject(
  readFileSync(new URL("../telnet/telnet.wap", import.meta.url), "utf8"),
);

// The terminal a TelnetSession makes: one shared fake, so a test can read
// what was written to it.
const TEST_ENGINES = `
class FakeSize {
  construct new(cols, rows) {
    _cols = cols
    _rows = rows
  }
  cols { _cols }
  rows { _rows }
}
class TerminalSurface {
  __shared as TerminalSurface or Null
  construct new() {
    _writes = []
    __shared = this
  }
  static shared { __shared }
  fit() { FakeSize.new(80, 24) }
  write(text) { _writes.add(text) }
  writes { _writes }
  focusTerminal() { null }
  onData(fn) { null }
  onReady(fn) { null }
  onTerminalResize(fn) { null }
  onError(fn) { null }
}
class TerminalSurfaceSize {}
class TerminalSurfaceReady {}
class TerminalSurfaceDataEvent {}
class TerminalSurfaceErrorEvent {}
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

test("Telnet keeps connecting while a typed block fails and later sends buffered input", async () => {
  const Probe = defineService("TelnetProbe", {
    description: "Parks a real socket connect and keeps a typing block.",
    methods: {
      wait: method({}, t.void, "Wait for the connection."),
      keep: method({ fn: t.fn({}) }, t.void, "Keep typing."),
    },
  });
  const connected = deferred<void>();
  let block: WrenCallback<Record<string, never>> | null = null;
  let bindings: HostBindings | null = null;
  const socket = TEST_SOCKET.replace(
    "static connect(host, port) {",
    "static connect(host, port) {\n    TelnetProbe.wait()",
  );
  const vm = await createTestVM({
    stdlib: true,
    modules: { "gui/engines": TEST_ENGINES },
    library: emitWren(reachable([Probe])),
    hosts: {
      bindings: [
        implement(Probe, {
          wait: () => connected.promise,
          keep: ({ fn }) => void (block = fn),
        }),
      ],
      onBindings: (value) => void (bindings = value),
    },
  });
  try {
    expect(
      await vm.interpret(
        `${socket}\n${shipped.modules[0]!.code.replace('import "net/socket" for Socket, Connection, SocketData, SocketClose', "")}`,
      ),
    ).toBe(0);
    expect(vm.errors()).toEqual([]);
    expect(
      await vm.interpret(`var client = TelnetSession.new({"host": "localhost", "port": 23})
TelnetProbe.keep {
  client.typed(Data.new("hello\\r"))
  Fiber.abort("typed failed")
}`),
    ).toBe(0);
    vm.reset();
    const connecting = vm.interpret(`client.connect()
System.print(Socket.last.sent.contains("hello\\r\\n"))`);
    for (let i = 0; i < 100 && !bindings!.parked(); i++) await tick();
    expect(bindings!.parked()).toBe(true);
    block!({});
    for (let i = 0; i < 100 && !vm.errors().length; i++) await tick();
    expect(vm.errors().map((error) => error.message)).toContain("typed failed");
    connected.resolve();
    expect(await connecting).toBe(0);
    expect(vm.output()).toBe("true\n");
    expect(
      await vm.interpret(
        'import "gui/engines" for TerminalSurface\nSystem.print(TerminalSurface.shared.writes)',
      ),
    ).toBe(0);
    expect(vm.output()).not.toContain("[Connection failed:");
  } finally {
    connected.resolve();
    vm.dispose();
  }
});

test("Telnet buffers typing and remembers a resize during connection", async () => {
  const vm = await createTestVM({
    modules: { "gui/engines": TEST_ENGINES, "net/socket": TEST_SOCKET },
  });
  try {
    const rc0 = await vm.interpret(shipped.modules[0]!.code);
    expect({ rc: rc0, errors: vm.errors() }).toEqual({ rc: 0, errors: [] });
    vm.reset();
    const rc = await vm.interpret(`import "net/socket" for Socket, Data
import "gui/engines" for FakeSize
var client = TelnetSession.new({"host": "localhost", "port": 23})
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

test("Telnet reads host, host:port and telnet: URLs, and refuses the rest", async () => {
  const vm = await createTestVM({
    modules: { "gui/engines": TEST_ENGINES, "net/socket": TEST_SOCKET },
  });
  try {
    expect(await vm.interpret(shipped.modules[0]!.code)).toBe(0);
    vm.reset();
    const rc =
      await vm.interpret(`for (text in ["telehack.com", "aardwolf.org:4000", "telnet://bat.org/", "telnet:mtrek.com:1701", "", "a b", "host:0", "http://x"]) {
  var t = TelnetSession.parseAddress(text)
  System.print(t == null ? "null" : "%(t["host"]) %(t["port"])")
}`);
    expect({ rc, errors: vm.errors() }).toEqual({ rc: 0, errors: [] });
    expect(vm.output()).toBe(
      "telehack.com 23\naardwolf.org 4000\nbat.org 23\nmtrek.com 1701\nnull\nnull\nnull\nnull\n",
    );
  } finally {
    vm.dispose();
  }
});
