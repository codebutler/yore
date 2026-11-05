import { expect, spyOn, test } from "bun:test";
import * as documentKinds from "../../../lib/documents/internal/kind.ts";
import { deliverIntent, type Program } from "../../../system/program/internal/program.ts";
import { createRasterizer } from "../../../platform/drawing/raster.ts";
import { addControl, setCode } from "../form-model.ts";
import { blankProject, documentProject, formAppProject, replaceForm } from "../project-model.ts";
import { createFormDriver } from "./form-driver.ts";
import { startProgramHost } from "./program-host.ts";
import { runTests } from "./runner.ts";
import type { TestResult } from "./protocol.ts";

const raster = createRasterizer();

function documentAfterLauncher() {
  const p = documentProject();
  return {
    ...p,
    project: {
      ...p.project,
      startup: "f_note",
      app: {
        ...p.project.app,
        entries: p.project.app.entries.map((entry) => ({ ...entry, startup: "f_note" })),
        document: { ...p.project.app.document!, form: "f_note" },
      },
    },
    forms: [blankProject().forms[0]!, { ...p.forms[0]!, id: "f_note" }],
  };
}

for (const thread of ["main", "worker"] as const) {
  for (const preview of [false, true])
    test(`${thread}: explicit ${preview ? "preview" : "named form"} does not launch documents`, async () => {
      const p = documentAfterLauncher();
      const doc = setCode(
        p.forms[1]!.doc,
        `import "gui/form" for Form
class DocumentForm is Form {
  formLoad(e) { editor.value = document == null ? "plain" : "document" }
  editorInput(e) {}
}`,
      );
      const host = await startProgramHost(replaceForm(p, "f_note", doc), {
        thread,
        startup: { form: "DocumentForm" },
        stopBeforeLoad: preview,
      });
      try {
        expect(host.document()).toBeNull();
        expect(host.copies()).toEqual([]);
        expect([...host.fakes.files.map.keys()]).toEqual([]);
        expect(host.get("editor", "value")).toBe(preview ? "" : "plain");
      } finally {
        await host.dispose();
      }
    });

  test(`${thread}: generated drafts cancel or retain their inode in Trash, isolated from another host`, async () => {
    const a = await startProgramHost(documentAfterLauncher(), { thread });
    const b = await startProgramHost(documentAfterLauncher(), { thread });
    try {
      const first = createFormDriver(a, a.startupForm(), raster);
      const other = createFormDriver(b, b.startupForm(), raster);
      const doc = a.document()!;
      const path = doc.path;
      const id = a.fakes.documents.files.stat(path)!.id;
      expect(b.document()!.path).toBe(path);
      await first.type("editor", "keep in Trash");
      expect(other.documentValue()).toBe("");
      a.fakes.dialogs.answer("Delete this draft", "Cancel");
      await first.close();
      expect(first.isShown()).toBe(true);
      expect(a.fakes.files.exists(path)).toBe(true);
      a.fakes.dialogs.answer("Delete this draft", "Delete");
      await first.close();
      expect(first.isShown()).toBe(false);
      expect(a.fakes.files.exists(path)).toBe(false);
      expect(a.fakes.documents.files.readById(id)).toMatchObject({
        originalPath: path,
        body: "keep in Trash",
      });
      expect(b.fakes.files.exists(path)).toBe(true);
      await a.dispose();
      await other.type("editor", "still alive");
      await b.document()!.save();
      expect(b.fakes.files.read(path)).toBe("still alive");
      expect(other.isShown()).toBe(true);
    } finally {
      await a.dispose();
      await b.dispose();
    }
  });

  test(`${thread}: initial Load edits stay clean and closing silently removes the generated draft`, async () => {
    const p = documentAfterLauncher();
    const doc = setCode(
      p.forms[1]!.doc,
      p.forms[1]!.doc.code.replace(
        "editor.value = document.value",
        'document.set("from Load", "Load")\n    editor.value = document.value',
      ),
    );
    const host = await startProgramHost(replaceForm(p, "f_note", doc), { thread });
    try {
      const form = createFormDriver(host, host.startupForm(), raster);
      const document = host.document()!;
      expect(form.documentValue()).toBe("from Load");
      expect(document.edited).toBe(false);
      const path = document.path;
      await form.close();
      expect(host.messages).toEqual([]);
      expect(host.fakes.files.exists(path)).toBe(false);
      expect([...host.fakes.files.map.keys()].filter((p) => p.startsWith("/Home/Trash/"))).toEqual(
        [],
      );
    } finally {
      await host.dispose();
    }
  });

  test(`${thread}: a claimed open can drive a modal Load while document work is pending`, async () => {
    const p = documentAfterLauncher();
    const doc = setCode(
      p.forms[1]!.doc,
      p.forms[1]!.doc.code.replace(
        "editor.value = document.value",
        'if (document.value == "second") Forms.Form1.showDialog()\n    editor.value = document.value',
      ),
    );
    const firstPath = "/Home/Documents/one.wrench-doc";
    const secondPath = "/Home/Documents/two.wrench-doc";
    const host = await startProgramHost(replaceForm(p, "f_note", doc), {
      thread,
      documentPath: firstPath,
      files: new Map([
        [firstPath, "first"],
        [secondPath, "second"],
      ]),
    });
    try {
      host.modalClose("Form1");
      expect(await host.deliver({ kind: "open", paths: [secondPath] })).toBe(0);
      expect(host.copies().filter((form) => form.shown)).toHaveLength(2);
      expect(host.vm.errors()).toEqual([]);
    } finally {
      await host.dispose();
    }
  });

  for (const outcome of ["open", "fail", "end"] as const)
    test(`${thread}: claimed document ${outcome} observes a held file read without blocking End`, async () => {
      const createKind = documentKinds.makeDocumentKind;
      let deps!: documentKinds.KindDeps;
      const factory = spyOn(documentKinds, "makeDocumentKind").mockImplementation((...args) => {
        deps = args[3];
        return createKind(...args);
      });
      const firstPath = "/Home/Documents/one.wrench-doc";
      const secondPath = "/Home/Documents/two.wrench-doc";
      const host = await startProgramHost(documentAfterLauncher(), {
        thread,
        documentPath: firstPath,
        files: new Map([
          [firstPath, "first"],
          [secondPath, "second"],
        ]),
      }).finally(() => factory.mockRestore());
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const read = deps.readById;
      const blocked = spyOn(deps, "readById").mockImplementation(async (id) => {
        if (host.fakes.documents.files.pathFor(id) === secondPath) {
          entered.resolve();
          await release.promise;
          if (outcome === "fail") throw new Error("held read failed");
        }
        return read(id);
      });
      try {
        let delivered = false;
        const delivering = host
          .deliver({
            kind: "open",
            paths: outcome === "open" ? [secondPath, secondPath] : [secondPath],
          })
          .then((rc) => {
            delivered = true;
            return rc;
          });
        await entered.promise;
        // A real VM round trip completes while the service is still in I/O.
        // Merely waiting for the VM's queue would incorrectly finish deliver.
        expect(await host.vm.interpret("null")).toBe(0);
        expect(delivered).toBe(false);
        expect(host.copies().filter((form) => form.shown)).toHaveLength(1);
        if (outcome === "end") {
          await host.dispose();
          await delivering;
          expect(delivered).toBe(true);
          release.resolve();
          await Promise.all(host.fakes.documents.pending());
          expect(host.copies().filter((form) => form.shown)).toEqual([]);
        } else {
          release.resolve();
          expect(await delivering).toBe(0);
          expect(host.copies().filter((form) => form.shown)).toHaveLength(
            outcome === "open" ? 2 : 1,
          );
          expect(
            host.messages.filter((message) => message.includes("could not be opened")),
          ).toHaveLength(outcome === "fail" ? 1 : 0);
        }
      } finally {
        release.resolve();
        blocked.mockRestore();
        await host.dispose();
      }
    });

  test(`${thread}: document startup drives actual copies beyond the first design form`, async () => {
    const firstPath = "/Home/Documents/one.wrench-doc";
    const secondPath = "/Home/Documents/two.wrench-doc";
    const host = await startProgramHost(documentAfterLauncher(), {
      thread,
      documentPath: firstPath,
      files: new Map([
        [firstPath, "first"],
        [secondPath, "second"],
      ]),
    });
    try {
      expect(host.copies().filter((form) => form.shown)).toHaveLength(1);
      const first = createFormDriver(host, host.startupForm(), raster);
      expect(first.name).toBe("DocumentForm");
      expect(first.documentValue()).toBe("first");
      await host.deliver({ kind: "open", paths: [secondPath] });
      const copies = host.copies().filter((form) => form.shown);
      expect(copies).toHaveLength(2);
      const second = createFormDriver(host, copies[1]!.id, raster);
      expect(second).not.toBe(first);
      expect(second.name).toBe("DocumentForm");
      expect(second.documentValue()).toBe("second");
      await second.type("editor", "changed second");
      expect(second.documentValue()).toBe("changed second");
      expect(first.documentValue()).toBe("first");
      await host.deliver({ kind: "open", paths: [secondPath] });
      expect(host.copies().filter((form) => form.shown)).toHaveLength(2);
      expect(createFormDriver(host, copies[1]!.id, raster)).toBe(second);
      await first.close();
      expect(first.isShown()).toBe(false);
      expect(second.isShown()).toBe(true);
      expect(second.documentValue()).toBe("changed second");
    } finally {
      await host.dispose();
    }
  });

  test(`${thread}: document copies enforce their own container visibility`, async () => {
    const p = documentAfterLauncher();
    const grouped = addControl(p.forms[1]!.doc, "Box", {
      id: "c_group",
      name: "box",
      rect: { x: 0, y: 0, width: 300, height: 200 },
    }).doc;
    const doc = {
      ...grouped,
      controls: grouped.controls.map((c) =>
        c.name === "editor" ? { ...c, parent: "c_group" } : c,
      ),
    };
    const host = await startProgramHost(replaceForm(p, "f_note", doc), { thread });
    try {
      const form = createFormDriver(host, host.startupTarget(), raster);
      const group = host.controlId("box", host.startupTarget().id)!;
      host.type(group, "visible", false);
      const error = await form.type("editor", "hidden edit").then(
        () => null,
        (e) => e,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain("box is hidden");
      expect(form.documentValue()).toBe("");
    } finally {
      await host.dispose();
    }
  });

  test(`${thread}: claimed opens drain newly started document work to quiescence`, async () => {
    const original = documentKinds.makeDocumentKind;
    let deps!: documentKinds.KindDeps;
    let program!: Program;
    const factory = spyOn(documentKinds, "makeDocumentKind").mockImplementation((...args) => {
      program = args[0];
      deps = args[3];
      return original(...args);
    });
    const paths = ["one", "two", "three"].map((name) => `/Home/Documents/${name}.wrench-doc`);
    const host = await startProgramHost(documentAfterLauncher(), {
      thread,
      documentPath: paths[0],
      files: new Map(paths.map((path, i) => [path, String(i)])),
    }).finally(() => factory.mockRestore());
    const thirdRead = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const read = deps.readById;
    const blocked = spyOn(deps, "readById").mockImplementation(async (id) => {
      const path = host.fakes.documents.files.pathFor(id);
      if (path === paths[1]) deliverIntent(program, { kind: "open", paths: [paths[2]!] });
      if (path === paths[2]) {
        thirdRead.resolve();
        await release.promise;
      }
      return read(id);
    });
    try {
      let done = false;
      const delivery = host.deliver({ kind: "open", paths: [paths[1]!] }).then((rc) => {
        done = true;
        return rc;
      });
      await thirdRead.promise;
      expect(await host.vm.interpret("null")).toBe(0);
      expect(done).toBe(false);
      release.resolve();
      expect(await delivery).toBe(0);
      expect(host.copies().filter((copy) => copy.shown)).toHaveLength(3);
      expect(
        host
          .shownForms()
          .map((target) => target.window.document!.value)
          .sort(),
      ).toEqual(["0", "1", "2"]);
      expect(host.fakes.documents.pending()).toEqual([]);
    } finally {
      release.resolve();
      blocked.mockRestore();
      await host.dispose();
    }
  });

  test(`${thread}: a driver cannot follow a reused default form id after close and reopen`, async () => {
    const p = formAppProject();
    const doc = addControl(p.forms[0]!.doc, "Text", {
      id: "c_status",
      name: "status",
      rect: { x: 0, y: 0, width: 100, height: 24 },
    }).doc;
    const host = await startProgramHost(replaceForm(p, "f_1", doc), { thread });
    try {
      const old = createFormDriver(host, "Form1", raster);
      const oldWindow = host.formWindow("Form1");
      await old.close();
      expect(await host.showForm("Form1")).toBe(0);
      const fresh = createFormDriver(host, "Form1", raster);
      expect(host.formWindow("Form1")).not.toBe(oldWindow);
      expect(fresh).not.toBe(old);
      expect(old.isShown()).toBe(false);
      expect(fresh.isShown()).toBe(true);
      expect(() => old.lookup("status")).toThrow("closed");
      expect(() => old.documentValue()).toThrow("closed");
      const error = await old.close().then(
        () => null,
        (value: unknown) => value,
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain("closed");
      expect(fresh.isShown()).toBe(true);
    } finally {
      await host.dispose();
    }
  });
}

test("TestRun.start returns the actual generated document form beyond the first design", async () => {
  const results: TestResult[] = [];
  await runTests({
    project: documentAfterLauncher(),
    files: [
      {
        id: "t_document",
        name: "DocumentDriver",
        code: `import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Document") {|it|
  it.should("drive the generated copy") {
    var form = TestRun.start()
    Expect.value(form.name).toEqual("DocumentForm")
    Expect.value(form.shown).toBe(true)
    form.type("editor", "a real document")
    Expect.value(form.documentValue).toEqual("a real document")
  }
}
`,
      },
    ],
    onResult: (result) => results.push(result),
  }).done;
  expect(
    results.map((result) => ({ status: result.status, failure: result.failure?.message })),
  ).toEqual([{ status: "pass", failure: undefined }]);
});
