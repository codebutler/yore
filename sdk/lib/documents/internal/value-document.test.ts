import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { Window } from "../../../gui/internal/widgets/window.ts";
import { attachDocument, documentAttached, documentOf } from "../../../gui/internal/document.ts";
import {
  buildDocumentExport,
  decodeDocument,
  encodeDocument,
  openDocumentFile,
  openSharedDocument,
  type DocumentFileDeps,
} from "./value-document.ts";
import { answerOf } from "../../../system/files/internal/answered-save.ts";
import { createTestSessionHub } from "../../../wren/runtime/test-session.ts";
import type { ValueDocumentSpec } from "./value-document.ts";

const SPEC: ValueDocumentSpec = { type: "jot", content: "text" };

test("content: text as it is; JSON parsed, an empty file an empty map, a broken one an error", () => {
  expect(decodeDocument("text", "hi")).toBe("hi");
  expect(decodeDocument("json", "")).toEqual({});
  expect(decodeDocument("json", '{"a":[1,2]}')).toEqual({ a: [1, 2] });
  expect(() => decodeDocument("json", "{oops")).toThrow();
  expect(encodeDocument("json", { a: 1 })).toBe('{"a":1}');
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
      fixturePromise(() => {
        writes.push({ body: String(rec.body), window: opts.window });
      }),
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

test("a file that is not text is an error, not an empty document", async () => {
  const files = fakeFiles("");
  const events = { onGone: () => {} };
  const open = (record: { body?: string; size: number }) =>
    openDocumentFile(
      { ...files.deps, readById: () => Promise.resolve(record) },
      SPEC,
      "droplet:Jotter",
      "7",
      () => null,
      events,
    );
  const failure = await open({ size: 12 }).catch((error: unknown) => error);
  expect(String(failure)).toContain("is not text");
  expect((await open({ size: 0 })).document.value).toBe("");
});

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
  requireFixture(files.timers.at(-1), "expected scheduled timer")();
  await Promise.resolve();
  expect(files.writes).toEqual([{ body: "second", window: win }]);

  // It follows the file; a rename promotes the draft.
  const moves: string[] = [];
  doc.onPathChange((e) => moves.push(e.path));
  requireFixture(files.follower(), "expected file follower").onPath(
    "/Home/Documents/Jotter/Shopping.jot",
  );
  expect([doc.path, doc.isDraft, moves]).toEqual([
    "/Home/Documents/Jotter/Shopping.jot",
    false,
    ["/Home/Documents/Jotter/Shopping.jot"],
  ]);
  requireFixture(files.follower(), "expected file follower").onGone();
  expect(gone).toBe(true);

  // Closing flushes what is pending, then stops following.
  doc.set("third");
  await open.close();
  expect(requireFixture(files.writes.at(-1), "expected file write").body).toBe("third");
  expect(files.follower()).toBeNull();
});

test("an edit during a write is written after it, from the file it made; closing waits for both", async () => {
  const files = fakeFiles("first");
  const win = new Window();
  // The file as it is, and one that is written only when the test says so.
  let file = { modifiedAt: 1, size: 5 };
  const finish: (() => void)[] = [];
  const failures: unknown[] = [];
  const deps: DocumentFileDeps = {
    ...files.deps,
    readById: () => Promise.resolve({ body: "first", ...file }),
    async writeById(_id, record, { base }) {
      await new Promise<void>((done) => finish.push(done));
      if (base?.modifiedAt !== file.modifiedAt || base.size !== file.size)
        throw Object.assign(new Error("another program changed it"), { code: "ECHANGED" });
      const body = String(record.body);
      files.writes.push({ body });
      file = { modifiedAt: file.modifiedAt + 1, size: body.length };
      return file;
    },
    saveFailed: (_win, error) => failures.push(error),
  };
  const open = await openDocumentFile(deps, SPEC, "droplet:Jotter", "7", () => win);
  open.document.set("second");
  const saved = open.flush();
  open.document.set("third!");
  let closed = false;
  const closing = open.close().then(() => {
    closed = true;
  });
  const turn = () => new Promise((done) => setTimeout(done, 0));
  await turn();
  expect([finish.length, closed]).toEqual([1, false]);
  requireFixture(finish[0], "the first write")();
  await saved;
  await turn();
  expect(closed).toBe(false);
  requireFixture(finish[1], "the second write")();
  await closing;
  expect(files.writes.map((write) => write.body)).toEqual(["second", "third!"]);
  expect(failures).toEqual([]);
});

test("the last save is the window's that has gone: refused, what it held is kept", async () => {
  const files = fakeFiles("first");
  const win = new Window();
  let shown: Window | null = win;
  const tries: [string, unknown, boolean][] = [];
  const deps: DocumentFileDeps = {
    ...files.deps,
    writeById(_id, record, opts) {
      const answer = answerOf(opts);
      tries.push([String(record.body), answer, opts.window === win]);
      return answer
        ? Promise.resolve({ modifiedAt: 2, size: 5 })
        : Promise.reject(Object.assign(new Error("changed"), { code: "ECHANGED" }));
    },
    // (As changed-file.ts answers for a closed window.)
    changedFile: () => ({
      isShared: () => false,
      flush: () => Promise.resolve(),
      ask: () => Promise.resolve("theirs"),
      release: () => Promise.resolve(),
      reload: () => Promise.resolve(),
    }),
  };
  const open = await openDocumentFile(deps, SPEC, "droplet:Jotter", "7", () => shown);
  documentAttached(open.document, win);
  open.document.set("mine");
  shown = null;
  await open.close();
  expect(tries).toEqual([
    ["mine", undefined, true],
    ["mine", "theirs", true],
  ]);
});

test("closing waits for a write that began before it, and says when that failed", async () => {
  const files = fakeFiles("first");
  let refuse: (error: Error) => void = () => {};
  const writes: string[] = [];
  const deps: DocumentFileDeps = {
    ...files.deps,
    writeById: (_id, record) => {
      writes.push(String(record.body));
      return new Promise((_, reject) => (refuse = reject));
    },
  };
  const open = await openDocumentFile(deps, SPEC, "droplet:Jotter", "7", () => null);
  open.document.set("second");
  const saving = open.flush().catch((error: unknown) => error);
  const closing = open.close().catch((error: unknown) => error);
  refuse(new Error("no room"));
  expect(String(await saving)).toContain("no room");
  await new Promise((done) => setTimeout(done, 0));
  // Closing tries what is not in the file yet once more.
  expect(writes).toEqual(["second", "second"]);
  refuse(new Error("still no room"));
  expect(String(await closing)).toContain("still no room");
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
  requireFixture(files.timers.at(-1), "expected scheduled timer")();
  await Promise.resolve();
  expect(requireFixture(files.writes.at(-1), "expected file write").body).toBe("abc");
  // Setting the same value is not a step.
  doc.set("abc", "Typing");
  expect(labels()).toEqual(["Typing", "Uppercase"]);
});

test("coalesce false: every set is its own step, even one label within a second", async () => {
  for (const coalesce of [true, false]) {
    const files = fakeFiles("a");
    const open = await openDocumentFile(
      files.deps,
      { ...SPEC, coalesce },
      "droplet:Jotter",
      "7",
      () => null,
    );
    open.document.set("ab", "Drop Pushpin");
    open.document.set("abc", "Drop Pushpin");
    const labels = open.history.timeline().steps.map((s) => s.label);
    expect(labels).toEqual(coalesce ? ["Drop Pushpin"] : ["Drop Pushpin", "Drop Pushpin"]);
    expect(open.history.undo()).toBe(true);
    expect(open.document.value).toBe(coalesce ? "a" : "ab");
  }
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
  expect(requireFixture(files.writes.at(-1), "expected file write").body).toBe("two");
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

test("what another program wrote is shown as one step, and never over an edit", async () => {
  const files = fakeFiles('{"n":1}');
  const open = await openDocumentFile(files.deps, { type: "x", content: "json" }, "x", "7", () => {
    return null;
  });
  const heard: unknown[] = [];
  open.document.onChange((change) => heard.push(change.value));
  const replacing = () => {
    open.history.record("File changed");
    return true;
  };
  const show = () => open.revert.apply({ ifUnedited: true, replacing });
  await show(); // the same
  files.setBody("");
  await show(); // on its way
  files.setBody("{");
  expect(await show().catch(() => "not read")).toBe("not read");
  expect(heard).toEqual([]);
  files.setBody('{"n":2}');
  await open.revert.apply({ ifUnedited: true, replacing: () => false });
  expect(open.document.value).toEqual({ n: 1 });
  await show();
  expect([open.document.value, heard]).toEqual([{ n: 2 }, [{ n: 2 }]]);
  expect(files.writes).toEqual([]);
  open.document.set({ n: 3 }, "Edit");
  files.setBody('{"n":4}');
  await show();
  expect(open.document.value).toEqual({ n: 3 });
  expect(open.history.timeline().steps.map((s) => s.label)).toEqual(["File changed", "Edit"]);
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
    requireFixture(files.timers.at(-1), "expected scheduled timer")();
    await settle();
    expect(requireFixture(files.writes.at(-1), "expected file write").body).toBe(
      "eggs, milk, bread",
    );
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

  test("closing a shared document leaves the session, then writes what the others changed", async () => {
    const hub = createTestSessionHub();
    const files = fakeFiles("eggs");
    const hostOpen = await openDocumentFile(files.deps, SPEC, "x", "7", () => null);
    const session = hub.sessions(ADA).host({ name: "Shopping", scheme: "jotter" });
    hostOpen.attachSession(session);
    const peerOpen = openSharedDocument(SPEC, hub.sessions(BOB).join(session.invite));
    await settle();
    peerOpen.document.set("eggs, milk");
    await settle();
    const sharedAtWrite: boolean[] = [];
    const write = files.deps.writeById.bind(files.deps);
    files.deps.writeById = async (id, rec, opts) => {
      sharedAtWrite.push(hostOpen.session() !== null);
      // Somebody types on while the file is written.
      if (hostOpen.session()) {
        peerOpen.document.set("eggs, milk, tea");
        await settle();
      }
      return write(id, rec, opts);
    };
    const closing = hostOpen.close();
    // A program that quits may not wait for the session: what it has is being
    // written already.
    expect(sharedAtWrite).toEqual([true]);
    await closing;
    expect(sharedAtWrite).toEqual([true, false]);
    expect(files.writes.map((w) => w.body)).toEqual(["eggs, milk", "eggs, milk, tea"]);
  });

  test("a session that could not be left still lets the document go on with its history", async () => {
    const hub = createTestSessionHub();
    const files = fakeFiles("eggs");
    const hostOpen = await openDocumentFile(files.deps, SPEC, "x", "7", () => null);
    const session = hub.sessions(ADA).host({ name: "Shopping", scheme: "jotter" });
    hostOpen.attachSession(session);
    const peerOpen = openSharedDocument(SPEC, hub.sessions(BOB).join(session.invite));
    await settle();
    peerOpen.document.set("eggs, milk");
    await settle();
    session.leave = () => Promise.reject(new Error("no network"));
    expect(await hostOpen.detachSession().catch((e: unknown) => String(e))).toContain("no network");
    // The first step after it goes back to what was there then, not to what
    // was there before the others changed it.
    hostOpen.document.set("eggs, milk, tea");
    hostOpen.history.undo();
    expect(hostOpen.document.value).toBe("eggs, milk");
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

  test("host and peer adding different keys at once both keep both", async () => {
    const hub = createTestSessionHub();
    const spec = { ...SPEC, content: "json" as const };
    const base = { format: "trip", stops: ["a", "b"], view: 1 };
    const files = fakeFiles(JSON.stringify(base));
    const hostOpen = await openDocumentFile(files.deps, spec, "x", "7", () => null);
    const session = hub.sessions(ADA).host({ name: "Trip" });
    hostOpen.attachSession(session);
    const peerOpen = openSharedDocument(spec, hub.sessions(BOB).join(session.invite));
    await settle();
    expect(peerOpen.document.editable).toBe(true);
    // Each writes the trip it has plus one item (and where its map is),
    // in the same tick: neither has seen the other's.
    hostOpen.document.set({ ...base, "pin:a": { n: 1 }, view: 2 });
    peerOpen.document.set({ ...base, "pin:b": { n: 1 }, view: 3 });
    await settle();
    const host = hostOpen.document.value as Record<string, unknown>;
    const peer = peerOpen.document.value as Record<string, unknown>;
    expect(Object.keys(host).sort()).toEqual(["format", "pin:a", "pin:b", "stops", "view"]);
    expect(peer).toEqual(host);
    // The untouched keys were never rewritten; one view won on both sides.
    expect(host.stops).toEqual(["a", "b"]);
    expect([2, 3]).toContain(host.view as number);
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
  test("nothing to answer, or an answer that is not text, is an error", async () => {
    const messages = await Promise.all([
      rejectionMessage(buildDocumentExport("json", {}, "csv", deps({}))),
      rejectionMessage(buildDocumentExport("json", {}, "pdf", deps({}))),
      rejectionMessage(buildDocumentExport("json", {}, "csv", deps({ csv: 3 }))),
    ]);
    expect(messages[0]).toContain("Exports.csv");
    expect(messages[1]).toContain("Exports.txt");
    expect(messages[2]).toContain("must answer a String");
  });
});

async function rejectionMessage(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("Expected promise to reject.");
}
