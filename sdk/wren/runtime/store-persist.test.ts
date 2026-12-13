import { required as strictFixture } from "../../std/testing/required.ts";
// lib/store's persist on a running program: the file a Store keeps its
// records in may sit in a folder that is not there yet (a Store kept under
// the user's Library); the first save makes it, and any folder above it.

import { expect, test } from "bun:test";
import { createFakes } from "./testing/fakes.ts";
import { blankForm, setCode } from "./form-model.ts";
import { blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { startTestRun } from "./test-run.ts";
import { vfsAppDataFolder } from "../../system/files/internal/vfs-folders.ts";

test("a Store's first save makes the folders its file needs", async () => {
  let doc = blankForm();
  doc = {
    ...doc,
    tray: [
      {
        id: "t_notes",
        kind: "Store",
        name: "notes",
        of: "Note",
        props: { persist: "/Home/Library/Notes App/Saved/notes.json" },
      },
    ],
  };
  doc = setCode(doc, 'import "gui/toolkit" for Window\nclass Window1 is Window {}\n');
  const p: ProjectDoc = {
    ...replaceForm(blankProject(), "f_1", doc),
    records: [
      { id: "r_note", name: "Note", fields: [{ name: "text", type: "String" }], rules: [] },
    ],
  };
  const fakes = createFakes();
  const run = await startTestRun(p, { fakes });
  try {
    await run.vm.interpret('Windows.Window1.notes.add(Note.new("milk"))', { library: true });
    await run.settled();
    const save = run.timers().find((t) => t.kind === "after");
    expect(save).toBeDefined();
    await run.tick(strictFixture(save, "expected save").id);
    expect(run.vm.errors()).toEqual([]);
    expect(fakes.files.type("/Home/Library/Notes App")).toBe("folder");
    expect(fakes.files.type("/Home/Library/Notes App/Saved")).toBe("folder");
    expect(fakes.files.read("/Home/Library/Notes App/Saved/notes.json")).toContain("milk");
  } finally {
    await run.vm.dispose();
  }
});

test("a designed Store's relative Persist path is in the run's own data folder", async () => {
  let doc = blankForm();
  doc = {
    ...doc,
    tray: [
      {
        id: "t_notes",
        kind: "Store",
        name: "notes",
        of: "Note",
        props: { persist: "notes.json" },
      },
    ],
  };
  doc = setCode(doc, 'import "gui/toolkit" for Window\nclass Window1 is Window {}\n');
  const base = replaceForm(blankProject(), "f_1", doc);
  const p: ProjectDoc = {
    ...base,
    project: { ...base.project, name: "Jotter" },
    records: [
      { id: "r_note", name: "Note", fields: [{ name: "text", type: "String" }], rules: [] },
    ],
  };
  const fakes = createFakes();
  const run = await startTestRun(p, { fakes });
  try {
    await run.vm.interpret('Windows.Window1.notes.add(Note.new("milk"))', { library: true });
    await run.settled();
    const save = run.timers().find((t) => t.kind === "after");
    await run.tick(strictFixture(save, "expected save").id);
    expect(run.vm.errors()).toEqual([]);
    // A test run is no app: its data folder is named after the project in
    // the scripting service's, never a real app's.
    expect(fakes.files.read(`${vfsAppDataFolder("scripts")}/Data/Jotter/notes.json`)).toContain(
      "milk",
    );
  } finally {
    await run.vm.dispose();
  }
});
