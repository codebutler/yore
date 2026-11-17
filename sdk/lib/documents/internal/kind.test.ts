import { rejects } from "node:assert/strict";
import { promiseFrom } from "../../../std/promise.ts";
import { valueText } from "../../../std/value-text.ts";
// A program's document kind over injected deps: what it asks of the
// program (a window per document, through onOpen), what it gives the window
// (the document chrome, history, revert, YoreLink…), the launch, and what a
// closed window leaves behind.

import { describe, expect, test } from "bun:test";
import { Window, windowSystem } from "../../../gui/internal/widgets/window.ts";
import type { WindowDocument } from "../../../gui/internal/document.ts";
import type { DocumentCfg } from "../../../system/documents/model.ts";
import {
  deliverIntent,
  makeProgram,
  type Program,
} from "../../../system/program/internal/program.ts";
import { offerIntent } from "../../../system/program/internal/program.ts";
import {
  DOCUMENT_SHARE_COMMAND,
  documentTitle,
  makeDocumentKind,
  type DocumentKind,
  type DocumentKindSpec,
  type KindDeps,
} from "./kind.ts";
import { createTestSessionHub } from "../../../wren/runtime/test-session.ts";

const SPEC: DocumentKindSpec = { type: "jot", label: "Jots", icon: "note", content: "text" };

interface Fake {
  readonly deps: KindDeps;
  /** Files by path: their inode and body. */
  readonly files: Map<string, { id: string; body: string }>;
  readonly installed: { win: Window; cfg: DocumentCfg; inode: string }[];
  readonly removed: { path: string; edited: boolean }[];
  readonly reported: string[];
  readonly reshown: Window[];
  readonly closeBoxes: Window[];
  /** Run a window's leave (its close starts). */
  leave(win: Window): void;
  /** The follow of the file with inode `id`. */
  follower(id: string): { onPath(p: string): void; onGone(): void } | undefined;
  edited: Set<Window>;
  onDesktop: Set<Window>;
  drafts: number;
}

function fixtureValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Missing test fixture: ${label}`);
  return value;
}

function fake(files: Record<string, string> = {}): Fake {
  const map = new Map<string, { id: string; body: string }>();
  let next = 0;
  for (const [path, body] of Object.entries(files)) map.set(path, { id: String(++next), body });
  const pathOf = (id: string) => [...map].find(([, f]) => f.id === id)?.[0] ?? null;
  const leaves = new Map<Window, (() => void)[]>();
  const followers = new Map<string, { onPath(p: string): void; onGone(): void }>();
  const keys = new Map<Window, string>();
  const f: Fake = {
    files: map,
    installed: [],
    removed: [],
    reported: [],
    reshown: [],
    closeBoxes: [],
    edited: new Set(),
    onDesktop: new Set(),
    drafts: 0,
    leave: (win) => {
      for (const fn of leaves.get(win) ?? []) fn();
    },
    follower: (id) => followers.get(id),
    deps: {
      readById: (id) => promiseFrom(() => ({ body: map.get(pathOf(id) ?? "")?.body ?? "" })),
      writeById: (id, rec) =>
        promiseFrom(() => {
          const p = pathOf(id);
          if (p) fixtureValue(map.get(p), `file at ${p}`).body = valueText(rec.body);
        }),
      pathFor: (id) => promiseFrom(() => pathOf(id)),
      follow: (id, on) => {
        followers.set(id, on);
        return () => followers.delete(id);
      },
      isWritable: () => true,
      markEdited: (win) => void f.edited.add(win),
      isEdited: (win) => f.edited.has(win),
      setTimeout: (fn) => (queueMicrotask(fn), null),
      clearTimeout: () => {},
      inodeOf: (p) => promiseFrom(() => map.get(p)?.id ?? null),
      createDraft: (cfg) =>
        promiseFrom(() => {
          const appLabel: string = cfg.appLabel;
          const path = `/Home/Library/${appLabel}/Drafts/Draft ${String(++f.drafts)}`;
          map.set(path, { id: String(++next), body: "" });
          return path;
        }),
      restoreDrafts: async (cfg) => {
        const drafts = [...map.keys()].filter((p) => p.includes("/Drafts/"));
        for (const p of drafts) await cfg.open(p);
        return drafts.length;
      },
      isDraftPath: (_cfg, p) => p.includes("/Drafts/"),
      removeDraft: (path, edited) =>
        promiseFrom(() => {
          f.removed.push({ path, edited });
        }),
      install: (win, doc) => {
        keys.set(win, doc.inode);
        f.installed.push({ win, cfg: doc.cfg, inode: doc.inode });
      },
      instanceKey: (win) => keys.get(win) ?? null,
      onDesktop: (win) => f.onDesktop.has(win),
      onLeave: (win, fn) => {
        const handlers = leaves.get(win);
        if (handlers) handlers.push(fn);
        else leaves.set(win, [fn]);
      },
      pressCloseBox: (win) => void f.closeBoxes.push(win),
      reshow: (win) => void f.reshown.push(win),
      host: () => Promise.reject(new Error("no sessions here")),
      join: () => Promise.reject(new Error("no sessions here")),
      noteParticipants: () => {},
      showInvite: () => Promise.resolve(),
      toggleInvite: () => {},
      answersExport: (format) => format === "html",
      askExport: (format, value) => promiseFrom(() => `<${format}>${valueText(value)}`),
      pdf: (text) => promiseFrom(() => `PDF(${text})`),
      report: (message) => void f.reported.push(message),
    },
  };
  return f;
}

function program(): Program {
  return makeProgram({ title: "Jotter", path: "", app: "jotter", end() {} });
}

/** A kind whose onOpen makes a window with the document (as a program
 *  would) and keeps it. */
function kindWith(
  f: Fake,
  spec: DocumentKindSpec = SPEC,
  prog: Program = program(),
  life = new AbortController(),
): { kind: DocumentKind; windows: { win: Window; doc: WindowDocument }[]; prog: Program } {
  const kind = makeDocumentKind(prog, spec, life.signal, f.deps);
  const windows: { win: Window; doc: WindowDocument }[] = [];
  kind.onOpen((e) => {
    const win = new Window({
      frame: { name: `jot-${String(windows.length)}` },
      document: e.document,
    });
    windows.push({ win, doc: e.document });
  });
  return { kind, windows, prog };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("opening a file", () => {
  test("asks the program for a window made with the document, and gives it the document chrome", async () => {
    const f = fake({ "/Home/Documents/Jots/Shopping.jot": "milk" });
    const { kind, windows } = kindWith(f);
    expect(await kind.open("/Home/Documents/Jots/Shopping.jot")).toBe(true);
    expect(windows).toHaveLength(1);
    const { win, doc } = fixtureValue(windows[0], "first opened window");
    expect(win.document).toBe(doc);
    expect([doc.value, doc.name, win.getTitle()]).toEqual(["milk", "Shopping.jot", "Shopping"]);
    expect([win.label(), windowSystem(win).isDocument()]).toEqual(["Shopping", true]);
    expect(f.installed).toHaveLength(1);
    expect(f.installed[0]).toMatchObject({ win, inode: "1" });
    expect(fixtureValue(f.installed[0], "installed document").cfg).toMatchObject({
      type: "jot",
      appLabel: "Jots",
      fileIcon: "px-note",
    });
    // Opened again: the window that shows it comes forward, nothing new.
    expect(await kind.open("/Home/Documents/Jots/Shopping.jot")).toBe(true);
    expect(windows).toHaveLength(1);
    expect(f.reshown).toEqual([win]);
  });

  test("two asks at once for one file make one window", async () => {
    const f = fake({ "/a.jot": "x" });
    const { kind, windows } = kindWith(f);
    expect(await Promise.all([kind.open("/a.jot"), kind.open("/a.jot")])).toEqual([true, true]);
    expect(windows).toHaveLength(1);
  });

  test("an edit marks the window only once it is on its desktop", async () => {
    const f = fake({ "/a.jot": "x" });
    const { kind, windows } = kindWith(f);
    await kind.open("/a.jot");
    const { win, doc } = fixtureValue(windows[0], "first opened window");
    doc.set("filled in by Load", "Load");
    expect(f.edited.has(win)).toBe(false);
    f.onDesktop.add(win);
    doc.set("typed", "Typing");
    expect(f.edited.has(win)).toBe(true);
    await tick();
    expect(fixtureValue(f.files.get("/a.jot"), "edited file").body).toBe("typed");
  });

  test("a handler that fails, or makes no window, leaves nothing open; open() says why", async () => {
    const f = fake({ "/a.jot": "x", "/b.jot": "y" });
    const kind = makeDocumentKind(program(), SPEC, new AbortController().signal, f.deps);
    kind.onOpen(() => {
      throw new Error("the form could not load");
    });
    // A TypeScript caller hears its own handler's failure.
    expect(kind.open("/a.jot")).rejects.toThrow("the form could not load");
    await tick();
    expect(f.follower("1")).toBeUndefined();
    kind.onOpen(() => {});
    expect(await kind.open("/b.jot")).toBe(false);
    expect(f.follower("2")).toBeUndefined();
    expect(await kind.open("/missing.jot")).toBe(false);
  });

  test("the file follows a rename (retitled) and a deleted file closes its window", async () => {
    const f = fake({ "/a.jot": "x" });
    const { kind, windows } = kindWith(f);
    await kind.open("/a.jot");
    const { win, doc } = fixtureValue(windows[0], "renamed document window");
    fixtureValue(f.follower("1"), "file follower").onPath("/Home/Documents/Jots/Renamed.jot");
    expect([doc.path, win.getTitle()]).toEqual(["/Home/Documents/Jots/Renamed.jot", "Renamed"]);
    fixtureValue(f.follower("1"), "file follower").onGone();
    expect(f.closeBoxes).toEqual([win]);
  });
});

describe("closing a window", () => {
  test("a draft the user closed goes (an edited one to the Trash); a close the program makes keeps it", async () => {
    const f = fake();
    const { kind, windows } = kindWith(f);
    await kind.start();
    expect(windows).toHaveLength(1);
    const { win } = fixtureValue(windows[0], "draft window");
    const cfg = fixtureValue(f.installed[0], "installed draft").cfg;
    // The user closed it: the chrome accepted the close (beforeClose).
    await fixtureValue(cfg.beforeClose, "beforeClose handler")(win);
    f.edited.add(win);
    // Mounted while it leaves: the window's state is read then.
    Object.defineProperty(win, "lifecycle", { value: "mounted" });
    f.leave(win);
    await tick();
    expect(f.removed).toEqual([{ path: "/Home/Library/Jots/Drafts/Draft 1", edited: true }]);
    expect(f.follower(fixtureValue(f.installed[0], "installed draft").inode)).toBeUndefined();

    // Closed by the program: the draft stays.
    await kind.open(await f.deps.createDraft(cfg));
    const second = fixtureValue(windows[1], "second draft window").win;
    Object.defineProperty(second, "lifecycle", { value: "mounted" });
    f.leave(second);
    await tick();
    expect(f.removed).toHaveLength(1);
  });
});

describe("the launch", () => {
  test("files the program was asked to open before start open at start, instead of its drafts", async () => {
    const f = fake({ "/a.jot": "x", "/Home/Library/Jots/Drafts/Draft": "" });
    const prog = program();
    // A cold launch by a double-clicked file: it arrives before the kind.
    deliverIntent(prog, { kind: "open", paths: ["/a.jot"] });
    const { kind, windows } = kindWith(f, SPEC, prog);
    expect(windows).toHaveLength(0);
    await kind.start();
    expect(windows.map((w) => w.doc.path)).toEqual(["/a.jot"]);
    // After start, an ask opens at once (Program.openFile is one).
    expect(offerIntent(prog, { kind: "open", paths: ["/Home/Library/Jots/Drafts/Draft"] })).toBe(
      true,
    );
    await tick();
    await tick();
    expect(windows).toHaveLength(2);
  });

  test("no file: its drafts, else a new draft; drafts false opens neither", async () => {
    const f = fake({ "/Home/Library/Jots/Drafts/Draft": "kept" });
    const { kind, windows } = kindWith(f);
    await kind.start();
    expect(windows.map((w) => w.doc.value)).toEqual(["kept"]);
    const g = fake();
    const fresh = kindWith(g);
    await fresh.kind.start();
    expect(fresh.windows.map((w) => w.doc.path)).toEqual(["/Home/Library/Jots/Drafts/Draft 1"]);
    const h = fake();
    const none = kindWith(h);
    await none.kind.start({ drafts: false });
    expect(none.windows).toHaveLength(0);
  });

  test("a kind that ended takes no more intents", async () => {
    const f = fake({ "/a.jot": "x" });
    const life = new AbortController();
    const prog = program();
    const { kind } = kindWith(f, SPEC, prog, life);
    await kind.start({ drafts: false });
    life.abort();
    expect(offerIntent(prog, { kind: "open", paths: ["/a.jot"] })).toBe(false);
  });

  test("a kind takes no intent before it starts: a file waits for start", async () => {
    const f = fake({ "/a.jot": "x" });
    const prog = program();
    const { kind, windows } = kindWith(f, SPEC, prog);
    // Not started: nothing claims it (Program.openFile would say so).
    expect(offerIntent(prog, { kind: "open", paths: ["/a.jot"] })).toBe(false);
    deliverIntent(prog, { kind: "open", paths: ["/a.jot"] });
    expect(windows).toHaveLength(0);
    await kind.start();
    expect(windows.map((w) => w.doc.path)).toEqual(["/a.jot"]);
  });

  test("a kind takes only its own files; the others go on to another kind", async () => {
    const f = fake({ "/a.jot": "x", "/b.sketch": "y", "/Home/Library/Jots/Drafts/Draft": "" });
    const prog = program();
    const jots = kindWith(f, SPEC, prog);
    const sketches = kindWith(f, { type: "sketch", label: "Sketches" }, prog);
    await jots.kind.start({ drafts: false });
    await sketches.kind.start({ drafts: false });
    deliverIntent(prog, { kind: "open", paths: ["/a.jot", "/b.sketch"] });
    for (let i = 0; i < 4; i++) await tick();
    expect(jots.windows.map((w) => w.doc.path)).toEqual(["/a.jot"]);
    expect(sketches.windows.map((w) => w.doc.path)).toEqual(["/b.sketch"]);
    // A draft (no extension) is the kind's whose folder it is in.
    expect(offerIntent(prog, { kind: "open", paths: ["/Home/Library/Jots/Drafts/Draft"] })).toBe(
      true,
    );
    // A file no kind opens is not taken.
    expect(offerIntent(prog, { kind: "open", paths: ["/c.txt"] })).toBe(false);
  });

  test("start with nothing answering onOpen fails at once and makes no draft", async () => {
    const f = fake();
    const kind = makeDocumentKind(program(), SPEC, new AbortController().signal, f.deps);
    expect(kind.start()).rejects.toThrow("onOpen");
    await tick();
    expect(f.drafts).toBe(0);
  });
});

describe("Export ▸", () => {
  test("the program's onExport answer, or a text document's own text", async () => {
    const f = fake({ "/a.jot": "hello" });
    const { kind, windows } = kindWith(f, { ...SPEC, exports: ["html", "txt", "pdf"] });
    await kind.open("/a.jot");
    const cfg = fixtureValue(f.installed[0], "installed export document").cfg;
    const win = fixtureValue(windows[0], "export document window").win;
    expect(cfg.exporter?.formats).toEqual(["html", "txt", "pdf"]);
    const exporter = fixtureValue(cfg.exporter, "exporter");
    expect(await exporter.build(win, "html")).toBe("<html>hello");
    expect(await exporter.build(win, "txt")).toBe("hello");
    expect(await exporter.build(win, "pdf")).toBe("PDF(hello)");
  });
});

describe("YoreLink", () => {
  test("a file's window lists YoreLink…; a peer's copy has no file, no chrome, and follows the host", async () => {
    const hub = createTestSessionHub();
    const ada = { pubkey: "a".repeat(64), screenName: "Ada" };
    const bob = { pubkey: "b".repeat(64), screenName: "Bob" };
    const share: DocumentKindSpec = { ...SPEC, share: true, scheme: "jot" };
    const hostFake = fake({ "/Home/Documents/Jots/Plan.jot": "draft one" });
    (hostFake.deps as { host: KindDeps["host"] }).host = (o) =>
      promiseFrom(() => hub.sessions(ada).host(o));
    const host = kindWith(hostFake, share);
    await host.kind.open("/Home/Documents/Jots/Plan.jot");
    const hostWin = fixtureValue(host.windows[0], "host document window").win;
    const command = hostWin.command(DOCUMENT_SHARE_COMMAND);
    expect(command?.getLabel()).toBe("YoreLink…");
    fixtureValue(command, "share command").run();
    await tick();
    await tick();
    const doc = fixtureValue(host.windows[0], "host document window").doc;
    expect(doc.sharing).toBe(true);
    expect(fixtureValue(command, "share command").getLabel()).toBe("Stop YoreLink");

    const peerFake = fake();
    const invite = fixtureValue(hub.hostedBy(ada.pubkey)[0], "hosted invite");
    (peerFake.deps as { join: KindDeps["join"] }).join = (i) =>
      promiseFrom(() => hub.sessions(bob).join(i));
    const peer = kindWith(peerFake, share);
    expect(await peer.kind.join(invite)).toBe(true);
    const peerWin = fixtureValue(peer.windows[0], "peer document window").win;
    expect(peerFake.installed).toHaveLength(0);
    expect(windowSystem(peerWin).isDocument()).toBe(false);
    expect(peerWin.command(DOCUMENT_SHARE_COMMAND)).toBeNull();
    await hub.drain();
    await tick();
    const peerDoc = fixtureValue(peer.windows[0], "peer document window").doc;
    expect(peerDoc.value).toBe("draft one");
    expect(documentTitle(peerDoc.path)).toBe("Plan");
  });
});

describe("one document, one window", () => {
  test("a second window made with a document that shows is refused, before it is built", async () => {
    const f = fake({ "/a.jot": "x" });
    const { kind, windows } = kindWith(f);
    await kind.open("/a.jot");
    const { win, doc } = fixtureValue(windows[0], "document window");
    expect(() => new Window({ frame: { name: "again" }, document: doc })).toThrow("already shown");
    // The first window still speaks for it: its chrome, and its close.
    expect(f.installed.map((i) => i.win)).toEqual([win]);
    Object.defineProperty(win, "lifecycle", { value: "mounted" });
    f.leave(win);
    await tick();
    expect(f.follower("1")).toBeUndefined();
  });

  test("a window made with a document that was closed is refused", async () => {
    const f = fake({ "/a.jot": "x" });
    const { kind, windows } = kindWith(f);
    await kind.open("/a.jot");
    const { win, doc } = fixtureValue(windows[0], "closed document window");
    Object.defineProperty(win, "lifecycle", { value: "mounted" });
    f.leave(win);
    await tick();
    expect(() => new Window({ frame: { name: "late" }, document: doc })).toThrow("closed");
    expect(f.installed).toHaveLength(1);
  });
});

describe("telling the user", () => {
  test("a file that cannot be opened is told plainly; the error itself goes to the console", async () => {
    const f = fake({ "/Home/Documents/Jots/Broken.jot": "{oops" });
    const { kind } = kindWith(f, { ...SPEC, content: "json" });
    const warn = console.warn;
    const logged: unknown[][] = [];
    console.warn = (...args: unknown[]) => void logged.push(args);
    try {
      expect(await kind.open("/Home/Documents/Jots/Broken.jot")).toBe(false);
    } finally {
      console.warn = warn;
    }
    expect(f.reported).toEqual(["“Broken.jot” could not be opened."]);
    expect(logged).toHaveLength(1);
  });
});

test("fixture writes run eagerly and reject with a synchronous coercion failure", async () => {
  const f = fake({ "/a.jot": "original" });
  const failure = new Error("original body coercion");
  let calls = 0;
  const operation = f.deps.writeById("1", {
    body: {
      [Symbol.toPrimitive]() {
        calls++;
        throw failure;
      },
    },
  });
  expect(calls).toBe(1);
  await rejects(operation, (actual: unknown) => {
    expect(actual).toBe(failure);
    return true;
  });
  expect(f.files.get("/a.jot")?.body).toBe("original");
  expect(await f.deps.askExport("html", { answer: 1 })).toBe("<html>[object Object]");
});
