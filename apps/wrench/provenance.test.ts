import { expect, spyOn, test } from "bun:test";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import * as permissions from "../../sdk/system/scripting/internal/permissions.ts";
import {
  noteScriptEdited,
  wasWrittenHere,
} from "../../sdk/system/scripting/internal/script-run.ts";
import {
  addModule,
  blankProject,
  serializeProject,
  setModuleCode,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import {
  agreeTo,
  askToRun,
  changeByScript,
  changeFromElsewhere,
  editByScript,
  noteSave,
  readRunText,
  readUnasked,
  standsFor,
  takeCode,
  type Provenance,
} from "./provenance.ts";

const fresh = (): Provenance => ({
  saved: "mine",
  changedElsewhere: false,
  ownText: null,
  scripts: [],
  unasked: false,
  allowedCode: new Map(),
  agreed: false,
  agreedLibraries: new Set(),
});

test("an edit made here is noted, and an unchanged save is not", () => {
  const entry = fresh();
  expect(noteSave(entry, "mine", false)).toBeNull();
  expect(noteSave(entry, "mine 2", false)).toEqual({ from: "mine", to: "mine 2" });
});

test("what a script put in is noted only once the user saves by hand", () => {
  const entry = fresh();
  changeByScript(entry, "Tidy");
  expect(noteSave(entry, "mine + script", false)).toBeNull();
  changeByScript(entry, "Tidy");
  expect(noteSave(entry, "mine + script 2", false)).toBeNull();
  // Nor is an edit after it, saved by itself.
  expect(noteSave(entry, "mine + script 3", false)).toBeNull();
  // The file is as it was saved already; the user's Save still counts.
  expect(noteSave(entry, "mine + script 3", true)).toEqual({ from: "mine", to: "mine + script 3" });
  expect(noteSave(entry, "mine + script 3", true)).toBeNull();
});

test("the user's Save makes the project theirs again, whatever was saved by itself before", async () => {
  const storage = bindTestStorage(new Map());
  const answers = spyOn(permissions, "loadPermissions").mockResolvedValue([]);
  try {
    const entry = { ...fresh(), saved: "" };
    const save = async (body: string, byHand = false) => {
      const edit = noteSave(entry, body, byHand);
      if (edit) await noteScriptEdited("book", edit.from, edit.to);
      return wasWrittenHere({ text: body });
    };
    expect(await save("mine")).toBe(true);
    changeByScript(entry, "Tidy");
    expect(await save("mine + script")).toBe(false);
    expect(await save("mine + script, typed")).toBe(false);
    expect(await save("mine + script, typed", true)).toBe(true);
    expect(await save("mine + script, typed on")).toBe(true);
    changeFromElsewhere(entry);
    expect(await save("theirs")).toBe(false);
    changeByScript(entry, "Tidy");
    expect(await save("theirs + script")).toBe(false);
    expect(await save("theirs + script", true)).toBe(false);
    expect(entry.unasked).toBe(true);
  } finally {
    answers.mockRestore();
    storage();
  }
});

test("a script's edit that changes nothing is not noted, and one that does is", () => {
  const entry = { ...fresh(), agreed: true };
  let text = "mine";
  const edit = (change: () => string) => editByScript(entry, "Tidy", () => text, change);
  const before = { ...entry };
  expect(() =>
    edit(() => {
      throw new Error("There is no control type Spaceship.");
    }),
  ).toThrow("Spaceship");
  expect(edit(() => "as it was")).toBe("as it was");
  expect(entry).toEqual(before);
  // What the edit sets going finds it changed already.
  const seen = edit(() => {
    text = "mine + script";
    return String(entry.unasked);
  });
  expect(seen).toBe("true");
  expect(entry).toMatchObject({ unasked: true, agreed: false, ownText: "mine", scripts: ["Tidy"] });
  // One that fails halfway has changed it.
  const half = fresh();
  expect(() =>
    editByScript(
      half,
      "Tidy",
      () => text,
      () => {
        text = "half";
        throw new Error("no more");
      },
    ),
  ).toThrow("no more");
  expect(half.unasked).toBe(true);
});

test("code put in while the running program is busy waits for the question", () => {
  const entry = fresh();
  const mine = new Map([["form", "mine"]]);
  expect(takeCode(entry, mine)).toBe(mine);
  changeByScript(entry, "Tidy");
  expect(takeCode(entry, new Map([["form", "script's"]]))).toBe(mine);
  entry.unasked = false;
  const asked = new Map([["form", "asked about"]]);
  expect(takeCode(entry, asked)).toBe(asked);
});

test("a peer's change is not taken by a save, before or after a script's", () => {
  for (const change of [
    [changeFromElsewhere, changeByScript],
    [changeByScript, changeFromElsewhere],
  ]) {
    const entry = fresh();
    for (const step of change) step(entry, "Tidy");
    expect(noteSave(entry, "theirs", true)).toBeNull();
    expect(entry.ownText).toBeNull();
  }
});

test("the scripts that changed it are known until the user saves by hand", () => {
  const entry = fresh();
  for (const script of ["Tidy", "", "Tidy"]) changeByScript(entry, script);
  noteSave(entry, "mine + script", false);
  noteSave(entry, "mine + script, typed", false);
  changeFromElsewhere(entry);
  expect(entry.scripts).toEqual(["Tidy", ""]);
  noteSave(entry, "mine + script, typed", true);
  expect(entry.scripts).toEqual([]);
});

test("a running program gets what somebody else changed only when asked", () => {
  const entry = fresh();
  noteSave(entry, "mine 2", false);
  expect(entry.unasked).toBe(false);
  changeByScript(entry, "Tidy");
  noteSave(entry, "mine + script", false);
  expect(entry.unasked).toBe(true);
  // The user's own Save takes a script's change, and not a partner's.
  noteSave(entry, "mine + script", true);
  expect(entry.unasked).toBe(false);
  changeFromElsewhere(entry);
  noteSave(entry, "theirs", true);
  expect(entry.unasked).toBe(true);
});

/** A project of one module with this code. */
function project(code: string): ProjectDoc {
  const added = addModule({ ...blankProject(), forms: [] });
  return setModuleCode(added.project, added.id, code);
}
const CONTACTS = serializeProject(project('import "Names.wrench" for Names\nclass Contacts {}'));
const NAMES = serializeProject(project("class Names {}"));

/** A project that imports a library with one of its own, and what is asked
 *  about when only `mine` is the user's. */
async function started(mine: readonly string[] | null, shipped: readonly string[] = []) {
  const files: Record<string, string> = {
    "/Home/Contacts.wrench": CONTACTS,
    "/Home/Names.wrench": NAMES,
  };
  const book = project(
    'import "Contacts.wrench" for Contacts\nimport "Gone.wrench" for Gone\nclass Main {}',
  );
  const text = serializeProject(book);
  const run = await readRunText(
    { text, project: book, path: "/Home/Book.wrench" },
    (path) => Promise.resolve(files[path] ?? null),
    (path) => Promise.resolve(shipped.includes(path)),
  );
  const asked: (string | null)[] = [];
  await askToRun(
    run,
    (_path, part) => Promise.resolve(mine !== null && [text, ...mine].includes(part)),
    (path) => {
      asked.push(path);
      // What is on disk moves on while the user reads the question.
      files["/Home/Names.wrench"] = "changed";
      return Promise.resolve();
    },
  );
  return { run, asked };
}

test("a start asks about the project and every library that is not the user's", async () => {
  expect((await started(null)).asked).toEqual([
    null,
    "/Home/Contacts.wrench",
    "/Home/Names.wrench",
  ]);
  expect((await started([CONTACTS])).asked).toEqual(["/Home/Names.wrench"]);
  expect((await started([CONTACTS, NAMES])).asked).toEqual([]);
  expect((await started([CONTACTS], ["/Home/Names.wrench"])).asked).toEqual([]);
});

test("a run has the texts that were asked about, whatever the files say by then", async () => {
  const { run } = await started(null);
  expect(run.files).toEqual({
    "/Home/Contacts.wrench": CONTACTS,
    "/Home/Names.wrench": NAMES,
    "/Home/Gone.wrench": null,
  });
  expect(Object.keys(run.imported)).toEqual(["/Home/Contacts.wrench", "/Home/Names.wrench"]);
});

test("a start that is refused stops at the first no", async () => {
  const refused = new Error("no");
  const asked: (string | null)[] = [];
  const { run } = await started(null);
  const start = askToRun(
    run,
    () => Promise.resolve(false),
    (path) => {
      asked.push(path);
      return Promise.reject(refused);
    },
  );
  expect(await start.catch((error: unknown) => error)).toBe(refused);
  expect(asked).toEqual([null]);
});

test("one yes is for that text, until somebody else changes it", async () => {
  const { run } = await started(null);
  const entry = fresh();
  entry.unasked = true;
  // It changed while the question was open: its libraries only.
  agreeTo(entry, run, "changed");
  expect([entry.agreed, entry.unasked]).toEqual([false, true]);
  expect([...entry.agreedLibraries]).toEqual([CONTACTS, NAMES]);
  agreeTo(entry, run, run.text);
  expect([entry.agreed, entry.unasked]).toEqual([true, false]);
  noteSave(entry, "typed on", false);
  expect(entry.agreed).toBe(true);
  changeByScript(entry, "Tidy");
  expect(entry.agreed).toBe(false);
  agreeTo(entry, run, run.text);
  changeFromElsewhere(entry);
  expect(entry.agreed).toBe(false);
});

test("what starts by itself runs only what nobody has to be asked about", async () => {
  const { run } = await started(null);
  const entry = { ...fresh(), saved: run.text };
  const may = (...known: string[]) =>
    readUnasked(
      entry,
      () => run.text,
      () => Promise.resolve(run),
      (_path, text) => Promise.resolve(known.includes(text)),
    );
  expect(await may(run.text, CONTACTS, NAMES)).toBe(run);
  expect(await may(run.text, CONTACTS)).toBeNull();
  expect(await may(CONTACTS, NAMES)).toBeNull();
});

test("an edit that is not saved yet stands as the file does, and a script's by itself", () => {
  const entry = fresh();
  expect(standsFor(entry, "mine, typed")).toBe("mine");
  changeByScript(entry, "Tidy");
  expect(standsFor(entry, "mine + script")).toBe("mine + script");
  noteSave(entry, "mine + script", false);
  expect(standsFor(entry, "mine + script, typed")).toBe("mine + script");
});

test("a change that comes while it is looked at is looked at too", async () => {
  const { run } = await started(null);
  const entry = { ...fresh(), saved: run.text };
  let now = run.text;
  const read = () => Promise.resolve({ ...run, text: now, imported: {} });
  const answered: string[] = [];
  const looked = readUnasked(
    entry,
    () => now,
    read,
    (_path, text) => {
      const yes = text === run.text;
      if (!answered.length) {
        changeFromElsewhere(entry);
        now = "somebody else's";
      }
      answered.push(text);
      return Promise.resolve(yes);
    },
  );
  expect(await looked).toBeNull();
  expect(answered).toEqual([run.text, "somebody else's"]);
});
