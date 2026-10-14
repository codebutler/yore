import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createTestVM, type TestVM } from "../../sdk/wren/test-vm.ts";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";

const project = parseProject(
  readFileSync(
    new URL("../../test-fixtures/wrench/legacy-samples/telnet.wrench", import.meta.url),
    "utf8",
  ),
);
let vm: TestVM;
beforeAll(async () => {
  vm = await createTestVM({
    library: project.modules.map((m) => m.code).join("\n"),
    checkAnnotations: true,
  });
});
afterAll(() => vm.dispose());
async function run(source: string) {
  vm.reset();
  const rc = await vm.interpret(`{\n${source}\n}`);
  expect({ rc, errors: vm.errors() }).toEqual({ rc: 0, errors: [] });
  return vm.output().trim();
}

test("telnet parses IAC, negotiation and terminal type at every TCP split", async () => {
  expect(
    await run(`
    var wire = "hello" + Telnet.bytes([255, 251, 1, 255, 253, 24, 255, 250, 24, 1, 255, 240, 255, 255]) + "world"
    var expected = Telnet.bytes([255, 253, 1, 255, 251, 24, 255, 250, 24, 0]) + "xterm-256color" + Telnet.bytes([255, 240])
    for (split in 1...wire.bytes.count) {
      var p = Telnet.new()
      var a = p.feed(Telnet.bytes(wire.bytes.take(split).toList))
      var b = p.feed(Telnet.bytes(wire.bytes.skip(split).toList))
      if (a["data"] + b["data"] != "hello" + String.fromByte(255) + "world") Fiber.abort("data at %(split)")
      if (a["reply"] + b["reply"] != expected) Fiber.abort("reply at %(split)")
      if (!p.remoteEcho) Fiber.abort("echo")
    }
    System.print("ok")
  `),
  ).toBe("ok");
});

test("NAWS escapes 255, repeats do not loop, unsupported compression is refused", async () => {
  expect(
    await run(`
    var p = Telnet.new()
    p.resize(255, 511)
    System.print(p.feed(Telnet.bytes([255, 253, 31]))["reply"].bytes.toList)
    System.print(p.feed(Telnet.bytes([255, 253, 31, 255, 251, 86, 255, 253, 1]))["reply"].bytes.toList)
    System.print(p.feed(Telnet.bytes([255, 254, 31]))["reply"].bytes.toList)
    System.print(p.resize(80, 24).bytes.toList)
  `),
  ).toBe(
    "[255, 251, 31, 255, 250, 31, 0, 255, 255, 1, 255, 255, 255, 240]\n[255, 254, 86, 255, 252, 1]\n[255, 252, 31]\n[]",
  );
});

test("outgoing NVT newlines and IAC escaping; binary preserves CR", async () => {
  expect(
    await run(`
    var p = Telnet.new()
    System.print(p.encode("a\\r\\nb\\r" + String.fromByte(255)).bytes.toList)
    p.feed(Telnet.bytes([255, 253, 0]))
    System.print(p.encode("a\\r").bytes.toList)
    p.feed(Telnet.bytes([255, 251, 1, 255, 252, 1]))
    System.print(p.remoteEcho)
  `),
  ).toBe("[97, 13, 10, 98, 13, 10, 255, 255]\n[97, 13]\nfalse");
});

test("ten distinct Favorite records are supplied by the Store's default data", async () => {
  const { startTestRun } = await import("../../sdk/wren/runtime/test-run.ts");
  const sample = await startTestRun({
    ...project,
    project: { ...project.project, startup: "f_connect" },
  });
  try {
    expect(
      project.records
        .find((record) => record.name === "Favorite")
        ?.fields.map((field) => field.name),
    ).toEqual(["name", "host", "port", "description"]);
    expect(project.modules.some((module) => module.name === "Favorites")).toBe(false);
    expect(
      await sample.vm.interpret(`
      var favorites = Forms.Connect.favoriteStore.items.value
      System.print(favorites.count)
      var seen = {}
      for (f in favorites) {
        if (!(f is Favorite)) Fiber.abort("not a Favorite record")
        var key = f.host.value + ":" + f.port.value.toString
        if (seen[key] == true || f.port.value < 1 || f.port.value > 65535) Fiber.abort(key)
        seen[key] = true
      }
    `),
    ).toBe(0);
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.vm.output().trim()).toBe("10");
  } finally {
    sample.vm.dispose();
  }
});

test("local editing handles split CRLF, Unicode backspace, arrows, and Ctrl-C", async () => {
  expect(
    await run(`
    var input = InputLine.new()
    System.print(input.feed("café\\x7f!\\x1b[D\\r")["send"].bytes.toList)
    System.print(input.feed("\\nsecond\\r\\n")["send"].bytes.toList)
    System.print(input.feed("discard\\x03ok\\r")["send"].bytes.toList)
  `),
  ).toBe("[99, 97, 102, 33, 13]\n[115, 101, 99, 111, 110, 100, 13]\n[3, 111, 107, 13]");
});

test("Connect form selects favorites, validates host/port and cancels", async () => {
  const { startTestRun } = await import("../../sdk/wren/runtime/test-run.ts");
  const sample = await startTestRun({
    ...project,
    project: { ...project.project, startup: "f_connect" },
  });
  try {
    expect(String(sample.get("Connect.favorites", "options")).split("\n")).toHaveLength(10);
    expect(sample.get("Connect.host", "value")).toBe("telehack.com");
    sample.type("Connect.favorites", "selectedIndex", 4);
    await sample.fire("Connect.favorites", "Change");
    expect(sample.get("Connect.host", "value")).toBe("discworld.starturtle.net");
    expect(sample.get("Connect.port", "value")).toBe("4242");
    for (const port of ["0", "65536", "1.5", "abc"]) {
      sample.type("Connect.port", "value", port);
      await sample.fire("Connect.connectButton", "Click");
      expect(sample.get("Connect.error", "text")).toContain("whole number");
      expect(sample.loaded()).toContain("Connect");
    }
    sample.type("Connect.host", "value", "");
    await sample.fire("Connect.connectButton", "Click");
    expect(sample.get("Connect.error", "text")).toContain("hostname");
    await sample.fire("Connect.cancelButton", "Click");
    expect(sample.loaded()).not.toContain("Connect");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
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
