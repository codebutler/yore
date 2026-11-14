import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { Window } from "../../gui/internal/widgets/window.ts";
import { attachDocument, documentOf } from "../../gui/internal/document.ts";
import {
  buildDocumentExport,
  decodeDocument,
  documentCfgFor,
  encodeDocument,
  openDocumentFile,
  openSharedDocument,
  type DocumentFileDeps,
} from "./document-runtime.ts";
import { createTestSessionHub } from "./test-session.ts";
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

test("the cfg: the app's folders, type and icon; opening goes to the app", async () => {
  const opened: string[] = [];
  const cfg = documentCfgFor(SPEC, "droplet:Jotter", {
    open: (p) => fixturePromise(() => (opened.push(p), true)),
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

function fakeFiles(initial: string) {
  let body = initial;
  const writes: { body: string; window?: Window }[] = [];
  const timers: (() => void)[] = [];
  let edited = false;
  let follower: { onPath(p: string): void; onGone(): void } | null = null;
  const deps: DocumentFileDeps = {
    readById: () => fixturePromise(() => ({ body })),
    writeById: (_id, rec, opts) =>
      fixturePromise(() => void writes.push({ body: String(rec.body), window: opts.window })),
    pathFor: () => fixturePromise(() => "/Home/Library/Jotter/Drafts/Draft.jot"),
    follow: (_id, on) => {
      follower = on;
      return () => (follower = null);
    },
    isDraftPath: (p) => p.includes("/Drafts/"),
    isWritable: (p) => p.startsWith("/Home/"),
    markEdited: () => (edited = true),
    isEdited: () => edited,
    setTimeout: (fn) => timers.push(fn),
    clearTimeout: () => {},
  };
  return {
    deps,
    writes,
    timers,
    follower: () => follower,
    setBody: (next: string) => (body = next),
  };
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
  requireFixture(
    files.timers.at(-1),
    "document-runtime.test.ts:109: expected files.timers.at(-1)",
  )();
  await Promise.resolve();
  expect(files.writes).toEqual([{ body: "second", window: win }]);

  // It follows the file; a rename promotes the draft.
  const moves: string[] = [];
  doc.onPathChange((e) => moves.push(e.path));
  requireFixture(
    files.follower(),
    "document-runtime.test.ts:114: expected files.follower()",
  ).onPath("/Home/Documents/Jotter/Shopping.jot");
  expect([doc.path, doc.isDraft, moves]).toEqual([
    "/Home/Documents/Jotter/Shopping.jot",
    false,
    ["/Home/Documents/Jotter/Shopping.jot"],
  ]);
  requireFixture(
    files.follower(),
    "document-runtime.test.ts:120: expected files.follower()",
  ).onGone();
  expect(gone).toBe(true);

  // Closing flushes what is pending, then stops following.
  doc.set("third");
  await open.close();
  expect(
    requireFixture(
      files.writes.at(-1),
      "document-runtime.test.ts:126: expected files.writes.at(-1)",
    ).body,
  ).toBe("third");
  expect(files.follower()).toBeNull();
});

test("history: typing is one step, a new label another; Undo puts the value back and saves", async () => {
  const files = fakeFiles("a");
  const win = new Window();
  const open = await openDocumentFile(files.deps, SPEC, "droplet:Jotter", "7", () => win);
  const doc = open.document;
  const heard: [unknown, boolean][] = [];
  doc.onChange((e) => heard.push([e.value, e.local]));
  doc.set("ab", "Typing");
  doc.set("abc", "Typing");
  doc.set("ABC", "Uppercase");
  const labels = () => open.history.timeline().steps.map((s) => s.label);
  expect(labels()).toEqual(["Typing", "Uppercase"]);
  expect(open.history.undo()).toBe(true);
  expect(doc.value).toBe("abc");
  expect(heard.at(-1)).toEqual(["abc", false]);
  expect(open.history.undo()).toBe(true);
  expect(doc.value).toBe("a");
  expect(open.history.redo()).toBe(true);
  expect(doc.value).toBe("abc");
  // Undo saves what it put back.
  requireFixture(
    files.timers.at(-1),
    "document-runtime.test.ts:152: expected files.timers.at(-1)",
  )();
  await Promise.resolve();
  expect(
    requireFixture(
      files.writes.at(-1),
      "document-runtime.test.ts:152: expected files.writes.at(-1)",
    ).body,
  ).toBe("abc");
  // Setting the same value is not a step.
  doc.set("abc", "Typing");
  expect(labels()).toEqual(["Typing", "Uppercase"]);
});

test("a JSON document's steps compare by content", async () => {
  const files = fakeFiles('{"n":1}');
  const open = await openDocumentFile(
    files.deps,
    { ...SPEC, content: "json" },
    "x",
    "7",
    () => null,
  );
  open.document.set({ n: 1 }, "Same");
  expect(open.history.timeline().steps).toEqual([]);
  open.document.set({ n: 2 }, "Bump");
  expect(open.history.undo()).toBe(true);
  expect(open.document.value).toEqual({ n: 1 });
});

test("revert: reads the restored file back, without a save or a new step", async () => {
  const files = fakeFiles("one");
  const open = await openDocumentFile(files.deps, SPEC, "x", "7", () => null);
  open.document.set("two", "Typing");
  expect(open.revert.enabled()).toBe(true);
  await open.revert.flush();
  expect(
    requireFixture(
      files.writes.at(-1),
      "document-runtime.test.ts:180: expected files.writes.at(-1)",
    ).body,
  ).toBe("two");
  // The chrome records its Restore step, restores the file, then applies.
  open.history.record("Restore");
  files.setBody("one");
  await open.revert.apply();
  expect(open.document.value).toBe("one");
  expect(open.history.timeline().steps.map((s) => s.label)).toEqual(["Typing", "Restore"]);
  const writes = files.writes.length;
  await open.flush();
  expect(files.writes.length).toBe(writes);
  // Undo goes back to before the restore.
  open.history.undo();
  expect(open.document.value).toBe("two");
});

describe("sharing (G7.3)", () => {
  const ADA = { pubkey: "a".repeat(64), screenName: "Ada" };
  const BOB = { pubkey: "b".repeat(64), screenName: "Bob" };
  const settle = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };

  test("a text document: the peer sees it, edits cross both ways, the host saves them", async () => {
    const hub = createTestSessionHub();
    const files = fakeFiles("eggs");
    const hostOpen = await openDocumentFile(files.deps, SPEC, "x", "7", () => null);
    const session = hub.sessions(ADA).host({ name: "Shopping", scheme: "jotter" });
    expect(session.invite.startsWith("jotter:join?")).toBe(true);
    hostOpen.attachSession(session);
    const host = hostOpen.document;
    const shares: boolean[] = [];
    host.onShareChange((e) => shares.push(e.sharing));
    expect([host.sharing, host.editable]).toEqual([true, true]);
    // Undo and Revert are off while it is shared.
    host.set("eggs, milk", "Typing");
    expect(hostOpen.history.canUndo()).toBe(false);
    expect(hostOpen.revert.enabled()).toBe(false);

    const peerOpen = openSharedDocument(SPEC, hub.sessions(BOB).join(session.invite));
    const peer = peerOpen.document;
    // Read only until the host is there; then the host's text.
    expect(peer.editable).toBe(false);
    expect(() => {
      peer.set("nope");
    }).toThrow("read only");
    await settle();
    expect([peer.value, peer.name, peer.editable, peer.sharing]).toEqual([
      "eggs, milk",
      "Shopping",
      true,
      true,
    ]);

    const heard: [unknown, boolean][] = [];
    host.onChange((e) => heard.push([e.value, e.local]));
    peer.set("eggs, milk, bread");
    await settle();
    // The host hears it as content from elsewhere, and saves it for everyone.
    expect(heard).toEqual([["eggs, milk, bread", false]]);
    requireFixture(
      files.timers.at(-1),
      "document-runtime.test.ts:239: expected files.timers.at(-1)",
    )();
    await settle();
    expect(
      requireFixture(
        files.writes.at(-1),
        "document-runtime.test.ts:239: expected files.writes.at(-1)",
      ).body,
    ).toBe("eggs, milk, bread");
    // Its own echo is not heard again: one change, not two.
    const peerHeard: unknown[] = [];
    peer.onChange((e) => peerHeard.push(e.value));
    host.set("toast");
    await settle();
    expect(peerHeard).toEqual(["toast"]);
    expect(heard).toEqual([
      ["eggs, milk, bread", false],
      ["toast", true],
    ]);

    // Stopping ends the session; the peer turns read only; Undo is back.
    await hostOpen.detachSession();
    await settle();
    expect([host.sharing, peer.editable]).toEqual([false, false]);
    // The peer keeps the host's document name after the host has gone.
    expect(peer.name).toBe("Shopping");
    expect(shares.at(-1)).toBe(false);
    host.set("toast and jam", "Typing");
    expect(hostOpen.history.canUndo()).toBe(true);
  });

  test("a JSON document is shared by key: two people's keys both stay", async () => {
    const hub = createTestSessionHub();
    const spec = { ...SPEC, content: "json" as const };
    const files = fakeFiles('{"a":1}');
    const hostOpen = await openDocumentFile(files.deps, spec, "x", "7", () => null);
    const session = hub.sessions(ADA).host({ name: "Scores" });
    hostOpen.attachSession(session);
    const peerOpen = openSharedDocument(spec, hub.sessions(BOB).join(session.invite));
    await settle();
    expect(peerOpen.document.value).toEqual({ a: 1 });
    hostOpen.document.set({ a: 1, b: 2 });
    peerOpen.document.set({ a: 1, c: 3 });
    await settle();
    expect(hostOpen.document.value).toEqual({ a: 1, b: 2, c: 3 });
    expect(peerOpen.document.value).toEqual({ a: 1, b: 2, c: 3 });
    // A document that is not a Map is shared whole.
    hostOpen.document.set([1, 2]);
    await settle();
    expect(peerOpen.document.value).toEqual([1, 2]);
  });
});

describe("export", () => {
  const deps = (answers: Record<string, unknown>) => ({
    answers: (format: string) => format in answers,
    call: (format: string) => fixturePromise(() => answers[format]),
    pdf: (text: string) => fixturePromise(() => `PDF(${text})`),
  });
  test("a text document is its own text, Markdown and PDF", async () => {
    expect(await buildDocumentExport("text", "hi", "md", deps({}))).toBe("hi");
    expect(await buildDocumentExport("text", "hi", "txt", deps({}))).toBe("hi");
    expect(await buildDocumentExport("text", "hi", "pdf", deps({}))).toBe("PDF(hi)");
  });
  test("the program's Exports answer wins; a PDF lays out Exports.txt's text", async () => {
    const d = deps({ md: "# hi", txt: "plain", html: "<p>hi</p>" });
    expect(await buildDocumentExport("json", {}, "md", d)).toBe("# hi");
    expect(await buildDocumentExport("json", {}, "html", d)).toBe("<p>hi</p>");
    expect(await buildDocumentExport("json", {}, "pdf", d)).toBe("PDF(plain)");
  });
  test("nothing to answer, or an answer that is not text, is an error", () => {
    return fixturePromise(() => {
      expect(buildDocumentExport("json", {}, "csv", deps({}))).rejects.toThrow("Exports.csv");
      expect(buildDocumentExport("json", {}, "pdf", deps({}))).rejects.toThrow("Exports.txt");
      expect(buildDocumentExport("json", {}, "csv", deps({ csv: 3 }))).rejects.toThrow(
        "must answer a String",
      );
    });
  });
  test("exportNeedsMethod is the same rule", async () => {
    const { exportNeedsMethod } = await import("./project-model.ts");
    const none = new Set<string>();
    expect(exportNeedsMethod("text", "md", none)).toBe(false);
    expect(exportNeedsMethod("text", "pdf", none)).toBe(false);
    expect(exportNeedsMethod("text", "html", none)).toBe(true);
    expect(exportNeedsMethod("json", "pdf", none)).toBe(true);
    expect(exportNeedsMethod("json", "pdf", new Set(["txt"]))).toBe(false);
    expect(exportNeedsMethod("json", "csv", new Set(["csv"]))).toBe(false);
  });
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
    expect(bad({ form: "f_jot", label: "J", type: "jot", exports: ["png"] })).toContain(
      "is not an export format",
    );
    expect(bad({ form: "f_jot", label: "J", type: "jot", share: true })).toContain(
      "needs a URL scheme",
    );
  });
});
