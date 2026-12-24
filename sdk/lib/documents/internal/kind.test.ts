import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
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
import { draftsDir, type DocumentCfg } from "../../../system/documents/model.ts";
import { vfsAppDataFolder } from "../../../system/files/internal/vfs-folders.ts";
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
import type { DocumentHistory, DocumentRevert } from "./value-document.ts";
import { createTestSessionHub } from "../../../wren/runtime/test-session.ts";
import { YoreError } from "../../../std/errors.ts";

const SPEC: DocumentKindSpec = { type: "jot", label: "Jots", icon: "note", content: "text" };

interface Fake {
  readonly deps: KindDeps;
  /** Files by path: their inode and body. */
  readonly files: Map<string, { id: string; body: string }>;
  readonly installed: {
    win: Window;
    cfg: DocumentCfg;
    inode: string;
    history: DocumentHistory | null;
    revert: DocumentRevert | null;
  }[];
  /** What the Open dialog answers, asked in turn (null: Cancel). */
  readonly picks: (string | null)[];
  /** The kinds whose Open dialog was shown. */
  readonly dialogs: DocumentCfg[];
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

// The fake's drafts are where the real ones are: a kind's in a folder of its
// own inside its program's Drafts (model.ts draftsDir), on the Yore VFS.
const FOLDERS = { appDataFolder: vfsAppDataFolder };
const isDraft = (cfg: DocumentCfg, p: string) => p.startsWith(`${draftsDir(cfg, FOLDERS)}/`);
const JOT_DRAFTS = "/Home/Library/jotter/Drafts/Jots";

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
    picks: [],
    dialogs: [],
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
          // The real drafts folder (model.ts draftsDir), on the Yore VFS.
          const path = `${draftsDir(cfg, FOLDERS)}/Draft ${String(++f.drafts)}`;
          map.set(path, { id: String(++next), body: "" });
          return path;
        }),
      chooseDocument: async (cfg) => {
        f.dialogs.push(cfg);
        await tick();
        const path = f.picks.shift() ?? null;
        if (path) await cfg.open(path);
        return path !== null;
      },
      restoreDrafts: async (cfg) => {
        const drafts = [...map.keys()].filter((p) => isDraft(cfg, p));
        for (const p of drafts) await cfg.open(p);
        return drafts.length;
      },
      isDraftPath: (cfg, p) => isDraft(cfg, p),
      documentsFolder: () => "/Home/Documents",
      removeDraft: (path, _id, edited) =>
        promiseFrom(() => {
          f.removed.push({ path, edited });
        }),
      install: (win, doc) => {
        keys.set(win, doc.inode);
        f.installed.push({
          win,
          cfg: doc.cfg,
          inode: doc.inode,
          history: doc.history,
          revert: doc.revert,
        });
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
      confirmJoin: () => Promise.resolve(true),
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

  test("coalesce: false makes every set its own Undo step; the default merges a quick same-label pair", async () => {
    for (const coalesce of [false, true]) {
      const f = fake({ "/a.jot": "x" });
      const { kind, windows } = kindWith(f, { ...SPEC, coalesce });
      expect(await kind.open("/a.jot")).toBe(true);
      const doc = requiredFixtureValue(windows[0], "windows[0]").doc;
      doc.set("xy", "Add");
      doc.set("xyz", "Add");
      const steps = requiredFixtureValue(f.installed[0], "f.installed[0]")
        .history?.timeline()
        .steps.map((s) => s.label);
      expect(steps).toEqual(coalesce ? ["Add"] : ["Add", "Add"]);
    }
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
    await fixtureValue(cfg.beforeClose, "beforeClose handler")(win, { discards: true });
    f.edited.add(win);
    // Mounted while it leaves: the window's state is read then.
    Object.defineProperty(win, "lifecycle", { value: "mounted" });
    f.leave(win);
    await tick();
    expect(f.removed).toEqual([{ path: `${JOT_DRAFTS}/Draft 1`, edited: true }]);
    expect(f.follower(fixtureValue(f.installed[0], "installed draft").inode)).toBeUndefined();

    // Closed by the program: the draft stays.
    await kind.open(await f.deps.createDraft(cfg));
    const second = fixtureValue(windows[1], "second draft window").win;
    Object.defineProperty(second, "lifecycle", { value: "mounted" });
    f.leave(second);
    await tick();
    expect(f.removed).toHaveLength(1);
  });

  test("its last save says that it failed; given up, the draft goes without a word", async () => {
    const f = fake();
    f.deps.writeById = () => Promise.reject(new Error("no space"));
    const { kind, windows } = kindWith(f);
    await kind.start();
    const { win, doc } = fixtureValue(windows[0], "draft window");
    const cfg = fixtureValue(f.installed[0], "installed draft").cfg;
    doc.set("typed", "Typing");
    // The chrome runs this before it lets the window go.
    const failure = await Promise.resolve(fixtureValue(cfg.save, "save handler")(win)).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ message: "no space" });
    // The user answered Delete.
    await fixtureValue(cfg.beforeClose, "beforeClose handler")(win, { discards: true });
    f.edited.add(win);
    Object.defineProperty(win, "lifecycle", { value: "mounted" });
    f.leave(win);
    await tick();
    expect(f.reported).toEqual([]);
    expect(f.removed).toEqual([{ path: `${JOT_DRAFTS}/Draft 1`, edited: true }]);
    expect(f.follower(fixtureValue(f.installed[0], "installed draft").inode)).toBeUndefined();
  });
});

describe("the launch", () => {
  test("files the program was asked to open before start open at start, instead of its drafts", async () => {
    const f = fake({ "/a.jot": "x", [`${JOT_DRAFTS}/Draft`]: "" });
    const prog = program();
    // A cold launch by a double-clicked file: it arrives before the kind.
    deliverIntent(prog, { kind: "open", paths: ["/a.jot"] });
    const { kind, windows } = kindWith(f, SPEC, prog);
    expect(windows).toHaveLength(0);
    await kind.start();
    expect(windows.map((w) => w.doc.path)).toEqual(["/a.jot"]);
    // After start, an ask opens at once (Program.openFile is one).
    expect(offerIntent(prog, { kind: "open", paths: [`${JOT_DRAFTS}/Draft`] })).toBe(true);
    await tick();
    await tick();
    expect(windows).toHaveLength(2);
  });

  test("a link's invite is joined only when the user agrees; declined, it is a plain launch", async () => {
    const hub = createTestSessionHub();
    const ada = { pubkey: "a".repeat(64), screenName: "Ada" };
    const bob = { pubkey: "b".repeat(64), screenName: "Bob" };
    const share: DocumentKindSpec = { ...SPEC, share: true, scheme: "jot" };
    const { invite } = hub.sessions(ada).host({ name: "Plan", scheme: "jot" });
    const link = { kind: "url", url: invite, scheme: "jot", rest: invite.slice(4) } as const;
    const joins: string[] = [];
    const launch = (agrees: boolean) => {
      const f = fake();
      Object.assign(f.deps, {
        confirmJoin: () => Promise.resolve(agrees),
        join: (i: string) => {
          joins.push(i);
          return promiseFrom(() => hub.sessions(bob).join(i));
        },
      });
      const prog = program();
      return { prog, ...kindWith(f, share, prog) };
    };
    const no = launch(false);
    deliverIntent(no.prog, link);
    await no.kind.start();
    expect(joins).toEqual([]);
    expect(no.windows.map((w) => w.doc.path)).toEqual([`${JOT_DRAFTS}/Draft 1`]);
    // Running already, a declined link does nothing at all.
    expect(offerIntent(no.prog, link)).toBe(true);
    await tick();
    expect([joins, no.windows.length]).toEqual([[], 1]);

    const yes = launch(true);
    deliverIntent(yes.prog, link);
    await yes.kind.start();
    expect(joins).toEqual([invite]);
    expect(yes.windows).toHaveLength(1);
  });

  test("no file: its drafts, else a new draft; drafts false opens neither", async () => {
    const f = fake({ [`${JOT_DRAFTS}/Draft`]: "kept" });
    const { kind, windows } = kindWith(f);
    await kind.start();
    expect(windows.map((w) => w.doc.value)).toEqual(["kept"]);
    const g = fake();
    const fresh = kindWith(g);
    await fresh.kind.start();
    expect(fresh.windows.map((w) => w.doc.path)).toEqual([`${JOT_DRAFTS}/Draft 1`]);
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
    const f = fake({ "/a.jot": "x", "/b.sketch": "y", [`${JOT_DRAFTS}/Draft`]: "" });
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
    expect(offerIntent(prog, { kind: "open", paths: [`${JOT_DRAFTS}/Draft`] })).toBe(true);
    // A file no kind opens is not taken.
    expect(offerIntent(prog, { kind: "open", paths: ["/c.txt"] })).toBe(false);
  });

  test("two kinds of one program each restore only their own drafts", async () => {
    const f = fake({
      [`${JOT_DRAFTS}/Draft`]: "a jot",
      "/Home/Library/jotter/Drafts/Sketches/Draft": "a sketch",
    });
    const prog = program();
    const jots = kindWith(f, SPEC, prog);
    const sketches = kindWith(f, { type: "sketch", label: "Sketches" }, prog);
    await jots.kind.start();
    await sketches.kind.start();
    expect(jots.windows.map((w) => w.doc.path)).toEqual([`${JOT_DRAFTS}/Draft`]);
    expect(sketches.windows.map((w) => w.doc.path)).toEqual([
      "/Home/Library/jotter/Drafts/Sketches/Draft",
    ]);
  });

  test("start with nothing answering onOpen fails at once and makes no draft", async () => {
    const f = fake();
    const kind = makeDocumentKind(program(), SPEC, new AbortController().signal, f.deps);
    expect(kind.start()).rejects.toThrow("onOpen");
    await tick();
    expect(f.drafts).toBe(0);
  });
});

describe("where a kind's drafts are", () => {
  const appless = () => makeProgram({ title: "Scratch", path: "", app: "", end() {} });

  test("a program that is no app never keeps drafts in a real app's folder", async () => {
    const f = fake();
    // A kind labelled like a real app's id: its drafts must not land in
    // Text's own Drafts.
    const { kind, windows } = kindWith(f, { type: "txt", label: "text" }, appless());
    expect(await kind.create()).toBe(true);
    const path = fixtureValue(windows[0], "draft window").doc.path;
    expect(path.startsWith(`${vfsAppDataFolder("text")}/`)).toBe(false);
    expect(path).toBe(`${vfsAppDataFolder("scripts")}/Drafts/text/Draft 1`);
  });

  test("a label that is not one folder name is refused where the kind is declared", () => {
    const f = fake();
    for (const label of ["a/b", "..", ".", ""]) {
      expect(() =>
        makeDocumentKind(program(), { type: "jot", label }, new AbortController().signal, f.deps),
      ).toThrow(`label ${JSON.stringify(label)}`);
    }
  });
});

describe("a new document", () => {
  test("create opens a new draft through onOpen", async () => {
    const f = fake({ "/Home/Documents/Jots/Old.jot": "x" });
    const { kind, windows } = kindWith(f);
    expect(await kind.create()).toBe(true);
    expect(f.drafts).toBe(1);
    expect(windows).toHaveLength(1);
    expect(requiredFixtureValue(windows[0], "windows[0]").doc.isDraft).toBe(true);
    expect(requiredFixtureValue(windows[0], "windows[0]").doc.path).toBe(`${JOT_DRAFTS}/Draft 1`);
    expect(f.installed).toHaveLength(1);
  });

  test("create's opened callback hears only the draft that create made", async () => {
    const f = fake({ "/a.jot": "x" });
    const { kind, windows } = kindWith(f);
    const heard: string[][] = [[], []];
    const one = kind.create(
      (e) => void requiredFixtureValue(heard[0], "heard[0]").push(e.document.path),
    );
    const file = kind.open("/a.jot");
    const two = kind.create(
      (e) => void requiredFixtureValue(heard[1], "heard[1]").push(e.document.path),
    );
    expect(await Promise.all([one, file, two])).toEqual([true, true, true]);
    expect(windows).toHaveLength(3);
    // Each call heard exactly its own draft, never the file or the other draft.
    expect(heard.map((h) => h.length)).toEqual([1, 1]);
    expect(requiredFixtureValue(heard[0], "heard[0]")[0]).not.toBe(
      requiredFixtureValue(heard[1], "heard[1]")[0],
    );
    for (const h of heard) expect(h[0]).toContain("/Drafts/");
  });

  test("create's opened callback is not called when onOpen fails", async () => {
    const f = fake();
    const kind = makeDocumentKind(program(), SPEC, new AbortController().signal, f.deps);
    kind.onOpen(() => {
      throw new Error("no window");
    });
    let called = 0;
    const failure = await kind
      .create(() => void called++)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).toMatchObject({ message: "no window" });
    expect(called).toBe(0);
  });

  test("a throwing opened callback is logged and create still succeeds", async () => {
    const f = fake();
    const { kind, windows } = kindWith(f);
    const err = console.warn;
    const logged: unknown[][] = [];
    console.warn = (...a: unknown[]) => void logged.push(a);
    try {
      expect(
        await kind.create(() => {
          throw new Error("boom");
        }),
      ).toBe(true);
    } finally {
      console.warn = err;
    }
    expect(windows).toHaveLength(1);
    expect(logged.length).toBeGreaterThan(0);
  });

  test("create after the signal aborts opens nothing", async () => {
    const f = fake();
    const life = new AbortController();
    const { kind, windows } = kindWith(f, SPEC, program(), life);
    life.abort();
    expect(await kind.create()).toBe(false);
    expect(f.drafts).toBe(0);
    expect(windows).toHaveLength(0);
  });

  test("create with nothing answering onOpen fails at once and makes no draft", async () => {
    const f = fake();
    const kind = makeDocumentKind(program(), SPEC, new AbortController().signal, f.deps);
    const failure = await kind.create().then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: "NO_HANDLER" });
    expect(f.drafts).toBe(0);
  });
});

describe("a kind that only views its files", () => {
  const ZIPS: DocumentKindSpec = {
    label: "Archives",
    icon: "archive",
    content: "view",
    exts: ["zip", "tar.gz"],
  };
  /** Files whose bodies nothing may read. */
  const unread = (files: Record<string, string>): Fake => {
    const f = fake(files);
    const deps = f.deps as { -readonly [K in keyof KindDeps]: KindDeps[K] };
    deps.readById = () => Promise.reject(new Error("a viewed file was read"));
    deps.writeById = () => Promise.reject(new Error("a viewed file was written"));
    return f;
  };

  test("a window gets the file's path and no value; nothing is read, and there is no Undo or Revert", async () => {
    const f = unread({ "/Home/Photos.zip": "PK" });
    const { kind, windows } = kindWith(f, ZIPS);
    expect(await kind.open("/Home/Photos.zip")).toBe(true);
    const { win, doc } = fixtureValue(windows[0], "the viewer's window");
    expect([doc.path, doc.name, doc.value, doc.isDraft]).toEqual([
      "/Home/Photos.zip",
      "Photos.zip",
      null,
      false,
    ]);
    expect([doc.editable, doc.edited, doc.sharing]).toEqual([false, false, false]);
    // Photos.zip and Photos.tar.gz are two files: the title says which.
    expect([win.getTitle(), windowSystem(win).isDocument()]).toEqual(["Photos.zip", true]);
    const installed = fixtureValue(f.installed[0], "its document chrome");
    expect(installed).toMatchObject({ inode: "1", history: null, revert: null });
    expect(installed.cfg).toMatchObject({
      canCreate: false,
      fileAccept: ".zip,.tar.gz",
      appLabel: "Archives",
      fileIcon: "px-archive",
    });
    expect([installed.cfg.type, installed.cfg.draftBody, installed.cfg.exporter]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(() => {
      doc.set("x", "Typing");
    }).toThrow("only viewed");
    await doc.save();
  });

  test("opened again its window comes forward; it follows a rename and closes when the file goes", async () => {
    const f = unread({ "/Home/Photos.zip": "" });
    const { kind, windows } = kindWith(f, ZIPS);
    await kind.open("/Home/Photos.zip");
    await kind.open("/Home/Photos.zip");
    expect(windows).toHaveLength(1);
    const { win, doc } = fixtureValue(windows[0], "the viewer's window");
    expect(f.reshown).toEqual([win]);
    const moved: string[] = [];
    doc.onPathChange((e) => void moved.push(e.path));
    fixtureValue(f.follower("1"), "file follower").onPath("/Home/Old/Pictures.zip");
    expect([doc.path, win.getTitle(), moved]).toEqual([
      "/Home/Old/Pictures.zip",
      "Pictures.zip",
      ["/Home/Old/Pictures.zip"],
    ]);
    fixtureValue(f.follower("1"), "file follower").onGone();
    expect(f.closeBoxes).toEqual([win]);
  });

  test("a file the file system cannot name by inode keeps the path it was opened from", async () => {
    const f = unread({ "/Discs/Old/Games.zip": "" });
    (f.deps as { pathFor: KindDeps["pathFor"] }).pathFor = () => Promise.resolve(null);
    const { kind, windows } = kindWith(f, ZIPS);
    expect(await kind.open("/Discs/Old/Games.zip")).toBe(true);
    expect(fixtureValue(windows[0], "the viewer's window").doc.path).toBe("/Discs/Old/Games.zip");
  });

  test("launched with no file it shows the Open dialog; Cancel leaves no window and no draft", async () => {
    const f = unread({ "/Home/Photos.zip": "" });
    f.picks.push(null, "/Home/Photos.zip");
    const cancelled = kindWith(f, ZIPS);
    await cancelled.kind.start();
    expect([f.dialogs.length, cancelled.windows.length, f.drafts]).toEqual([1, 0, 0]);
    const picked = kindWith(f, ZIPS);
    await picked.kind.start();
    expect(picked.windows.map((w) => w.doc.path)).toEqual(["/Home/Photos.zip"]);
    // Only the files it was launched with.
    const quiet = kindWith(f, ZIPS);
    await quiet.kind.start({ drafts: false });
    expect([f.dialogs.length, quiet.windows.length]).toEqual([2, 0]);
  });

  test("launched with a file it asks nothing, and takes only the files it shows", async () => {
    const f = unread({ "/a.ZIP": "", "/b.tar.gz": "", "/c.gz": "" });
    const prog = program();
    deliverIntent(prog, { kind: "open", paths: ["/a.ZIP", "/c.gz"] });
    const { kind, windows } = kindWith(f, ZIPS, prog);
    await kind.start();
    expect(windows.map((w) => w.doc.path)).toEqual(["/a.ZIP"]);
    expect(f.dialogs).toHaveLength(0);
    expect(offerIntent(prog, { kind: "open", paths: ["/b.tar.gz"] })).toBe(true);
    expect(offerIntent(prog, { kind: "open", paths: ["/c.gz"] })).toBe(false);
  });

  test("choose() shows one dialog at a time and says whether something was picked", async () => {
    const f = unread({ "/Home/Photos.zip": "" });
    f.picks.push("/Home/Photos.zip");
    const { kind, windows } = kindWith(f, ZIPS);
    expect(await Promise.all([kind.choose(), kind.choose()])).toEqual([true, true]);
    expect([f.dialogs.length, windows.length]).toEqual([1, 1]);
    expect(await kind.choose()).toBe(false);
    expect(f.dialogs).toHaveLength(2);
  });

  test("create() is refused: there is nothing to create", async () => {
    const f = unread({});
    const { kind } = kindWith(f, ZIPS);
    const failure = await kind.create().then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: "VIEW_ONLY" });
    expect(f.drafts).toBe(0);
  });

  test("a spec that contradicts itself is refused where the kind is declared", () => {
    const f = fake();
    const declare = (spec: DocumentKindSpec) => () =>
      makeDocumentKind(program(), spec, new AbortController().signal, f.deps);
    expect(declare({ ...ZIPS, type: "zip" })).toThrow("no type, exports or share");
    expect(declare({ ...ZIPS, exports: ["txt"] })).toThrow("no type, exports or share");
    expect(declare({ ...ZIPS, exts: [] })).toThrow("needs exts");
    expect(declare({ ...ZIPS, exts: [".zip"] })).toThrow("without its dot");
    expect(declare({ ...SPEC, exts: ["zip"] })).toThrow('"view" document kind');
    expect(declare({ label: "Jots" })).toThrow("needs a file type");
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
    // The host's window leaves the session as it closes, before its last save.
    const installed = fixtureValue(hostFake.installed[0], "installed host document");
    expect(installed.cfg.isSharing?.(hostWin)).toBe(true);
    await installed.cfg.stopSharing?.(hostWin);
    expect([doc.sharing, installed.cfg.isSharing?.(hostWin)]).toEqual([false, false]);
  });

  test("one session, one window: a second open of an invite brings its window forward", async () => {
    const hub = createTestSessionHub();
    const ada = { pubkey: "a".repeat(64), screenName: "Ada" };
    const bob = { pubkey: "b".repeat(64), screenName: "Bob" };
    const share: DocumentKindSpec = { ...SPEC, share: true, scheme: "jot" };
    const hostFake = fake({ "/Home/Documents/Jots/Plan.jot": "draft one" });
    (hostFake.deps as { host: KindDeps["host"] }).host = (o) =>
      promiseFrom(() => hub.sessions(ada).host(o));
    const host = kindWith(hostFake, share);
    await host.kind.open("/Home/Documents/Jots/Plan.jot");
    requiredFixtureValue(
      requiredFixtureValue(host.windows[0], "host.windows[0]").win.command(DOCUMENT_SHARE_COMMAND),
      'requiredFixtureValue(host.windows[0], "host.windows[0]").win.command(DOCUMENT_SHARE_COMMAND)',
    ).run();
    await tick();
    await tick();
    const invite = requiredFixtureValue(hub.hostedBy(ada.pubkey)[0], "hub.hostedBy(ada.pubkey)[0]");

    const peerFake = fake();
    let joins = 0;
    (peerFake.deps as { join: KindDeps["join"] }).join = (i) => {
      joins++;
      return promiseFrom(() => hub.sessions(bob).join(i));
    };
    const peer = kindWith(peerFake, share);
    // Two at once, then one more: one join, one window, brought forward.
    const both = await Promise.all([peer.kind.join(invite), peer.kind.join(invite)]);
    expect(both).toEqual([true, true]);
    expect(await peer.kind.join(invite)).toBe(true);
    expect(joins).toBe(1);
    expect(peer.windows).toHaveLength(1);
    expect(peerFake.reshown).toEqual([
      requiredFixtureValue(peer.windows[0], "peer.windows[0]").win,
    ]);
    // The host opening its own invite brings its document's window forward.
    expect(await host.kind.join(invite)).toBe(true);
    expect(host.windows).toHaveLength(1);
    expect(hostFake.reshown).toEqual([
      requiredFixtureValue(host.windows[0], "host.windows[0]").win,
    ]);
  });

  test("an invite whose window's session died joins afresh", async () => {
    const hub = createTestSessionHub();
    const ada = { pubkey: "a".repeat(64), screenName: "Ada" };
    const bob = { pubkey: "b".repeat(64), screenName: "Bob" };
    const share: DocumentKindSpec = { ...SPEC, share: true, scheme: "jot" };
    const hostFake = fake({ "/Home/Documents/Jots/Plan.jot": "draft one" });
    (hostFake.deps as { host: KindDeps["host"] }).host = (o) =>
      promiseFrom(() => hub.sessions(ada).host(o));
    const host = kindWith(hostFake, share);
    await host.kind.open("/Home/Documents/Jots/Plan.jot");
    const command = requiredFixtureValue(
      requiredFixtureValue(host.windows[0], "host.windows[0]").win.command(DOCUMENT_SHARE_COMMAND),
      'requiredFixtureValue(host.windows[0], "host.windows[0]").win.command(DOCUMENT_SHARE_COMMAND)',
    );
    command.run();
    await tick();
    await tick();
    const invite = requiredFixtureValue(hub.hostedBy(ada.pubkey)[0], "hub.hostedBy(ada.pubkey)[0]");
    const peerFake = fake();
    let joins = 0;
    (peerFake.deps as { join: KindDeps["join"] }).join = (i) => {
      joins++;
      return promiseFrom(() => hub.sessions(bob).join(i));
    };
    const peer = kindWith(peerFake, share);
    expect(await peer.kind.join(invite)).toBe(true);
    await hub.drain();
    await tick();
    // The host stops: the peer's session is dead.
    command.run();
    await hub.drain();
    await tick();
    const dead = requiredFixtureValue(peer.windows[0], "peer.windows[0]");
    expect(dead.doc.editable).toBe(false);
    expect(await peer.kind.join(invite)).toBe(true);
    expect(joins).toBe(2);
    expect(peerFake.closeBoxes).toEqual([dead.win]);
    expect(peerFake.reshown).toEqual([]);
    expect(peer.windows).toHaveLength(2);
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
  test("a file the handler refuses on a system open (Recents, the Open dialog) is told as the file opener tells it", async () => {
    const f = fake({ [`${JOT_DRAFTS}/Future.jot`]: "x" });
    const kind = makeDocumentKind(program(), SPEC, new AbortController().signal, f.deps);
    kind.onOpen(() => {
      throw new Error("This jot was saved by a newer Jotter.");
    });
    const warn = console.warn;
    console.warn = () => {};
    try {
      // The launch reopens the draft through the cfg's open, as Recents does.
      await kind.start({ drafts: true });
    } finally {
      console.warn = warn;
    }
    expect(f.reported[0]).toBe("Can’t open “Future.jot” — This jot was saved by a newer Jotter.");
    // open() is the caller's: it hears the error and nothing is shown twice.
    f.reported.length = 0;
    await kind.open(`${JOT_DRAFTS}/Future.jot`).catch(() => {});
    expect(f.reported).toEqual([]);
  });

  test("two system opens of one refused file at once tell the user once", async () => {
    const path = `${JOT_DRAFTS}/Future.jot`;
    const f = fake({ [path]: "x" });
    // Two system opens of the same file at once (Recents and the Open dialog).
    f.deps.restoreDrafts = async (cfg) => {
      await Promise.all([cfg.open(path), cfg.open(path)]);
      return 1;
    };
    const kind = makeDocumentKind(program(), SPEC, new AbortController().signal, f.deps);
    let asked = 0;
    kind.onOpen(async () => {
      asked++;
      await Promise.resolve();
      throw new Error("This jot was saved by a newer Jotter.");
    });
    const warn = console.warn;
    console.warn = () => {};
    try {
      await kind.start({ drafts: true });
    } finally {
      console.warn = warn;
    }
    expect(asked).toBe(1);
    expect(f.reported).toEqual(["Can’t open “Future.jot” — This jot was saved by a newer Jotter."]);
  });

  test("a refusal is told once: not over a shown window, not after a block reported it", async () => {
    const f = fake({
      [`${JOT_DRAFTS}/Shown.jot`]: "x",
      [`${JOT_DRAFTS}/Wren.jot`]: "y",
    });
    const kind = makeDocumentKind(program(), SPEC, new AbortController().signal, f.deps);
    kind.onOpen((e) => {
      if (e.document.path.endsWith("Wren.jot"))
        throw new YoreError("DocumentKind.Open failed", "BLOCK_FAILED");
      new Window({ frame: { name: "jot" }, document: e.document });
      throw new Error("the form failed after showing");
    });
    const warn = console.warn;
    console.warn = () => {};
    try {
      await kind.start({ drafts: true });
    } finally {
      console.warn = warn;
    }
    expect(f.reported).toEqual([]);
  });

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
