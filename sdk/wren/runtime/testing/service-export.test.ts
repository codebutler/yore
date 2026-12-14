import { required as strictFixture } from "../../../std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import * as documentKinds from "../../../lib/documents/internal/kind.ts";
import { codeOnlyProject, setModuleCode } from "../project-model.ts";
import { createFakes } from "./fakes.ts";
import { startProgramHost } from "./program-host.ts";

/** Capture the installed document's real Export menu operation. Do not use
 * TestWindow.exportAs: that driver used to supply tracking the service lacked. */
async function exporting(thread: "main" | "worker", handler: string, fakes = createFakes()) {
  let build!: (format: string) => Promise<unknown>;
  const createKind = documentKinds.makeDocumentKind;
  const factory = spyOn(documentKinds, "makeDocumentKind").mockImplementation(
    (program, spec, signal, deps) =>
      createKind(program, spec, signal, {
        ...deps,
        install(win, document) {
          deps.install(win, document);
          build = (format) =>
            strictFixture(document.cfg.exporter, "expected document.cfg.exporter").build(
              win,
              format,
            );
        },
      }),
  );
  const project = setModuleCode(
    codeOnlyProject(),
    "m_main",
    `import "lib/documents" for Documents
import "gui/toolkit" for Window
import "system/program" for Program
import "system/scripting/apps" for Apps
class Main {
  static run() {
    Program.onExport("html") {|req|
      ${handler}
    }
    var kind = Documents.kind({"type": "jot", "label": "Jots", "exports": ["html"]})
    kind.onOpen {|e|
      var form = Window.new({"frame": {"name": "document"}, "document": e.document})
      form.onLoad { e.document.set("document body", "Load") }
      form.show()
    }
    kind.start()
  }
}
`,
  );
  const host = await startProgramHost(project, { thread, fakes }).finally(() => {
    factory.mockRestore();
  });
  return { host, build };
}

for (const thread of ["main", "worker"] as const) {
  for (const outcome of ["answer", "fail", "unanswered"] as const) {
    test(`${thread}: document service export ${outcome} settles with its handler`, async () => {
      const { host, build } = await exporting(
        thread,
        outcome === "answer"
          ? 'req.answer("<p>" + req.value + "</p>")'
          : outcome === "fail"
            ? 'Fiber.abort("service export failed")'
            : 'System.print("export returned without answering")',
      );
      let result: { value: unknown } | { error: unknown } | undefined;
      const exported = build("html").then(
        (value) => void (result = { value }),
        (error: unknown) => void (result = { error }),
      );
      try {
        expect(await host.settled()).toBe(outcome === "fail" ? 2 : 0);
        // The callback has settled and another VM round trip has completed.
        // An unanswered export must not remain pending until program End.
        expect(await host.vm.interpret("null")).toBe(0);
        expect(result).toBeDefined();
        if (outcome === "answer") expect(result).toEqual({ value: "<p>document body</p>" });
        else {
          expect(result).toHaveProperty("error");
          const error = (result as { error: unknown }).error;
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toBe(
            outcome === "fail" ? "service export failed" : "The app did not answer.",
          );
        }
        expect(
          host.vm.errors().filter((e) => e.message.includes("service export failed")),
        ).toHaveLength(outcome === "fail" ? 1 : 0);
      } finally {
        await host.dispose();
        await exported;
      }
    });
  }

  for (const end of [false, true]) {
    test(`${thread}: document service export ${end ? "End interrupts" : "waits for"} a delayed answer`, async () => {
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<null>();
      const fakes = createFakes({
        apps: () => {
          entered.resolve(undefined);
          return release.promise;
        },
      });
      const { host, build } = await exporting(
        thread,
        'Apps.tell("export-probe", "hold", null)\n      req.answer(req.value)',
        fakes,
      );
      let answered = false;
      const exported = build("html")
        .then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        )
        .then((result) => {
          answered = true;
          return result;
        });
      try {
        await entered.promise;
        expect(answered).toBe(false);
        if (end) {
          // End must reject without waiting for the underlying host call.
          await host.dispose();
          const result = await exported;
          expect(result).toHaveProperty("error");
          expect((result as { error: Error }).error.message).toContain("ended");
        } else {
          release.resolve(null);
          expect(await exported).toEqual({ value: "document body" });
          expect(await host.settled()).toBe(0);
        }
      } finally {
        release.resolve(null);
        await host.dispose();
        await exported;
      }
    });
  }
}
