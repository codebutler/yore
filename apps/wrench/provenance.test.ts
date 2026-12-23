import { expect, test } from "bun:test";
import {
  addModule,
  blankProject,
  serializeProject,
  setModuleCode,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import {
  askToRun,
  changeByScript,
  changeFromElsewhere,
  noteSave,
  readRunText,
  type Provenance,
} from "./provenance.ts";

const fresh = (): Provenance => ({
  saved: "mine",
  changedElsewhere: false,
  ownText: null,
  scripts: [],
  unasked: false,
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
  // An edit after it starts from text that was never noted.
  expect(noteSave(entry, "mine + script 3", false)).toEqual({
    from: "mine + script 2",
    to: "mine + script 3",
  });
  // The file is as it was saved already; the user's Save still counts.
  expect(noteSave(entry, "mine + script 3", true)).toEqual({ from: "mine", to: "mine + script 3" });
  expect(noteSave(entry, "mine + script 3", true)).toBeNull();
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
