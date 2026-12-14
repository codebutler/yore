// Program.resource (gap B3 of the game-rewrite readiness plan): a program
// reads files that sit beside its project — a game's music — by name.

import { describe, expect, test } from "bun:test";
import { setCode } from "./form-model.ts";
import { blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { startTestRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";
import { checkResourceName } from "../../system/program.ts";

function project(load: string): ProjectDoc {
  const p = blankProject();
  const code = `import "gui/toolkit" for Window
import "system/program" for Program
class Window1 is Window {
  Window_Load() {
${load}
  }
}
`;
  return wireByName(replaceForm(p, "f_1", setCode(p.forms[0].doc, code)));
}

describe("Program.resource", () => {
  test("reads a file beside the project, as a String of bytes", async () => {
    const run = await startTestRun(
      project(`    var song = Program.resource("music/theme.mid")
    System.print(song.bytes.count)
    System.print(song.bytes[0])`),
      { resources: new Map([["music/theme.mid", new Uint8Array([77, 84, 104, 100, 0])]]) },
    );
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("5\n77\n");
    await run.vm.dispose();
  });

  test("reads embedded bytes without a project folder, ahead of sidecar files", async () => {
    const p = {
      ...project(`    var bytes = Program.resource("inside.bin")
    System.print(bytes.bytes[0])`),
      resources: [{ name: "inside.bin", base64: "TQ==" }],
    };
    const run = await startTestRun(p, {
      resources: new Map([["inside.bin", new Uint8Array([65])]]),
    });
    expect(run.vm.output()).toBe("77\n");
    expect(run.vm.errors()).toEqual([]);
    await run.vm.dispose();
  });

  test("a name that is not there is NOT_FOUND", async () => {
    const run = await startTestRun(
      project(`    var f = Fiber.new { Program.resource("gone.mid") }
    f.try()
    System.print(f.error)`),
      { resources: new Map() },
    );
    expect(run.vm.output()).toContain("NOT_FOUND");
    await run.vm.dispose();
  });

  test("a name must stay inside the project's folder", () => {
    expect(checkResourceName("music/theme.mid")).toBe("music/theme.mid");
    for (const bad of ["", "/etc/passwd", "../secret", "a/../../b", "a\\b"])
      expect(() => checkResourceName(bad)).toThrow();
  });
});
