import { required as strictFixture } from "../../../std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import * as documentKinds from "../../../lib/documents/internal/kind.ts";
import { deliverIntent, type Program } from "../../../system/program/internal/program.ts";
import { createRasterizer } from "../../../platform/drawing/raster.ts";
import { addControl, setCode, setBind } from "../form-model.ts";
import {
  addUserControl,
  blankProject,
  documentProject,
  formAppProject,
  replaceForm,
} from "../project-model.ts";
import { copyObjectId } from "../form-copies.ts";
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
        document: {
          ...strictFixture(p.project.app.document, "expected p.project.app.document"),
          form: "f_note",
        },
      },
    },
    forms: [
      strictFixture(blankProject().forms[0], "expected blankProject().forms[0]"),
      { ...strictFixture(p.forms[0], "expected p.forms[0]"), id: "f_note" },
    ],
  };
}

for (const thread of ["main", "worker"] as const) {
  for (const preview of [false, true])
    test(`${thread}: explicit ${preview ? "preview" : "named form"} does not launch documents`, async () => {
      const p = documentAfterLauncher();
      const doc = setCode(
        strictFixture(p.forms[1], "expected p.forms[1]").doc,
        `import "gui/toolkit" for Window
class DocumentWindow is Window {
  windowLoad(e) { editor.value = document == null ? "plain" : "document" }
  editorInput(e) {}
}`,
      );
      const host = await startProgramHost(replaceForm(p, "f_note", doc), {
        thread,
        startup: { form: "DocumentWindow" },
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
      const doc = strictFixture(a.document(), "expected a.document()");
      const path = doc.path;
      const id = strictFixture(
        a.fakes.documents.files.stat(path),
        "expected a.fakes.documents.files.stat(path)",
      ).id;
      expect(strictFixture(b.document(), "expected b.document()").path).toBe(path);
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
      await strictFixture(b.document(), "expected b.document()").save();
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
      strictFixture(p.forms[1], "expected p.forms[1]").doc,
      strictFixture(p.forms[1], "expected p.forms[1]").doc.code.replace(
        "editor.value = document.value",
        'document.set("from Load", "Load")\n    editor.value = document.value',
      ),
    );
    const host = await startProgramHost(replaceForm(p, "f_note", doc), { thread });
    try {
      const form = createFormDriver(host, host.startupForm(), raster);
      const document = strictFixture(host.document(), "expected host.document()");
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
      strictFixture(p.forms[1], "expected p.forms[1]").doc,
      strictFixture(p.forms[1], "expected p.forms[1]").doc.code.replace(
        "editor.value = document.value",
        'if (document.value == "second") Windows.Window1.showDialog()\n    editor.value = document.value',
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
      host.modalClose("Window1");
      expect(await host.deliver({ kind: "open", paths: [secondPath] })).toBe(0);
      expect(host.copies().filter((form) => form.shown)).toHaveLength(2);
      expect(host.vm.errors()).toEqual([]);
    } finally {
      await host.dispose();
    }
  });

  test(`${thread}: an app that only views files asks for one with the Open dialog`, async () => {
    const base = documentAfterLauncher();
    const p = {
      ...base,
      project: {
        ...base.project,
        app: {
          ...base.project.app,
          openExts: ["pak"],
          document: {
            ...strictFixture(base.project.app.document, "expected base.project.app.document"),
            type: "",
            content: "view" as const,
          },
        },
      },
    };
    const doc = setCode(
      strictFixture(p.forms[1], "expected p.forms[1]").doc,
      `import "gui/toolkit" for Window
class DocumentWindow is Window {
  windowLoad(e) { editor.value = "%(document.path) %(document.value)" }
  editorInput(e) {}
}`,
    );
    const path = "/Home/Data.pak";
    const host = await startProgramHost(replaceForm(p, "f_note", doc), {
      thread,
      answers: [path],
      files: new Map([[path, "PACK"]]),
    });
    try {
      expect(host.messages).toEqual(["the open-file dialog"]);
      expect(host.document()?.path).toBe(path);
      expect(createFormDriver(host, host.startupForm(), raster).documentValue()).toBeNull();
      expect(host.copies().filter((form) => form.shown)).toHaveLength(1);
      expect([...host.fakes.files.map.keys()]).toEqual([path]);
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
      }).finally(() => {
        factory.mockRestore();
      });
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      const read = deps.readById;
      const blocked = spyOn(deps, "readById").mockImplementation(async (id) => {
        if (host.fakes.documents.files.pathFor(id) === secondPath) {
          entered.resolve(undefined);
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
          release.resolve(undefined);
          await Promise.all(host.fakes.documents.pending());
          expect(host.copies().filter((form) => form.shown)).toEqual([]);
        } else {
          release.resolve(undefined);
          expect(await delivering).toBe(0);
          expect(host.copies().filter((form) => form.shown)).toHaveLength(
            outcome === "open" ? 2 : 1,
          );
          expect(
            host.messages.filter((message) => message.includes("could not be opened")),
          ).toHaveLength(outcome === "fail" ? 1 : 0);
        }
      } finally {
        release.resolve(undefined);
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
      expect(first.name).toBe("DocumentWindow");
      expect(first.documentValue()).toBe("first");
      await host.deliver({ kind: "open", paths: [secondPath] });
      const copies = host.copies().filter((form) => form.shown);
      expect(copies).toHaveLength(2);
      const second = createFormDriver(
        host,
        strictFixture(copies[1], "expected copies[1]").id,
        raster,
      );
      expect(second).not.toBe(first);
      expect(second.name).toBe("DocumentWindow");
      expect(second.documentValue()).toBe("second");
      await second.type("editor", "changed second");
      expect(second.documentValue()).toBe("changed second");
      expect(first.documentValue()).toBe("first");
      await host.deliver({ kind: "open", paths: [secondPath] });
      expect(host.copies().filter((form) => form.shown)).toHaveLength(2);
      expect(
        createFormDriver(host, strictFixture(copies[1], "expected copies[1]").id, raster),
      ).toBe(second);
      await first.close();
      expect(first.isShown()).toBe(false);
      expect(second.isShown()).toBe(true);
      expect(second.documentValue()).toBe("changed second");
    } finally {
      await host.dispose();
    }
  });

  test(`${thread}: shown names include generated copies once in adoption order`, async () => {
    const first = "/Home/Documents/first.wrench-doc";
    const second = "/Home/Documents/second.wrench-doc";
    const host = await startProgramHost(documentAfterLauncher(), {
      thread,
      documentPath: first,
      files: new Map([
        [first, "one"],
        [second, "two"],
      ]),
    });
    try {
      expect(host.shown()).toEqual(["DocumentWindow"]);
      expect(host.loaded()).toEqual(["DocumentWindow"]);
      await host.showForm("Window1");
      await host.deliver({ kind: "open", paths: [second] });
      expect(host.shownForms()).toHaveLength(3);
      expect(host.shown()).toEqual(["DocumentWindow", "Window1"]);
      expect(host.loaded()).toEqual(["DocumentWindow", "Window1"]);
      await host.close(host.startupTarget().id);
      expect(host.shown()).toEqual(["Window1", "DocumentWindow"]);
      expect(host.loaded()).toEqual(["Window1", "DocumentWindow"]);
    } finally {
      await host.dispose();
    }
  });

  test(`${thread}: startup aliases beat conflicting loaded launcher controls`, async () => {
    let p = documentAfterLauncher();
    const launcher = addControl(strictFixture(p.forms[0], "expected p.forms[0]").doc, "TextArea", {
      id: "c_launcher_editor",
      name: "editor",
      rect: { x: 0, y: 0, width: 100, height: 40 },
    }).doc;
    p = replaceForm(p, "f_1", launcher);
    p = replaceForm(
      p,
      "f_note",
      setCode(
        strictFixture(p.forms[1], "expected p.forms[1]").doc,
        strictFixture(p.forms[1], "expected p.forms[1]").doc.code.replace(
          "class DocumentWindow is Window {",
          "class DocumentWindow is Window {\n  construct new() { Windows.Window1.show() }",
        ),
      ),
    );
    const path = "/Home/Documents/alias.wrench-doc";
    const host = await startProgramHost(p, {
      thread,
      documentPath: path,
      files: new Map([[path, "document"]]),
    });
    try {
      expect(host.get("editor", "value")).toBe("document");
      expect(host.get("Window1.editor", "value")).toBe("");
      expect(host.get("DocumentWindow.editor", "value")).toBe("document");
      await host.input("editor", "copy edit");
      expect(strictFixture(host.document(), "expected host.document()").value).toBe("copy edit");
      expect(host.get("c_launcher_editor", "value")).toBe("");
    } finally {
      await host.dispose();
    }
  });

  test(`${thread}: copied UserControl and Repeater parents follow their actual placement`, async () => {
    let p = addUserControl(documentAfterLauncher(), "u_part").project;
    const unit = strictFixture(p.userControls[0], "expected p.userControls[0]");
    let part = addControl(unit.doc, "Box", {
      id: "c_inner",
      name: "inner",
      rect: { x: 0, y: 0, width: 200, height: 100 },
    }).doc;
    part = addControl(part, "Text", {
      id: "c_text",
      name: "label",
      parent: "c_inner",
      rect: { x: 0, y: 0, width: 100, height: 20 },
    }).doc;
    part = addControl(part, "Repeater", {
      id: "c_rep",
      name: "rep",
      parent: "c_inner",
      rect: { x: 0, y: 20, width: 200, height: 80 },
    }).doc;
    part = addControl(part, "Box", {
      id: "c_row",
      name: "rowBox",
      parent: "c_rep",
      rect: { x: 0, y: 0, width: 200, height: 30 },
    }).doc;
    part = addControl(part, "Text", {
      id: "c_leaf",
      name: "leaf",
      parent: "c_row",
      rect: { x: 0, y: 0, width: 100, height: 20 },
    }).doc;
    part = setBind(part, "c_rep", "items", { formula: '["one"]' });
    p = { ...p, userControls: [{ ...unit, doc: part }] };
    let doc = addControl(strictFixture(p.forms[1], "expected p.forms[1]").doc, "Box", {
      id: "c_outer",
      name: "outer",
      rect: { x: 0, y: 0, width: 300, height: 200 },
    }).doc;
    doc = addControl(doc, unit.doc.form.name, {
      id: "c_part",
      name: "part",
      parent: "c_outer",
      rect: { x: 0, y: 0, width: 200, height: 100 },
    }).doc;
    const host = await startProgramHost(replaceForm(p, "f_note", doc), { thread });
    try {
      const fid = host.startupTarget().id;
      const id = (local: string) => copyObjectId(fid, local);
      expect(host.parentOf(id("c_part/c_text"))?.id).toBe(id("c_part/c_inner"));
      expect(host.parentOf(id("c_part/c_inner"))?.id).toBe(id("c_part"));
      expect(host.parentOf(id("c_part"))?.id).toBe(id("c_outer"));
      const rows = host.rows(id("c_part/c_rep"));
      expect(rows).toHaveLength(1);
      expect(
        host.parentOf(
          strictFixture(strictFixture(rows[0], "expected rows[0]").leaf, "expected rows[0]!.leaf"),
        )?.id,
      ).toBe(strictFixture(rows[0], "expected rows[0]").rowBox);
      expect(
        host.parentOf(
          strictFixture(
            strictFixture(rows[0], "expected rows[0]").rowBox,
            "expected rows[0]!.rowBox",
          ),
        )?.id,
      ).toBe(id("c_part/c_rep"));
      // A test names what is inside a UserControl by the way there.
      expect(host.controlId("part.label", fid)).toBe(id("c_part/c_text"));
      expect(host.controlId("part.rep[0].leaf", fid)).toBe(
        strictFixture(strictFixture(rows[0], "expected rows[0]").leaf, "expected rows[0]!.leaf"),
      );
      for (const wrong of ["label", "part.leaf", "part.rep[1].leaf", "part.rep[0].label", "part."])
        expect(host.controlId(wrong, fid)).toBeNull();
    } finally {
      await host.dispose();
    }
  });

  test(`${thread}: document copies enforce their own container visibility`, async () => {
    const p = documentAfterLauncher();
    const grouped = addControl(strictFixture(p.forms[1], "expected p.forms[1]").doc, "Box", {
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
      const group = strictFixture(
        host.controlId("box", host.startupTarget().id),
        'expected host.controlId("box", host.startupTarget().id)',
      );
      host.type(group, "visible", false);
      const error = await form.type("editor", "hidden edit").then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) throw new Error("expected hidden edit error");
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
    }).finally(() => {
      factory.mockRestore();
    });
    const thirdRead = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const read = deps.readById;
    const blocked = spyOn(deps, "readById").mockImplementation(async (id) => {
      const path = host.fakes.documents.files.pathFor(id);
      if (path === paths[1])
        deliverIntent(program, {
          kind: "open",
          paths: [strictFixture(paths[2], "expected paths[2]")],
        });
      if (path === paths[2]) {
        thirdRead.resolve(undefined);
        await release.promise;
      }
      return read(id);
    });
    try {
      let done = false;
      const delivery = host
        .deliver({ kind: "open", paths: [strictFixture(paths[1], "expected paths[1]")] })
        .then((rc) => {
          done = true;
          return rc;
        });
      await thirdRead.promise;
      expect(await host.vm.interpret("null")).toBe(0);
      expect(done).toBe(false);
      release.resolve(undefined);
      expect(await delivery).toBe(0);
      expect(host.copies().filter((copy) => copy.shown)).toHaveLength(3);
      expect(
        host
          .shownForms()
          .map(
            (target) =>
              strictFixture(target.window.document, "expected target.window.document").value,
          )
          .sort((a, b) => {
            if (typeof a !== "string" || typeof b !== "string")
              throw new Error("expected document strings");
            const left = a;
            const right = b;
            return left < right ? -1 : left > right ? 1 : 0;
          }),
      ).toEqual(["0", "1", "2"]);
      expect(host.fakes.documents.pending()).toEqual([]);
    } finally {
      release.resolve(undefined);
      blocked.mockRestore();
      await host.dispose();
    }
  });

  test(`${thread}: a driver cannot follow a reused default form id after close and reopen`, async () => {
    const p = formAppProject();
    const doc = addControl(strictFixture(p.forms[0], "expected p.forms[0]").doc, "Text", {
      id: "c_status",
      name: "status",
      rect: { x: 0, y: 0, width: 100, height: 24 },
    }).doc;
    const host = await startProgramHost(replaceForm(p, "f_1", doc), { thread });
    try {
      const old = createFormDriver(host, "Window1", raster);
      const oldWindow = host.formWindow("Window1");
      await old.close();
      expect(await host.showForm("Window1")).toBe(0);
      const fresh = createFormDriver(host, "Window1", raster);
      expect(host.formWindow("Window1")).not.toBe(oldWindow);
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
    Expect.value(form.name).toEqual("DocumentWindow")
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
