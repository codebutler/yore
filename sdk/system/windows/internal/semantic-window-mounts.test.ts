import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { required } from "../../../std/testing/required.ts";
import { Box, Window } from "../../../gui/toolkit.ts";
import { recordingWindowEnvironment as recordingEnvironment } from "../../../gui/test-environment.ts";
import { toolkitApp } from "./toolkit-app.ts";
import { createAppWindowContext } from "../../apps/internal/app-window-context.ts";
import type { AppFactoryContext, AppProcessScope } from "../../apps/internal/app-registry-types.ts";
import {
  createSemanticWindowMounts,
  type DesktopWindowComposition,
  environmentDesktopWindowComposition,
} from "./semantic-window-mounts.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import type { ToolkitAppWindowContext } from "../toolkit-context.ts";
import { makeDocumentKind, type KindDeps } from "../../../lib/documents/internal/kind.ts";
import { installKindWindow } from "../../../lib/documents/internal/install.ts";
import { makeProgram } from "../../program/internal/program.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function processScope(appId: string, { openOnly = false }: { openOnly?: boolean } = {}) {
  let live = true;
  const windows = new Map<Window, object>();
  const scope: AppProcessScope = {
    appId,
    current: () => live,
    ownsWindow: (window) => live && windows.has(window) && window.lifecycle === "mounted",
    windows: () =>
      [...windows.keys()].filter(
        (window) => !openOnly || !windowSystem(window).frameState().closed,
      ),
    ownWindow: (window) => {
      if (!live) throw new Error("stale process");
      if (windows.has(window)) throw new Error("duplicate window");
      const token = {};
      windows.set(window, token);
      return () => {
        if (windows.get(window) === token) windows.delete(window);
      };
    },
    own: () => () => {},
  };
  return { scope, retire: () => (live = false) };
}

test("a hidden singleton remains cached for its exact process scope", async () => {
  const host = fixture();
  const owner = processScope("probe", { openOnly: true });
  const replacement = processScope("probe", { openOnly: true });
  const manifest = { app: "probe", title: "Retained", singleton: true, body: new Box() } as const;
  try {
    const first = await host.mounts.mountWindow(manifest, owner.scope);
    host.system.show(first);
    host.system.hide(first);
    expect(windowSystem(first).frameState()).toMatchObject({ closed: true, visible: false });
    expect(owner.scope.windows()).toEqual([]);
    expect(owner.scope.ownsWindow(first)).toBe(true);

    const shownAgain = await host.mounts.mountWindow(manifest, owner.scope);
    expect(shownAgain).toBe(first);
    expect(first.lifecycle).toBe("mounted");
    expect(host.environment.mountedRoots).toBe(1);

    const relaunched = await host.mounts.mountWindow(manifest, replacement.scope);
    expect(relaunched).not.toBe(first);
    expect(first.lifecycle).toBe("disposed");
    expect(owner.scope.ownsWindow(first)).toBe(false);
    expect(replacement.scope.ownsWindow(relaunched)).toBe(true);
    expect(host.environment.mountedRoots).toBe(1);
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

function fixture(transients = false) {
  const host = recordingEnvironment();
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: () => {},
  });
  const lateErrors: unknown[] = [];
  const mounts = createSemanticWindowMounts(
    { ...environmentDesktopWindowComposition(host.environment), transients },
    system,
    (error) => lateErrors.push(error),
  );
  return { ...host, system, mounts, lateErrors };
}

test("prebuilt windows receive the same titlebar-free sheet chrome as new windows", async () => {
  const host = fixture(true);
  try {
    const parent = await host.mounts.mountWindow({ app: "probe", title: "Parent" }, null);
    const content = new Box();
    const prebuilt = new Window({ frame: { name: "Prebuilt", label: "Dialog" } }).child(content);
    const frame = windowFrameNode(prebuilt);
    expect(frame.childNodes.some((node) => node.kind === "window-titlebar")).toBe(true);
    const sheet = await host.mounts.mountWindow(
      { app: "probe", title: "Dialog", sheet: parent },
      null,
      prebuilt,
    );
    expect(sheet).toBe(prebuilt);
    expect(frame.childNodes.some((node) => node.kind === "window-titlebar")).toBe(false);
    expect(widgetKernel(frame).state.content.windowFrame).toMatchObject({
      sheet: true,
      noTitlebar: true,
    });
    expect(sheet.childNodes).toContain(content);
    expect(windowFrameNode(parent).childNodes.some((node) => node.kind === "window-titlebar")).toBe(
      true,
    );
    const created = await host.mounts.mountWindow(
      { app: "probe", title: "Created", sheet: parent },
      null,
    );
    expect(
      windowFrameNode(created).childNodes.some((node) => node.kind === "window-titlebar"),
    ).toBe(false);
    expect(() => windowSystem(sheet).prepareSheet()).toThrow("before mounting");
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("a late old-record mount cannot displace the relaunched record's root", async () => {
  const host = fixture();
  const old = processScope("probe");
  const replacement = processScope("probe");
  const body = deferred<Box>();
  try {
    const stale = host.mounts.mountWindow(
      { app: "probe", title: "Old", body: () => body.promise },
      old.scope,
    );
    await Promise.resolve();
    old.retire();

    const next = await host.mounts.mountWindow(
      { app: "probe", title: "Replacement", body: new Box() },
      replacement.scope,
    );
    expect(host.environment.mountedRoots).toBe(1);
    expect(host.system.windows()).toEqual([next]);
    expect(replacement.scope.windows()).toEqual([next]);

    body.resolve(new Box());
    {
      expect(stale).rejects.toThrow("ownership became stale");
      await Promise.resolve();
    }
    expect(host.environment.mountedRoots).toBe(1);
    expect(host.system.windows()).toEqual([next]);
    expect(old.scope.windows()).toEqual([]);
    expect(replacement.scope.windows()).toEqual([next]);
    expect(host.lateErrors).toEqual([]);
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("setup failure rolls back the root, registration, and exact process acquisition", async () => {
  const host = fixture();
  const owner = processScope("probe");
  let failedWindow: Window | null = null;
  try {
    {
      expect(
        host.mounts.mountWindow(
          {
            app: "probe",
            title: "Failure",
            body: new Box(),
            setup: (window) => {
              failedWindow = window;
              throw new Error("setup failed");
            },
          },
          owner.scope,
        ),
      ).rejects.toThrow("setup failed");
      await Promise.resolve();
    }
    expect(required<Window>(failedWindow, "expected failed window").lifecycle).toBe("disposed");
    expect(owner.scope.windows()).toEqual([]);
    expect(host.environment.mountedRoots).toBe(0);
    expect(host.system.windows()).toEqual([]);
    expect(host.renderer.unmounts).toHaveLength(1);
    expect(host.lateErrors).toEqual([]);
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("normal admission rejects unknown and unavailable host semantics before body effects", async () => {
  const host = fixture();
  const owner = processScope("probe");
  let bodies = 0;
  try {
    {
      expect(
        host.mounts.mountWindow(
          {
            app: "probe",
            title: "Unsupported",
            body: () => {
              bodies++;
              return new Box();
            },
            left: 10,
          } as Parameters<typeof host.mounts.mountWindow>[0],
          owner.scope,
        ),
      ).rejects.toThrow("Unsupported normal-window manifest capability: left");
      await Promise.resolve();
    }
    {
      expect(
        host.mounts.mountWindow(
          {
            app: "probe",
            title: "Renderer styling",
            singleton: true,
            // The runtime boundary must reject this legacy renderer-only field.
            // @ts-expect-error Preserve this invalid runtime manifest as a fixture.
            classNames: "custom-frame",
            body: () => {
              bodies++;
              return new Box();
            },
          },
          owner.scope,
        ),
      ).rejects.toThrow("Unsupported normal-window manifest capability: classNames");
      await Promise.resolve();
    }
    {
      expect(
        host.mounts.mountWindow(
          {
            app: "probe",
            title: "Document",
            instanceKey: "inode",
            document: { appLabel: "Probe", open: () => {} },
            body: () => {
              bodies++;
              return new Box();
            },
          },
          owner.scope,
        ),
      ).rejects.toThrow("does not provide document policy");
      await Promise.resolve();
    }
    expect(bodies).toBe(0);
    expect(host.environment.mountedRoots).toBe(0);
    expect(host.system.windows()).toEqual([]);
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("semantic close actions and successful mount ownership share the exact teardown lifetime", async () => {
  const host = fixture();
  const owner = processScope("probe");
  let closes = 0;
  try {
    const appWindow = await host.mounts.mountWindow(
      {
        app: "probe",
        title: "Retained",
        body: new Box(),
        onClose: () => {
          closes++;
        },
      },
      owner.scope,
    );
    expect(owner.scope.windows()).toEqual([appWindow]);
    expect(await host.system.close(appWindow)).toBe(true);
    expect(closes).toBe(1);
    expect(appWindow.lifecycle).toBe("mounted");
    expect(host.system.windows()).toEqual([appWindow]);

    appWindow.dispose();
    expect(host.system.windows()).toEqual([]);
    expect(owner.scope.windows()).toEqual([appWindow]);
    await Promise.resolve();
    expect(owner.scope.windows()).toEqual([]);
    expect(host.environment.mountedRoots).toBe(0);
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("a scope retired while the async root host resolves cleans that exact unpublished mount", async () => {
  const host = recordingEnvironment();
  const owner = processScope("probe");
  const replacement = processScope("probe");
  const mounted = deferred<undefined>();
  let mountedWindow: Window | null = null;
  let mountCalls = 0;
  let setups = 0;
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: () => {},
  });
  const base = environmentDesktopWindowComposition(host.environment);
  const composition: DesktopWindowComposition = {
    ...base,
    host: {
      mountWindow: (appWindow) => {
        if (mountCalls++ > 0) return base.host.mountWindow(appWindow);
        mountedWindow = appWindow;
        const uiMount = host.environment.mount(appWindow);
        return mounted.promise.then(() => uiMount);
      },
    },
  };
  const mounts = createSemanticWindowMounts(composition, system, () => {});
  try {
    const pending = mounts.mountWindow(
      {
        app: "probe",
        title: "Stale host",
        body: new Box(),
        setup: () => setups++,
      },
      owner.scope,
    );
    await Promise.resolve();
    expect(host.environment.mountedRoots).toBe(1);
    owner.retire();
    const next = await mounts.mountWindow(
      { app: "probe", title: "Replacement", body: new Box() },
      replacement.scope,
    );
    expect(host.environment.mountedRoots).toBe(2);
    expect(system.windows()).toEqual([next]);
    mounted.resolve(undefined);

    {
      expect(pending).rejects.toThrow("ownership became stale");
      await Promise.resolve();
    }
    expect(required<Window>(mountedWindow, "expected mounted window").lifecycle).toBe("disposed");
    expect(setups).toBe(0);
    expect(host.environment.mountedRoots).toBe(1);
    expect(system.windows()).toEqual([next]);
    expect(owner.scope.windows()).toEqual([]);
    expect(replacement.scope.windows()).toEqual([next]);
  } finally {
    mounts.dispose();
    system.dispose();
    host.environment.dispose();
  }
});

test("composition disposal during awaited presentation completion skips setup and rolls back", async () => {
  const host = recordingEnvironment();
  const owner = processScope("probe");
  const completion = deferred<undefined>();
  let completionStarted = false;
  let mountedWindow: Window | null = null;
  let setups = 0;
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: () => {},
  });
  const base = environmentDesktopWindowComposition(host.environment);
  const composition: DesktopWindowComposition = {
    ...base,
    presentation: {
      ...base.presentation,
      completeWindowMount: (appWindow) => {
        mountedWindow = appWindow;
        completionStarted = true;
        return completion.promise;
      },
    },
  };
  const mounts = createSemanticWindowMounts(composition, system, () => {});
  try {
    const pending = mounts.mountWindow(
      {
        app: "probe",
        title: "Disposed composition",
        body: new Box(),
        setup: () => setups++,
      },
      owner.scope,
    );
    const isCompletionStarted = () => completionStarted;
    while (!isCompletionStarted()) await Promise.resolve();
    mounts.dispose();

    {
      expect(pending).rejects.toThrow("disposed");
      await Promise.resolve();
    }
    completion.resolve(undefined);
    await Promise.resolve();
    await Promise.resolve();
    expect(required<Window>(mountedWindow, "expected mounted window").lifecycle).toBe("disposed");
    expect(setups).toBe(0);
    expect(host.environment.mountedRoots).toBe(0);
    expect(system.windows()).toEqual([]);
    expect(owner.scope.windows()).toEqual([]);
  } finally {
    mounts.dispose();
    system.dispose();
    host.environment.dispose();
  }
});

test("a prebuilt window keeps its exact identity and body through presentation", async () => {
  const host = fixture();
  const owner = processScope("probe");
  const body = new Box();
  const win = new Window().title("Built in code").child(body);
  try {
    const mounted = await host.mounts.mountWindow(
      {
        app: "probe",
        title: win.name(),
        label: win.getTitle(),
        contentWidth: 320,
        contentHeight: 180,
      },
      owner.scope,
      win,
    );
    expect(mounted).toBe(win);
    expect(owner.scope.ownsWindow(win)).toBe(true);
    expect(win.childNodes).toContain(body);
    expect(win.getTitle()).toBe("Built in code");
    expect(host.environment.mountedRoots).toBe(1);
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
  expect(win.lifecycle).toBe("disposed");
  expect(host.environment.mountedRoots).toBe(0);
});

test("prebuilt document forms retain their inode without reading or replacing the mount cache", async () => {
  const host = fixture();
  const owner = processScope("probe");
  const manifest = { app: "probe", title: "Document", instanceKey: "inode" };
  try {
    const cached = await host.mounts.mountWindow(manifest, owner.scope);
    const first = new Window().child(new Box());
    const second = new Window().child(new Box());
    const mounted = await Promise.all(
      [first, second].map((win) => host.mounts.mountWindow(manifest, owner.scope, win)),
    );
    expect(mounted).toEqual([first, second]);
    for (const win of mounted) {
      expect(windowSystem(win).instanceKey()).toBe("inode");
      expect(owner.scope.ownsWindow(win)).toBe(true);
    }
    expect(host.mounts.get("probe", "inode")).toBe(cached);
    first.dispose();
    expect(second.lifecycle).toBe("mounted");
    expect(cached.lifecycle).toBe("mounted");
    expect(host.environment.mountedRoots).toBe(2);
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("toolkit hide-on-close stays local and retains the hidden instance until quit", async () => {
  const host = fixture();
  const owner = processScope("probe", { openOnly: true });
  const windows = createAppWindowContext(owner.scope, {
    mounts: host.mounts,
    windowSystem: host.system,
    show: (win) => host.system.show(win),
    hide: (win) => {
      host.system.hide(win);
    },
    close: (win) => host.system.close(win),
    onBeforeClose: () => () => {},
  });
  let builds = 0;
  let quits = 0;
  const app = toolkitApp(
    { appId: "probe", windows } as AppFactoryContext,
    { app: "probe", title: "Retained", singleton: true, hideOnClose: true },
    () => ++builds,
    {
      onQuit: () => {
        quits++;
      },
    },
  );
  try {
    await app.show();
    const win = host.system.windows()[0];
    expect(app.isVisible()).toBe(true);
    expect(await host.system.close(win)).toBe(true);
    expect(windowSystem(win).frameState().closed).toBe(true);
    expect(win.lifecycle).toBe("mounted");
    expect(app.isVisible()).toBe(false);
    await app.show();
    expect(host.system.windows()[0]).toBe(win);
    expect(builds).toBe(1);
    await host.system.close(win);
    const firstQuit = app.onQuit();
    const secondQuit = app.onQuit();
    expect(quits).toBe(1);
    await Promise.all([firstQuit, secondQuit]);
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("each toolkit show resolves to its own window's value, prepared before it shows", async () => {
  const host = fixture();
  const owner = processScope("probe");
  const windows = createAppWindowContext(owner.scope, {
    mounts: host.mounts,
    windowSystem: host.system,
    show: (win) => host.system.show(win),
    hide: (win) => {
      host.system.hide(win);
    },
    close: (win) => host.system.close(win),
    onBeforeClose: () => () => {},
  });
  let builds = 0;
  const app = toolkitApp(
    { appId: "probe", windows } as AppFactoryContext,
    { app: "probe", title: "Multi" },
    () => ({ n: ++builds, prepared: false }),
  );
  try {
    const [a, b] = await Promise.all([
      app.show((value) => {
        value.prepared = true;
      }),
      app.show(),
    ]);
    expect(a?.n).not.toBe(b?.n);
    expect(
      [
        required(a?.n, "first show should return a value"),
        required(b?.n, "second show should return a value"),
      ].sort((left, right) => left - right),
    ).toEqual([1, 2]);
    expect(a?.prepared).toBe(true);
    expect(b?.prepared).toBe(false);
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("sheet owner retirement cancels mounting without hiding a presentation failure", async () => {
  const { SheetOwnerRetired } = await import("./window-presentation-contract.ts");
  for (const fail of [false, true]) {
    const host = recordingEnvironment();
    const gate = deferred<undefined>();
    const failure = new Error("presentation failed after owner retirement");
    let started = false;
    let setups = 0;
    const system = new DesktopWindowSystem(host.scheduler, {
      windowsChanged: () => {},
      windowOpened: () => {},
      windowClosing: () => {},
      windowClosed: () => {},
    });
    const base = environmentDesktopWindowComposition(host.environment);
    const mounts = createSemanticWindowMounts(
      {
        ...base,
        transients: true,
        presentation: {
          ...base.presentation,
          completeWindowMount: async (_window, request) => {
            if (!request.sheet) return;
            started = true;
            await gate.promise;
            if (fail) throw failure;
          },
        },
      },
      system,
      () => {},
    );
    try {
      const parent = await mounts.mountWindow(
        { app: "probe", title: "Owner", body: new Box() },
        null,
      );
      const pending = mounts.mountWindow(
        {
          app: "dialog",
          title: "Export",
          sheet: parent,
          body: new Box(),
          setup: () => setups++,
        },
        null,
      );
      const observed = pending.then(
        () => null,
        (error: unknown) => error,
      );
      const isStarted = () => started;
      for (let attempt = 0; !isStarted() && attempt < 100; attempt++) await Promise.resolve();
      expect(started).toBe(true);
      parent.dispose();
      gate.resolve(undefined);
      const error = await observed;
      if (fail) expect(error).toBe(failure);
      else {
        expect(error).toBeInstanceOf(SheetOwnerRetired);
        expect((error as InstanceType<typeof SheetOwnerRetired>).owner).toBe(parent);
      }
      expect(setups).toBe(0);
      expect(host.environment.mountedRoots).toBe(0);
      expect(system.windows()).toEqual([]);
    } finally {
      mounts.dispose();
      system.dispose();
      host.environment.dispose();
    }
  }
});

test("a window mounted with a document gets the chrome once", async () => {
  // The chrome's installer and the kind's own install both count, so a
  // document's chrome reaching the window twice (or never) fails here.
  let legacyInstalls = 0;
  const host = recordingEnvironment();
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: () => {},
  });
  const mounts = createSemanticWindowMounts(
    environmentDesktopWindowComposition(host.environment, {
      install: () => {
        legacyInstalls++;
        return () => {};
      },
    }),
    system,
    () => {},
  );
  const owner = processScope("jotter");
  const windows: ToolkitAppWindowContext = createAppWindowContext(owner.scope, {
    mounts,
    windowSystem: system,
    show: (win) => system.show(win),
    hide: (win) => {
      system.hide(win);
    },
    close: (win) => system.close(win),
    onBeforeClose: () => () => {},
  });
  const files = new Map([["/Home/Documents/Jots/A.jot", { id: "1", body: "hi" }]]);
  const pathOf = (id: string) => [...files].find(([, f]) => f.id === id)?.[0] ?? null;
  let kindInstalls = 0;
  const deps: KindDeps = {
    readById: (id) => Promise.resolve({ body: files.get(pathOf(id) ?? "")?.body ?? "" }),
    writeById: () => Promise.resolve(),
    pathFor: (id) => Promise.resolve(pathOf(id)),
    follow: () => () => {},
    isWritable: () => true,
    markEdited: () => {},
    isEdited: () => false,
    setTimeout: (fn) => (queueMicrotask(fn), null),
    clearTimeout: () => {},
    inodeOf: (p) => Promise.resolve(files.get(p)?.id ?? null),
    createDraft: () => Promise.reject(new Error("no drafts here")),
    restoreDrafts: () => Promise.resolve(0),
    isDraftPath: () => false,
    removeDraft: () => Promise.resolve(),
    // The desktop's own install (lib/documents): the chrome's configuration
    // and the file, for the mount to install the document chrome with.
    install: (win, doc) => {
      kindInstalls++;
      installKindWindow(win, doc);
    },
    instanceKey: () => null,
    onDesktop: () => true,
    onLeave: () => {},
    pressCloseBox: () => {},
    reshow: () => {},
    host: () => Promise.reject(new Error("no sessions here")),
    join: () => Promise.reject(new Error("no sessions here")),
    noteParticipants: () => {},
    showInvite: () => Promise.resolve(),
    toggleInvite: () => {},
    answersExport: () => false,
    askExport: () => Promise.resolve(null),
    pdf: () => Promise.resolve(null),
    report: () => {},
  };
  const program = makeProgram({ title: "Jotter", path: "", app: "jotter", end() {} });
  const kind = makeDocumentKind(
    program,
    { type: "jot", label: "Jots", icon: "note" },
    new AbortController().signal,
    deps,
  );
  const shown: Window[] = [];
  const pending: { second: Promise<Window> | null } = { second: null };
  kind.onOpen(async (e) => {
    const win = await windows.mount({ app: "jotter", title: "jot", document: e.document });
    shown.push(win);
    const second = windows.mount({ app: "jotter", title: "jot", document: e.document });
    pending.second = second;
    await second.catch(() => {});
  });
  try {
    expect(await kind.open("/Home/Documents/Jots/A.jot")).toBe(true);
    expect(shown).toHaveLength(1);
    const win = requiredFixtureValue(shown[0], "shown[0]");
    expect(win.document?.path).toBe("/Home/Documents/Jots/A.jot");
    expect([win.getTitle(), windowSystem(win).isDocument()]).toEqual(["A", true]);
    expect(kindInstalls).toBe(1);
    // The mount installs the document chrome (doc.* commands, close prompt)
    // once, keyed by the file's inode.
    expect(legacyInstalls).toBe(1);
    expect(windowSystem(win).instanceKey()).toBe("1");
    const refused = await requiredFixtureValue(pending.second, "the second mount").then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({ code: "DOCUMENT_SHOWN" });
    expect(system.windows()).toEqual([win]);
  } finally {
    mounts.dispose();
    system.dispose();
    host.environment.dispose();
  }
});
