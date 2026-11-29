import { promiseFrom } from "../../std/promise.ts";
import { required as strictFixture } from "../../std/testing/required.ts";
// A made document app on the real run host (runtime.ts, real windows mounted
// by the desktop's window host on a recorded desktop, a real file system on
// disk): its document kind (lib/documents.ts) opens its drafts and files in
// copies of the document form, each window made with its document and
// mounted with the document chrome — the dirty mark, saving, the draft
// question on close, rename-follow, history and revert, recents — and a
// YoreLink peer's copy with no file chrome (R8).

import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindAppRuntime } from "../../system/apps.ts";
import { createAppRuntime } from "../../system/apps/internal/app-runtime.ts";
import type { AppFactoryContext } from "../../system/apps/internal/app-registry-types.ts";
import { bindWindowMounts } from "../../system/windows/mount.ts";
import { createDesktopWindowMounts } from "../../system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../system/windows/internal/desktop-window-system.ts";
import { environmentRootHost } from "../../system/windows/internal/semantic-window-mounts.ts";
import { createNativeVfs } from "../../system/apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../system/files/internal/files-binding.ts";
import { applicationVfs } from "../../system/files/internal/vfs-instance.ts";
import * as files from "../../system/files.ts";
import {
  getWindowClosePrompt,
  getWindowHistory,
  getWindowRevert,
} from "../../system/windows/internal/window-policy-state.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import { isDocumentEdited, storedDocumentRecents } from "../../system/documents.ts";
import { windowSystem, type Window } from "../../gui/internal/widgets/window.ts";
import { recordingWindowEnvironment } from "../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { desktopHostServices } from "../../../shell/desktop-host-services.ts";
import { setCode } from "./form-model.ts";
import { windowFrameNode } from "../../gui/internal/window-frame/frame-node.ts";
import { WindowTitleIcon } from "../../gui/internal/window-frame/title-icon.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";
import { documentProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { startRun, type RunCallbacks, type RunHandle, type RunOutput } from "./runtime.ts";
import { createTestSessionHub } from "./test-session.ts";

/** The answer the draft question ("Delete this draft?") gets next. */
let deleteDraft = true;
const asked: string[] = [];
// Module mocks are process-wide in Bun and other suites share the worker:
// both are put back in afterAll, from copies taken before mocking.
const realDialogs = { ...(await import("../../system/dialog.ts")) };
await mock.module("../../system/dialog.ts", () => ({
  ...realDialogs,
  confirmDialog: (message: string) => {
    return promiseFrom(() => {
      asked.push(message);
      return deleteDraft;
    });
  },
}));
/** Who YoreLink.host / join act as: a session hub's users, not the network. */
const hub = createTestSessionHub();
const ADA = { pubkey: "a".repeat(64), screenName: "Ada" };
const BOB = { pubkey: "b".repeat(64), screenName: "Bob" };
let who = ADA;
const realYoreLink = { ...(await import("../../net/yorelink.ts")) };
await mock.module("../../net/yorelink.ts", () => ({
  ...realYoreLink,
  host: (o: { name?: string; scheme?: string }) => promiseFrom(() => hub.sessions(who).host(o)),
  join: (invite: string) => promiseFrom(() => hub.sessions(who).join(invite)),
}));

const host = recordingWindowEnvironment(1024, 720, { host: desktopHostServices() });
const releases: (() => void)[] = [];
let folder = "";
let vfs: ReturnType<typeof createNativeVfs> | null = null;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "yore-run-documents-"));
  // The recents live in the desktop's storage.
  releases.push(bindTestStorage(new Map()));
  vfs = createNativeVfs({ rootDirectory: folder, catalog: {} });
  await vfs.init();
  releases.push(bindFileSystem({ ...applicationVfs(vfs), invalidate: vfs.invalidate }));
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  releases.push(installDesktopEnvironment(host.environment));
  releases.push(bindDesktopWindowSystem(system));
  releases.push(
    bindAppRuntime(
      createAppRuntime({
        catalog: {},
        events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
        scheduling: {
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          scheduleFrame: () => () => {},
        },
        windows: { showHideMilliseconds: 0, close: () => promiseFrom(() => true) },
        createFactoryContext: (scope) => ({ appId: scope.appId }) as AppFactoryContext,
        loadDevelopmentHost: () => {
          return promiseFrom(() => {
            throw new Error("No development host");
          });
        },
      }),
    ),
  );
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  releases.push(
    bindWindowMounts(mounts),
    () => {
      mounts.dispose();
    },
    () => {
      system.dispose();
    },
  );
});
afterAll(async () => {
  await mock.module("../../system/dialog.ts", () => realDialogs);
  await mock.module("../../net/yorelink.ts", () => realYoreLink);
  // Every run ended with its documents written (finish), so nothing is
  // left to write: the file system closes (its queue drained), then goes.
  for (const run of runs) await finish(run);
  for (const release of releases.reverse()) release();
  await vfs?.dispose();
  await rm(folder, { recursive: true, force: true });
});

interface Run {
  readonly handle: RunHandle;
  readonly output: RunOutput[];
  /** Wait until `done`, flushing the recorded desktop. */
  pump(done: () => boolean, what: string): Promise<void>;
  /** The run's windows that show a document. */
  documents(): Window[];
}

/** Every run a test started. */
const runs: Run[] = [];

/** End `run` once what its documents hold is written: each document saves
 *  now, so its window's close has nothing left to write. */
async function finish(run: Run): Promise<void> {
  for (const win of run.documents()) await win.document?.save();
  run.handle.end();
  await run.handle.ended;
}

function start(p: ProjectDoc = documentProject()): Run {
  const output: RunOutput[] = [];
  let state = "";
  const cb: RunCallbacks = {
    output: (e) => void output.push(e),
    print: () => {},
    state: (s) => void (state = s),
    diagnostics: () => {},
    showCode: () => {},
    code: () => "",
    projectName: () => "Document App",
  };
  const handle = startRun(p, cb, {
    app: "document-app",
    mode: "app",
    title: "Document App",
    path: "",
    placeKey: "document-app",
  });
  const run: Run = {
    handle,
    output,
    async pump(done, what) {
      for (let i = 0; i < 400 && !done(); i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        host.scheduler.flush();
      }
      if (!done()) throw new Error(`never ${what}: ${JSON.stringify({ state, output })}`);
    },
    documents: () => handle.windows().filter((w) => w.document !== null),
  };
  runs.push(run);
  return run;
}

/** Wait until `done` answers true. */
async function until(run: Run, done: () => Promise<boolean>, what: string): Promise<void> {
  let ok = false;
  for (let i = 0; i < 200 && !ok; i++) {
    ok = await done();
    if (!ok) await settle(run, 20);
  }
  if (!ok) throw new Error(`never ${what}`);
}

const settle = async (run: Run, ms = 800) => {
  const until = Date.now() + ms;
  await run.pump(() => Date.now() > until, "settled");
};

/** The Document App template, its folders named `label` (each test its own
 *  drafts), shared over YoreLink when `share`. */
function project(label: string, share = false): ProjectDoc {
  const p = documentProject();
  return {
    ...p,
    project: {
      ...p.project,
      app: {
        ...p.project.app,
        ...(share ? { scheme: "docapp" } : {}),
        document: {
          ...strictFixture(p.project.app.document, "expected p.project.app.document"),
          label,
          share,
        },
      },
    },
  };
}

/** Inspect the actual frame tree, including the title's file proxy. */
function titleIcons(node: WidgetNode): number {
  return (
    (node instanceof WindowTitleIcon ? 1 : 0) +
    node.childNodes.reduce((sum, child) => sum + titleIcons(child), 0)
  );
}

const typed = (win: Window) => windowSystem(win).instanceKey();

/** The user's close box on a document window, as the desktop runs it: the
 *  document chrome's question (a draft's "Delete this draft?"), then — when
 *  accepted — the window's own close request (a form's: its close()). */
async function userClose(win: Window): Promise<void> {
  const prompt = getWindowClosePrompt(win);
  if (prompt && !(await prompt())) return;
  windowSystem(win).pressCloseBox();
}

// The run host pumps a real VM and a recorded desktop: generous limits for
// a loaded CI host (each test takes about a second here).
describe("a made document app (R8)", () => {
  test("starts on a new draft: a copy of its document form, made with the document, with the chrome", async () => {
    const run = start(project("Starts"));
    try {
      await run.pump(() => run.documents().length === 1, "a document window");
      const win = strictFixture(run.documents()[0], "expected run.documents()[0]");
      const doc = strictFixture(win.document, "expected win.document");
      // A made app's kind keeps its drafts in its own folder in the app's Drafts.
      expect(doc.path).toBe(`${files.appDataFolder("document-app")}/Drafts/Starts/Draft`);
      expect([doc.isDraft, win.getTitle(), windowSystem(win).isDocument()]).toEqual([
        true,
        "Draft",
        true,
      ]);
      expect(titleIcons(windowFrameNode(win))).toBe(1);
      expect(String(typed(win))).toBe(
        String(
          strictFixture(await files.stat(doc.path), "expected (await files.stat(doc.path))").id,
        ),
      );
      // Its history and revert are the document's (Undo, History, Revert to ▸).
      expect(getWindowHistory(win)).not.toBeNull();
      expect(getWindowRevert(win)?.enabled()).toBe(true);
      // Its Load filled the editor from the document: not the user's edit.
      expect(isDocumentEdited(win)).toBe(false);
      // An edit marks it and is saved as editing pauses.
      doc.set("Hello from a document", "Typing");
      expect(isDocumentEdited(win)).toBe(true);
      await settle(run);
      expect((await files.readById(String(typed(win)))).body).toBe("Hello from a document");
      // Undo is the document's own: the value goes back, and is saved.
      strictFixture(getWindowHistory(win), "expected getWindowHistory(win)").undo();
      expect(doc.value).toBe("");
      expect(run.output.filter((o) => o.kind === "error")).toEqual([]);
    } finally {
      await finish(run);
    }
  }, 60_000);

  test("Load may initialize a draft without marking it edited or prompting on close", async () => {
    let p = project("Initialized");
    const f = strictFixture(p.forms[0], "expected p.forms[0]");
    p = replaceForm(
      p,
      f.id,
      setCode(
        f.doc,
        f.doc.code.replace(
          "    editor.value = document.value",
          '    document.set("Initialized in Load", "Load")\n    editor.value = document.value',
        ),
      ),
    );
    const run = start(p);
    try {
      await run.pump(() => run.documents().length === 1, "the initialized draft's window");
      const win = strictFixture(run.documents()[0], "expected run.documents()[0]");
      const inode = String(typed(win));
      expect(strictFixture(win.document, "expected win.document").value).toBe(
        "Initialized in Load",
      );
      expect(isDocumentEdited(win)).toBe(false);
      asked.length = 0;
      await userClose(win);
      await until(
        run,
        async () => (await files.statById(inode)) === null,
        "the untouched draft deleted",
      );
      expect(asked).toEqual([]);
      expect((await files.list(files.folder("trash"))).some((e) => e.id === inode)).toBe(false);
      expect(run.output.filter((o) => o.kind === "error")).toEqual([]);
    } finally {
      await finish(run);
    }
  }, 60_000);

  test("a file it is launched with opens instead of its drafts; asked again, its window comes forward", async () => {
    const path = `${files.folder("documents")}/Launched/Plan.wrench-doc`;
    await files.mkdir(`${files.folder("documents")}/Launched`).catch(() => {});
    await files.write(path, { type: "wrench-doc", creator: "document-app", body: "the plan" });
    const drafts = `${files.appDataFolder("document-app")}/Drafts/Launched`;
    await files.mkdir(files.appDataFolder("document-app")).catch(() => {});
    await files.mkdir(`${files.appDataFolder("document-app")}/Drafts`).catch(() => {});
    await files.mkdir(drafts).catch(() => {});
    await files.write(`${drafts}/Draft`, {
      type: "wrench-doc",
      creator: "document-app",
      body: "an old draft",
    });
    const run = start(project("Launched"));
    // A cold launch by a double-clicked file: before the program has booted.
    run.handle.deliver({ kind: "open", paths: [path] });
    try {
      await run.pump(() => run.documents().length === 1, "the launched file's window");
      await settle(run, 300);
      expect(
        run.documents().map((w) => strictFixture(w.document, "expected w.document").value),
      ).toEqual(["the plan"]);
      const win = strictFixture(run.documents()[0], "expected run.documents()[0]");
      // Opened again (Program.openFile, a second double-click): no second window.
      run.handle.deliver({ kind: "open", paths: [path] });
      await settle(run, 300);
      expect(run.documents()).toEqual([win]);
      // Edited, a saved file joins the recents.
      strictFixture(win.document, "expected win.document").set("the new plan", "Typing");
      const recents = () => storedDocumentRecents({ appLabel: "Launched", open: () => {} });
      await run.pump(() => recents().includes(path), "the file in the recents");
    } finally {
      await finish(run);
    }
  }, 60_000);

  test("the file follows a rename: the window's title and the document's path", async () => {
    const run = start(project("Renames"));
    try {
      await run.pump(() => run.documents().length === 1, "a document window");
      const win = strictFixture(run.documents()[0], "expected run.documents()[0]");
      await files.mkdir("/Home/Documents/Renames").catch(() => {});
      await files.move(
        strictFixture(win.document, "expected win.document").path,
        "/Home/Documents/Renames/Shopping.wrench-doc",
      );
      await run.pump(() => win.getTitle() === "Shopping", "retitled");
      expect([
        strictFixture(win.document, "expected win.document").path,
        strictFixture(win.document, "expected win.document").isDraft,
      ]).toEqual(["/Home/Documents/Renames/Shopping.wrench-doc", false]);
      expect(getWindowRevert(win)?.enabled()).toBe(true);
    } finally {
      await finish(run);
    }
  }, 60_000);

  test("closing a draft: untouched, it goes silently; edited, the question — Cancel keeps it, Delete sends it to the Trash", async () => {
    const run = start(project("Closes"));
    try {
      await run.pump(() => run.documents().length === 1, "a document window");
      const first = strictFixture(run.documents()[0], "expected run.documents()[0]");
      const firstPath = strictFixture(first.document, "expected first.document").path;
      const firstId = String(typed(first));
      asked.length = 0;
      await userClose(first);
      await until(run, async () => (await files.stat(firstPath)) === null, "the draft gone");
      expect([first.isClosed(), asked]).toEqual([true, []]);
      expect(await files.statById(firstId)).toBeNull();

      // A second draft, edited: closing asks first.
      const run2 = start(project("Closes"));
      try {
        await run2.pump(() => run2.documents().length === 1, "a new draft's window");
        const win = strictFixture(run2.documents()[0], "expected run2.documents()[0]");
        const path = strictFixture(win.document, "expected win.document").path;
        const inode = String(typed(win));
        strictFixture(win.document, "expected win.document").set("worth keeping?", "Typing");
        deleteDraft = false;
        await userClose(win);
        expect(asked).toHaveLength(1);
        expect(win.isClosed()).toBe(false);
        expect(run2.documents()).toEqual([win]);
        expect(await files.stat(path)).not.toBeNull();
        deleteDraft = true;
        await userClose(win);
        expect(asked).toHaveLength(2);
        await until(run2, async () => (await files.stat(path)) === null, "the draft moved");
        expect(win.isClosed()).toBe(true);
        const trashed = await files.list(files.folder("trash"));
        const discarded = trashed.find((e) => e.id === inode);
        expect(discarded?.originalPath).toBe(path);
        expect((await files.readById(inode)).body).toBe("worth keeping?");
      } finally {
        await finish(run2);
      }
    } finally {
      await finish(run);
    }
  }, 60_000);

  test("a draft the program closes is kept", async () => {
    const run = start(project("Keeps"));
    try {
      await run.pump(() => run.documents().length === 1, "a document window");
      const path = strictFixture(
        strictFixture(run.documents()[0], "expected run.documents()[0]").document,
        "expected run.documents()[0]!.document",
      ).path;
      run.handle.end();
      await settle(run, 300);
      expect(await files.stat(path)).not.toBeNull();
    } finally {
      await finish(run);
    }
  }, 60_000);

  test("revert reads the restored file back into the document", async () => {
    const run = start(project("Reverts"));
    try {
      await run.pump(() => run.documents().length === 1, "a document window");
      const win = strictFixture(run.documents()[0], "expected run.documents()[0]");
      const doc = strictFixture(win.document, "expected win.document");
      doc.set("first", "Typing");
      await settle(run);
      await files.writeById(String(typed(win)), {
        type: "wrench-doc",
        creator: "document-app",
        body: "as it was",
      });
      await strictFixture(getWindowRevert(win), "expected getWindowRevert(win)").apply();
      expect(doc.value).toBe("as it was");
    } finally {
      await finish(run);
    }
  }, 60_000);
});

describe("a shared document app (R8, G7.3)", () => {
  test("the host's window offers YoreLink…; an invite opens a peer's copy with no file chrome", async () => {
    who = ADA;
    const host = start(project("Shares", true));
    try {
      await host.pump(() => host.documents().length === 1, "the host's window");
      const win = strictFixture(host.documents()[0], "expected host.documents()[0]");
      strictFixture(win.document, "expected win.document").set("shared text", "Typing");
      const share = win.command("document.share");
      expect(share?.getLabel()).toBe("YoreLink…");
      strictFixture(share, "expected share").run();
      await host.pump(() => hub.hostedBy(ADA.pubkey).length === 1, "a session");
      const invite = strictFixture(
        hub.hostedBy(ADA.pubkey)[0],
        "expected hub.hostedBy(ADA.pubkey)[0]",
      );
      await host.pump(
        () => strictFixture(share, "expected share").getLabel() === "Stop YoreLink",
        "relabeled",
      );

      who = BOB;
      const peer = start(project("Shares", true));
      peer.handle.deliver({
        kind: "url",
        url: invite,
        scheme: "docapp",
        rest: invite.slice(invite.indexOf(":") + 1),
      });
      try {
        await peer.pump(() => peer.documents().length === 1, "the peer's window");
        const copy = strictFixture(peer.documents()[0], "expected peer.documents()[0]");
        await hub.drain();
        await peer.pump(
          () => strictFixture(copy.document, "expected copy.document").value === "shared text",
          "the host's text",
        );
        expect(windowSystem(copy).isDocument()).toBe(false);
        expect(titleIcons(windowFrameNode(copy))).toBe(0);
        expect(getWindowClosePrompt(copy)).toBeNull();
        expect(getWindowRevert(copy)).toBeNull();
        expect(isDocumentEdited(copy)).toBe(false);
        expect(copy.command("document.share")).toBeNull();
        expect(getWindowHistory(copy)).toBeNull();
      } finally {
        await finish(peer);
      }
    } finally {
      await finish(host);
    }
  }, 60_000);
});
