import { describe, expect, test } from "bun:test";
import { Window } from "../../gui/internal/widgets/window.ts";
import { attachDocument, documentOf } from "../../gui/internal/document.ts";
import {
  decodeDocument,
  documentCfgFor,
  encodeDocument,
  openDocumentFile,
  type DocumentFileDeps,
} from "./document-runtime.ts";
import type { DocumentSpec } from "./project-model.ts";

const SPEC: DocumentSpec = {
  form: "f_jot",
  label: "Jotter",
  type: "jot",
  icon: "note",
  content: "text",
  share: false,
  exports: [],
};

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
  const writes: { body: string; window?: Window }[] = [];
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
  const open = await openDocumentFile(files.deps, SPEC, "droplet:Jotter", "7", () => win, {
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

describe("the app's document block (project-model)", () => {
  test("round-trips, only what is not a default written", async () => {
    const { appSpecRecord, parseAppSpec } = await import("./project-model.ts");
    const spec = parseAppSpec({
      document: {
        form: "f_jot",
        label: "Jotter",
        type: "jot",
        icon: "note",
        exports: ["md", "md"],
      },
    });
    expect(spec.document).toEqual({ ...SPEC, exports: ["md"] });
    expect(appSpecRecord(spec)).toEqual({
      document: { form: "f_jot", label: "Jotter", type: "jot", icon: "note", exports: ["md"] },
    });
    expect(parseAppSpec(null).document).toBeNull();
  });
  test("refuses what cannot be one", async () => {
    const { parseAppSpec } = await import("./project-model.ts");
    const bad = (document: unknown) => {
      try {
        parseAppSpec({ document });
      } catch (e) {
        return (e as Error).message;
      }
      return "";
    };
    expect(bad({ form: "f_jot", label: "a/b", type: "jot" })).toContain("with no slashes");
    expect(bad({ form: "f_jot", label: "J", type: "Not a type" })).toContain("is not a file type");
    expect(bad({ form: "f_jot", label: "J", type: "jot", content: "xml" })).toContain(
      "content must be text or json",
    );
  });
});
