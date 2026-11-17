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
import type { DocumentHistory } from "./value-document.ts";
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
    history: DocumentHistory;
  }[];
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
      readById: async (id) => ({ body: map.get(pathOf(id) ?? "")?.body ?? "" }),
      writeById: async (id, rec) => {
        const p = pathOf(id);
        if (p) map.get(p)!.body = String(rec.body);
      },
      pathFor: async (id) => pathOf(id),
      follow: (id, on) => {
        followers.set(id, on);
        return () => followers.delete(id);
      },
      isWritable: () => true,
      markEdited: (win) => void f.edited.add(win),
      isEdited: (win) => f.edited.has(win),
      setTimeout: (fn) => (queueMicrotask(fn), null),
      clearTimeout: () => {},
      inodeOf: async (p) => map.get(p)?.id ?? null,
      createDraft: async (cfg) => {
        const path = `/Home/Library/${cfg.appLabel}/Drafts/Draft ${++f.drafts}`;
        map.set(path, { id: String(++next), body: "" });
        return path;
      },
      restoreDrafts: async (cfg) => {
        const drafts = [...map.keys()].filter((p) => p.includes("/Drafts/"));
        for (const p of drafts) await cfg.open(p);
        return drafts.length;
      },
      isDraftPath: (_cfg, p) => p.includes("/Drafts/"),
      removeDraft: async (path, edited) => void f.removed.push({ path, edited }),
      install: (win, doc) => {
        keys.set(win, doc.inode);
        f.installed.push({ win, cfg: doc.cfg, inode: doc.inode, history: doc.history });
      },
      instanceKey: (win) => keys.get(win) ?? null,
      onDesktop: (win) => f.onDesktop.has(win),
      onLeave: (win, fn) => void (leaves.get(win) ?? leaves.set(win, []).get(win)!).push(fn),
      pressCloseBox: (win) => void f.closeBoxes.push(win),
      reshow: (win) => void f.reshown.push(win),
      host: async () => {
        throw new Error("no sessions here");
      },
      join: async () => {
        throw new Error("no sessions here");
      },
      noteParticipants: () => {},
      showInvite: async () => {},
      toggleInvite: () => {},
      answersExport: (format) => format === "html",
      askExport: async (format, value) => `<${format}>${String(value)}`,
      pdf: async (text) => `PDF(${text})`,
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
    const win = new Window({ frame: { name: `jot-${windows.length}` }, document: e.document });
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
    const { win, doc } = windows[0]!;
    expect(win.document).toBe(doc);
    expect([doc.value, doc.name, win.getTitle()]).toEqual(["milk", "Shopping.jot", "Shopping"]);
    expect([win.label(), windowSystem(win).isDocument()]).toEqual(["Shopping", true]);
    expect(f.installed).toHaveLength(1);
    expect(f.installed[0]).toMatchObject({ win, inode: "1" });
    expect(f.installed[0]!.cfg).toMatchObject({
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
      const doc = windows[0]!.doc;
      doc.set("xy", "Add");
      doc.set("xyz", "Add");
      const steps = f.installed[0]!.history.timeline().steps.map((s) => s.label);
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
    const { win, doc } = windows[0]!;
    doc.set("filled in by Load", "Load");
    expect(f.edited.has(win)).toBe(false);
    f.onDesktop.add(win);
    doc.set("typed", "Typing");
    expect(f.edited.has(win)).toBe(true);
    await tick();
    expect(f.files.get("/a.jot")!.body).toBe("typed");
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
    const { win, doc } = windows[0]!;
    f.follower("1")!.onPath("/Home/Documents/Jots/Renamed.jot");
    expect([doc.path, win.getTitle()]).toEqual(["/Home/Documents/Jots/Renamed.jot", "Renamed"]);
    f.follower("1")!.onGone();
    expect(f.closeBoxes).toEqual([win]);
  });
});

describe("closing a window", () => {
  test("a draft the user closed goes (an edited one to the Trash); a close the program makes keeps it", async () => {
    const f = fake();
    const { kind, windows } = kindWith(f);
    await kind.start();
    expect(windows).toHaveLength(1);
    const { win } = windows[0]!;
    const cfg = f.installed[0]!.cfg;
    // The user closed it: the chrome accepted the close (beforeClose).
    await cfg.beforeClose!(win);
    f.edited.add(win);
    // Mounted while it leaves: the window's state is read then.
    Object.defineProperty(win, "lifecycle", { value: "mounted" });
    f.leave(win);
    await tick();
    expect(f.removed).toEqual([{ path: "/Home/Library/Jots/Drafts/Draft 1", edited: true }]);
    expect(f.follower(f.installed[0]!.inode)).toBeUndefined();

    // Closed by the program: the draft stays.
    await kind.open(await f.deps.createDraft(cfg));
    const second = windows[1]!.win;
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

describe("a new document", () => {
  test("create opens a new draft through onOpen", async () => {
    const f = fake({ "/Home/Documents/Jots/Old.jot": "x" });
    const { kind, windows } = kindWith(f);
    expect(await kind.create()).toBe(true);
    expect(f.drafts).toBe(1);
    expect(windows).toHaveLength(1);
    expect(windows[0]!.doc.isDraft).toBe(true);
    expect(windows[0]!.doc.path).toBe("/Home/Library/Jots/Drafts/Draft 1");
    expect(f.installed).toHaveLength(1);
  });

  test("create's opened callback hears only the draft that create made", async () => {
    const f = fake({ "/a.jot": "x" });
    const { kind, windows } = kindWith(f);
    const heard: string[][] = [[], []];
    const one = kind.create((e) => void heard[0]!.push(e.document.path));
    const file = kind.open("/a.jot");
    const two = kind.create((e) => void heard[1]!.push(e.document.path));
    expect(await Promise.all([one, file, two])).toEqual([true, true, true]);
    expect(windows).toHaveLength(3);
    // Each call heard exactly its own draft, never the file or the other draft.
    expect(heard.map((h) => h.length)).toEqual([1, 1]);
    expect(heard[0]![0]).not.toBe(heard[1]![0]);
    for (const h of heard) expect(h[0]).toContain("/Drafts/");
  });

  test("create's opened callback is not called when onOpen fails", async () => {
    const f = fake();
    const kind = makeDocumentKind(program(), SPEC, new AbortController().signal, f.deps);
    kind.onOpen(() => {
      throw new Error("no window");
    });
    let called = 0;
    await expect(kind.create(() => void called++)).rejects.toThrow("no window");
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
    await expect(kind.create()).rejects.toMatchObject({ code: "NO_HANDLER" });
    expect(f.drafts).toBe(0);
  });
});

describe("Export ▸", () => {
  test("the program's onExport answer, or a text document's own text", async () => {
    const f = fake({ "/a.jot": "hello" });
    const { kind, windows } = kindWith(f, { ...SPEC, exports: ["html", "txt", "pdf"] });
    await kind.open("/a.jot");
    const cfg = f.installed[0]!.cfg;
    const win = windows[0]!.win;
    expect(cfg.exporter?.formats).toEqual(["html", "txt", "pdf"]);
    expect(await cfg.exporter!.build(win, "html")).toBe("<html>hello");
    expect(await cfg.exporter!.build(win, "txt")).toBe("hello");
    expect(await cfg.exporter!.build(win, "pdf")).toBe("PDF(hello)");
  });
});

describe("YoreLink", () => {
  test("a file's window lists YoreLink…; a peer's copy has no file, no chrome, and follows the host", async () => {
    const hub = createTestSessionHub();
    const ada = { pubkey: "a".repeat(64), screenName: "Ada" };
    const bob = { pubkey: "b".repeat(64), screenName: "Bob" };
    const share: DocumentKindSpec = { ...SPEC, share: true, scheme: "jot" };
    const hostFake = fake({ "/Home/Documents/Jots/Plan.jot": "draft one" });
    (hostFake.deps as { host: KindDeps["host"] }).host = async (o) => hub.sessions(ada).host(o);
    const host = kindWith(hostFake, share);
    await host.kind.open("/Home/Documents/Jots/Plan.jot");
    const hostWin = host.windows[0]!.win;
    const command = hostWin.command(DOCUMENT_SHARE_COMMAND);
    expect(command?.getLabel()).toBe("YoreLink…");
    command!.run();
    await tick();
    await tick();
    const doc = host.windows[0]!.doc;
    expect(doc.sharing).toBe(true);
    expect(command!.getLabel()).toBe("Stop YoreLink");

    const peerFake = fake();
    const invite = hub.hostedBy(ada.pubkey)[0]!;
    (peerFake.deps as { join: KindDeps["join"] }).join = async (i) => hub.sessions(bob).join(i);
    const peer = kindWith(peerFake, share);
    expect(await peer.kind.join(invite)).toBe(true);
    const peerWin = peer.windows[0]!.win;
    expect(peerFake.installed).toHaveLength(0);
    expect(windowSystem(peerWin).isDocument()).toBe(false);
    expect(peerWin.command(DOCUMENT_SHARE_COMMAND)).toBeNull();
    await hub.drain();
    await tick();
    expect(peer.windows[0]!.doc.value).toBe("draft one");
    expect(documentTitle(peer.windows[0]!.doc.path)).toBe("Plan");
  });

  test("one session, one window: a second open of an invite brings its window forward", async () => {
    const hub = createTestSessionHub();
    const ada = { pubkey: "a".repeat(64), screenName: "Ada" };
    const bob = { pubkey: "b".repeat(64), screenName: "Bob" };
    const share: DocumentKindSpec = { ...SPEC, share: true, scheme: "jot" };
    const hostFake = fake({ "/Home/Documents/Jots/Plan.jot": "draft one" });
    (hostFake.deps as { host: KindDeps["host"] }).host = async (o) => hub.sessions(ada).host(o);
    const host = kindWith(hostFake, share);
    await host.kind.open("/Home/Documents/Jots/Plan.jot");
    host.windows[0]!.win.command(DOCUMENT_SHARE_COMMAND)!.run();
    await tick();
    await tick();
    const invite = hub.hostedBy(ada.pubkey)[0]!;

    const peerFake = fake();
    let joins = 0;
    (peerFake.deps as { join: KindDeps["join"] }).join = async (i) => {
      joins++;
      return hub.sessions(bob).join(i);
    };
    const peer = kindWith(peerFake, share);
    // Two at once, then one more: one join, one window, brought forward.
    const both = await Promise.all([peer.kind.join(invite), peer.kind.join(invite)]);
    expect(both).toEqual([true, true]);
    expect(await peer.kind.join(invite)).toBe(true);
    expect(joins).toBe(1);
    expect(peer.windows).toHaveLength(1);
    expect(peerFake.reshown).toEqual([peer.windows[0]!.win]);
    // The host opening its own invite brings its document's window forward.
    expect(await host.kind.join(invite)).toBe(true);
    expect(host.windows).toHaveLength(1);
    expect(hostFake.reshown).toEqual([host.windows[0]!.win]);
  });

  test("an invite whose window's session died joins afresh", async () => {
    const hub = createTestSessionHub();
    const ada = { pubkey: "a".repeat(64), screenName: "Ada" };
    const bob = { pubkey: "b".repeat(64), screenName: "Bob" };
    const share: DocumentKindSpec = { ...SPEC, share: true, scheme: "jot" };
    const hostFake = fake({ "/Home/Documents/Jots/Plan.jot": "draft one" });
    (hostFake.deps as { host: KindDeps["host"] }).host = async (o) => hub.sessions(ada).host(o);
    const host = kindWith(hostFake, share);
    await host.kind.open("/Home/Documents/Jots/Plan.jot");
    const command = host.windows[0]!.win.command(DOCUMENT_SHARE_COMMAND)!;
    command.run();
    await tick();
    await tick();
    const invite = hub.hostedBy(ada.pubkey)[0]!;
    const peerFake = fake();
    let joins = 0;
    (peerFake.deps as { join: KindDeps["join"] }).join = async (i) => {
      joins++;
      return hub.sessions(bob).join(i);
    };
    const peer = kindWith(peerFake, share);
    expect(await peer.kind.join(invite)).toBe(true);
    await hub.drain();
    await tick();
    // The host stops: the peer's session is dead.
    command.run();
    await hub.drain();
    await tick();
    const dead = peer.windows[0]!;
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
    const { win, doc } = windows[0]!;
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
    const { win, doc } = windows[0]!;
    Object.defineProperty(win, "lifecycle", { value: "mounted" });
    f.leave(win);
    await tick();
    expect(() => new Window({ frame: { name: "late" }, document: doc })).toThrow("closed");
    expect(f.installed).toHaveLength(1);
  });
});

describe("telling the user", () => {
  test("a file the handler refuses on a system open (Recents, the Open dialog) is told as the file opener tells it", async () => {
    const f = fake({ "/Home/Library/Jots/Drafts/Future.jot": "x" });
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
    await kind.open("/Home/Library/Jots/Drafts/Future.jot").catch(() => {});
    expect(f.reported).toEqual([]);
  });

  test("two system opens of one refused file at once tell the user once", async () => {
    const path = "/Home/Library/Jots/Drafts/Future.jot";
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
      "/Home/Library/Jots/Drafts/Shown.jot": "x",
      "/Home/Library/Jots/Drafts/Wren.jot": "y",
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
