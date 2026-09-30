import { describe, expect, test } from "bun:test";
import { Window } from "../../gui/internal/widgets/window.ts";
import { attachDocument, documentOf } from "../../gui/internal/document.ts";
import {
  decodeDocument,
  documentCfgFor,
  documentSpecRecord,
  encodeDocument,
  openDocumentFile,
  parseDocumentSpec,
  type DocumentFileDeps,
} from "./document-runtime.ts";

const SPEC = parseDocumentSpec({ form: "Jot", label: "Jotter", type: "jot", icon: "note" }).spec!;

describe("the document block", () => {
  test("parses with defaults and writes back only what is not one", () => {
    expect(SPEC).toEqual({
      form: "Jot",
      label: "Jotter",
      type: "jot",
      icon: "note",
      content: "text",
      share: false,
      exports: [],
    });
    expect(documentSpecRecord(SPEC)).toEqual({
      form: "Jot",
      label: "Jotter",
      type: "jot",
      icon: "note",
    });
    expect(parseDocumentSpec(null)).toEqual({ spec: null, problems: [] });
  });
  test("says what is wrong", () => {
    expect(
      parseDocumentSpec({ form: "1x", label: "a/b", type: "Jot", content: "xml", exports: "md" })
        .problems,
    ).toEqual([
      "document.form: the name of a form of the project",
      "document.label: a name, with no slashes",
      "document.type: lowercase letters, digits and dashes",
      'document.content: "text" or "json"',
      "document.exports: a list of formats (md, html…)",
    ]);
  });
});

test("content: text as it is; JSON parsed, an empty file an empty map, a broken one an error", () => {
  expect(decodeDocument("text", "hi")).toBe("hi");
  expect(decodeDocument("json", "")).toEqual({});
  expect(decodeDocument("json", '{"a":[1,2]}')).toEqual({ a: [1, 2] });
  expect(() => decodeDocument("json", "{oops")).toThrow();
  expect(encodeDocument("json", { a: 1 })).toBe('{"a":1}');
});

test("the cfg: the app's folders, type and icon; opening and the form's menus go to the app", async () => {
  const opened: string[] = [];
  const cfg = documentCfgFor(SPEC, "droplet:Jotter", {
    open: async (p) => (opened.push(p), true),
    menuItems: () => [],
  });
  expect(cfg).toMatchObject({
    type: "jot",
    appLabel: "Jotter",
    fileIcon: "px-note",
    draftBody: { type: "jot", creator: "droplet:Jotter", body: "" },
  });
  await cfg.open("/Home/Documents/Jotter/a.jot");
  expect(opened).toEqual(["/Home/Documents/Jotter/a.jot"]);
});

function fakeFiles(body: string) {
  const writes: { body: string; window: Window }[] = [];
  const timers: (() => void)[] = [];
  let edited = false;
  let follower: { onPath(p: string): void; onGone(): void } | null = null;
  const deps: DocumentFileDeps = {
    readById: async () => ({ body }),
    writeById: async (_id, rec, opts) =>
      void writes.push({ body: String(rec.body), window: opts.window }),
    pathFor: async () => "/Home/Library/Jotter/Drafts/Draft.jot",
    follow: (_id, on) => {
      follower = on;
      return () => (follower = null);
    },
    isDraftPath: (p) => p.includes("/Drafts/"),
    markEdited: () => (edited = true),
    isEdited: () => edited,
    setTimeout: (fn) => timers.push(fn),
    clearTimeout: () => {},
  };
  return { deps, writes, timers, follower: () => follower };
}

test("a document: the file's value; set records a step, marks it edited and saves (debounced)", async () => {
  const files = fakeFiles("first");
  const win = new Window();
  const steps: string[] = [];
  let gone = false;
  const open = await openDocumentFile(files.deps, SPEC, "droplet:Jotter", "7", win, {
    onGone: () => (gone = true),
    step: (label) => steps.push(label),
  });
  const doc = open.document;
  attachDocument(win, doc);
  expect(win.document).toBe(doc);
  expect(documentOf(new Window())).toBeNull();
  expect([doc.value, doc.name, doc.isDraft, doc.edited]).toEqual([
    "first",
    "Draft.jot",
    true,
    false,
  ]);

  const heard: [unknown, boolean][] = [];
  doc.onChange((e) => heard.push([e.value, e.local]));
  doc.set("second", "Typing");
  expect(heard).toEqual([["second", true]]);
  expect([doc.edited, steps]).toEqual([true, ["Typing"]]);
  expect(files.writes).toEqual([]);
  // The pause elapses: one write, joining the window's file session.
  files.timers.at(-1)!();
  await Promise.resolve();
  expect(files.writes).toEqual([{ body: "second", window: win }]);

  // It follows the file; a rename promotes the draft.
  const moves: string[] = [];
  doc.onPathChange((e) => moves.push(e.path));
  files.follower()!.onPath("/Home/Documents/Jotter/Shopping.jot");
  expect([doc.path, doc.isDraft, moves]).toEqual([
    "/Home/Documents/Jotter/Shopping.jot",
    false,
    ["/Home/Documents/Jotter/Shopping.jot"],
  ]);
  files.follower()!.onGone();
  expect(gone).toBe(true);

  // Closing flushes what is pending, then stops following.
  doc.set("third");
  await open.close();
  expect(files.writes.at(-1)!.body).toBe("third");
  expect(files.follower()).toBeNull();
});
