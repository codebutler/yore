import { promiseFrom } from "../../../std/promise.ts";
import { required as strictFixture } from "../../../std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import { kind as desktopKind } from "../../../lib/documents.ts";
import type { DocumentKindSpec } from "../../../lib/documents/internal/kind.ts";
import { makeProgram } from "../../../system/program/internal/program.ts";
import { Session } from "../../../net/yorelink.ts";
import { GENERATED_BINDINGS } from "../../generated/host.ts";
import { codeOnlyProject, setModuleCode, blankProject, documentProject } from "../project-model.ts";
import { documentsSource, documentsStartSource } from "../prelude.ts";
import { startProgramHost } from "./program-host.ts";
import { createFakes } from "./fakes.ts";
import { runTests } from "./runner.ts";
import { createTestVM, until } from "../../test-vm.ts";
import type { TestResult } from "./protocol.ts";

const SPEC = {
  type: "jot",
  label: "Jots",
  icon: "note",
  content: "text",
  exports: [],
  share: false,
} as const;
const SOURCE = `import "lib/documents" for Documents
import "gui/toolkit" for Window
class Main {
  static kind { __kind }
  static current { __current }
  static run() {
    __kind = Documents.kind({"type": "jot", "label": "Jots", "share": true, "scheme": "jot"})
    __kind.onOpen {|e|
      __current = Window.new({"frame": {"name": "document"}, "document": e.document})
      __current.onLoad { e.document.set("from Load", "Load") }
      __current.show()
    }
    __kind.start()
  }
}
`;
const project = () => setModuleCode(codeOnlyProject(), "m_main", SOURCE);

async function isolated(body: () => Promise<void>) {
  // Every real file/draft/network dependency of Documents.kind is behind
  // this factory. Any call is a failure before it can touch the desktop.
  const binding = strictFixture(
    GENERATED_BINDINGS.find((b) => b.desc.name === "Documents"),
    'expected GENERATED_BINDINGS.find((b) => b.desc.name === "Documents")',
  );
  const impl = binding.impl as { kind: (...args: unknown[]) => unknown };
  const original = impl.kind;
  const calls: unknown[][] = [];
  impl.kind = (...args) => {
    calls.push(args);
    throw new Error("real Documents factory reached by sandbox");
  };
  // A real Session over the fake transport must not open desktop invite UI.
  const invite = spyOn(Session.prototype, "showInvite").mockImplementation(() => {
    return promiseFrom(() => {
      throw new Error("real invite UI reached by sandbox");
    });
  });
  try {
    await body();
    expect(calls).toEqual([]);
    expect(invite).not.toHaveBeenCalled();
  } finally {
    impl.kind = original;
    invite.mockRestore();
  }
}

for (const thread of ["main", "worker"] as const)
  test(`Documents uses private files, real value/history and fake invite presentation (${thread})`, async () => {
    await isolated(async () => {
      const fakes = createFakes();
      const host = await startProgramHost(project(), { fakes, thread, refuseUnfaked: "desktop" });
      try {
        const win = strictFixture(host.windows[0], "expected host.windows[0]").window;
        const doc = strictFixture(win.document, "expected win.document");
        expect(win.lifecycle).toBe("mounted");
        expect(doc.value).toBe("from Load");
        expect(doc.edited).toBe(false);
        const id = strictFixture(
          fakes.documents.files.stat(doc.path),
          "expected fakes.documents.files.stat(doc.path)",
        ).id;
        doc.set("edited", "Typing");
        await doc.save();
        expect(fakes.documents.files.readById(id)?.body).toBe("edited");
        expect(doc.edited).toBe(true);
        expect(await host.vm.interpret("Main.kind.open(Main.current.document.path)")).toBe(0);
        expect(host.windows).toHaveLength(1);
        const moved = "/Home/Documents/moved.jot";
        expect(
          await host.vm.interpret(
            `import "system/files" for Files\nFiles.move(Main.current.document.path, "${moved}")`,
          ),
        ).toBe(0);
        expect(doc.path).toBe(moved);
        expect(fakes.documents.files.stat(moved)?.id).toBe(id);
        await doc.share();
        expect(fakes.hubs.sessions.hostedBy("ab".repeat(32))).toHaveLength(1);
        expect(doc.shareState.sharing).toBe(true);
        await doc.stopSharing();
      } finally {
        await host.dispose();
      }
    });
  }, 20000);

test("an edited sandbox draft cancels or goes to Trash; an untouched draft disappears", async () => {
  await isolated(async () => {
    const fakes = createFakes();
    const host = await startProgramHost(project(), { fakes, refuseUnfaked: "desktop" });
    try {
      const win = strictFixture(host.windows[0], "expected host.windows[0]").window;
      const doc = strictFixture(win.document, "expected win.document");
      const path = doc.path;
      const id = strictFixture(
        fakes.documents.files.stat(path),
        "expected fakes.documents.files.stat(path)",
      ).id;
      doc.set("keep in Trash", "Typing");
      fakes.dialogs.answer("Delete this draft", "Cancel");
      await host.closeWindow(0);
      expect(win.isVisible()).toBe(true);
      expect(fakes.files.exists(path)).toBe(true);
      fakes.dialogs.answer("Delete this draft", "Delete");
      await host.closeWindow(0);
      await until(() => !fakes.files.exists(path), "edited draft moved to Trash");
      expect(fakes.documents.files.readById(id)).toMatchObject({
        originalPath: path,
        body: "keep in Trash",
      });
    } finally {
      await host.dispose();
    }
    const clean = createFakes();
    const next = await startProgramHost(project(), { fakes: clean, refuseUnfaked: "desktop" });
    try {
      const path = strictFixture(
        strictFixture(next.windows[0], "expected next.windows[0]").window.document,
        "expected next.windows[0]!.window.document",
      ).path;
      await next.closeWindow(0);
      await until(() => !clean.files.exists(path), "untouched draft removed");
      expect(clean.dialogs.shown()).toEqual([]);
      expect([...clean.files.map.keys()].filter((p) => p.startsWith("/Home/Trash/"))).toEqual([]);
    } finally {
      await next.dispose();
    }
  });
}, 20000);

for (const thread of ["main", "worker"] as const)
  test(`automatic document application startup uses the isolated binding (${thread})`, async () => {
    await isolated(async () => {
      const host = await startProgramHost(documentProject(), { thread, refuseUnfaked: "desktop" });
      try {
        expect(host.copies().filter((form) => form.shown)).toHaveLength(1);
        expect(host.document()?.value).toBe("");
        expect(
          host.fakes.files.exists(strictFixture(host.document(), "expected host.document()").path),
        ).toBe(true);
        expect(host.vm.errors()).toEqual([]);
      } finally {
        await host.dispose();
      }
    });
  });

test("the project's emitted document-kind boot and start use the isolated binding", async () => {
  await isolated(async () => {
    const host = await startProgramHost(blankProject(), { refuseUnfaked: "desktop" });
    try {
      expect(
        await host.vm.interpret(
          documentsSource(SPEC, "f_1", "") + "\n" + documentsStartSource(true),
          { library: true },
        ),
      ).toBe(0);
      await host.settled();
      const copies = host.copies();
      expect(copies.filter((f) => f.shown)).toHaveLength(1);
      expect(host.fakes.files.exists("/Home/Library/scripts/Drafts/Jots/Draft")).toBe(true);
      expect(host.vm.errors()).toEqual([]);
    } finally {
      await host.dispose();
    }
  });
}, 20000);

test("the Tests panel's own VM can import Documents without touching the real factory", async () => {
  await isolated(async () => {
    const results: TestResult[] = [];
    const handle = runTests({
      project: blankProject(),
      files: [
        {
          id: "t_docs",
          name: "Documents",
          code: `import "wren-testie/testie" for Testie, Expect
import "lib/documents" for Documents
import "gui/toolkit" for Window
Testie.test("Documents") {|it|
  it.should("open a private draft") {
    var kind = Documents.kind({"type": "jot", "label": "Jots"})
    var shown = null
    kind.onOpen {|e|
      shown = Window.new({"frame": {"name": "document"}, "document": e.document})
      shown.show()
    }
    kind.start()
    Expect.value(shown.document.path).toEqual("/Home/Library/scripts/Drafts/Jots/Draft")
    shown.close()
  }
}

`,
        },
      ],
      onResult: (r) => results.push(r),
    });
    await handle.done;
    expect(results.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
  });
}, 20000);

test("real and sandbox document factories reject the same malformed specifications", async () => {
  const program = makeProgram({ title: "Test", path: "", end() {} });
  const life = new AbortController();
  const host = await startProgramHost(blankProject(), { refuseUnfaked: "desktop" });
  try {
    for (const spec of [
      { type: "has.dot", label: "Jots" },
      { type: "jot", label: "bad/name" },
      { type: "jot", label: "Jots", share: true },
    ] satisfies DocumentKindSpec[]) {
      let message = "";
      try {
        desktopKind(program, spec, life.signal);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toBe("");
      const literal = JSON.stringify(spec).replaceAll(":", ": ");
      expect(
        await host.vm.interpret(
          `import "lib/documents" for Documents\nSystem.print(Fiber.new { Documents.kind(${literal}) }.try())`,
        ),
      ).toBe(0);
      expect(host.vm.output()).toContain(message);
    }
  } finally {
    life.abort();
    await host.dispose();
  }
});

for (const thread of ["main", "worker"] as const)
  test(`a sandbox without a Documents replacement refuses its desktop factory (${thread})`, async () => {
    await isolated(async () => {
      const vm = await createTestVM({
        thread,
        stdlib: true,
        hosts: { bindings: [], refuseUnfaked: "desktop" },
      });
      try {
        expect(
          await vm.interpret(
            'import "lib/documents" for Documents\nDocuments.kind({"type": "jot", "label": "Jots"})',
          ),
        ).not.toBe(0);
        expect(vm.errors()[0]?.message).toBe("Documents.kind is not available in a test run");
      } finally {
        await vm.dispose();
      }
    });
  });

test("restored drafts keep their edited state and Cancel preserves their file", async () => {
  await isolated(async () => {
    const fakes = createFakes();
    const path = "/Home/Library/scripts/Drafts/Jots/Draft";
    fakes.files.write(path, "saved work", "jot");
    const p = setModuleCode(
      codeOnlyProject(),
      "m_main",
      SOURCE.replace('      __current.onLoad { e.document.set("from Load", "Load") }\n', ""),
    );
    const host = await startProgramHost(p, { fakes, refuseUnfaked: "desktop" });
    try {
      expect(host.windows).toHaveLength(1);
      const doc = strictFixture(
        strictFixture(host.windows[0], "expected host.windows[0]").window.document,
        "expected host.windows[0]!.window.document",
      );
      expect(doc.value).toBe("saved work");
      expect(doc.edited).toBe(true);
      fakes.dialogs.answer("Delete this draft", "Cancel");
      await host.closeWindow(0);
      expect(strictFixture(host.windows[0], "expected host.windows[0]").window.isVisible()).toBe(
        true,
      );
      expect(fakes.files.read(path)).toBe("saved work");
    } finally {
      await host.dispose();
    }
  });
});

test("simultaneous document hosts and reset keep files, sessions and windows private", async () => {
  await isolated(async () => {
    const a = createFakes();
    const b = createFakes();
    const first = await startProgramHost(project(), { fakes: a, refuseUnfaked: "desktop" });
    const second = await startProgramHost(project(), { fakes: b, refuseUnfaked: "desktop" });
    try {
      const left = strictFixture(
        strictFixture(first.windows[0], "expected first.windows[0]").window.document,
        "expected first.windows[0]!.window.document",
      );
      const right = strictFixture(
        strictFixture(second.windows[0], "expected second.windows[0]").window.document,
        "expected second.windows[0]!.window.document",
      );
      expect(left.path).toBe(right.path);
      left.set("first", "Typing");
      right.set("second", "Typing");
      await left.save();
      await right.save();
      await left.share();
      expect(b.hubs.sessions.hostedBy("ab".repeat(32))).toHaveLength(0);
      a.reset();
      await first.dispose();
      expect(a.files.exists(left.path)).toBe(false);
      expect(b.files.read(right.path)).toBe("second");
      expect(
        strictFixture(second.windows[0], "expected second.windows[0]").window.isVisible(),
      ).toBe(true);
      right.set("still running", "Typing");
      await right.save();
      expect(b.files.read(right.path)).toBe("still running");
    } finally {
      await first.dispose();
      await second.dispose();
    }
  });
}, 20000);
