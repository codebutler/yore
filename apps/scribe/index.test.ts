import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { RenderSnapshot, WidgetId } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { required } from "../../sdk/std/testing/required.ts";
import * as files from "../../sdk/system/files.ts";
import * as documentPolicy from "../../sdk/system/documents.ts";
import * as mounts from "../../sdk/system/windows/mount.ts";
import * as windows from "../../sdk/system/windows.ts";
import * as toolkitWindows from "../../sdk/system/windows/toolkit-app.ts";
import * as follow from "../../sdk/system/files/follow.ts";
import * as views from "./view.ts";
import * as state from "./store.ts";
import * as scripts from "../../sdk/system/scripting.ts";
import { create } from "./index.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

const realBuildView = views.buildScribeView;
const realDiagnostics = state.createScribeDiagnostics;
const realRelease = state.releaseVM;
const file: files.FileEntry = {
  id: "scribe-fixture",
  path: "/Home/Documents/example.wren",
  name: "example.wren",
  type: "wren",
  creator: "droplet:example",
  body: "original source",
  modifiedAt: 7,
  size: 15,
};
function fixture(
  options: {
    read?: Promise<files.FileEntry>;
    write?: Promise<files.FileEntry>;
    stat?: files.FileEntry;
    mountFailure?: Error;
  } = {},
) {
  const host = recordingEnvironment();
  const documents = new Map<WidgetId, string>();
  const observe = (snapshot: RenderSnapshot): void => {
    const document = snapshot.state.content.codeEditor?.document;
    if (document !== undefined) documents.set(snapshot.id, document);
    for (const child of snapshot.children) observe(child);
  };
  const apply = host.renderer.apply.bind(host.renderer);
  host.renderer.apply = (tree, patches) => {
    apply(tree, patches);
    for (const patch of patches) {
      if (patch.type === "children") for (const child of patch.children) observe(child);
      else if (patch.type === "content" && patch.changes.codeEditor)
        documents.set(patch.id, patch.changes.codeEditor.document);
      else if (patch.type === "dispose") documents.delete(patch.id);
    }
  };
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) => {
    if (request.type === "code-editor" && request.action.type === "read-document")
      return {
        type: "code-editor",
        result: {
          type: "string",
          value: required(documents.get(request.id), "emitted code-editor document"),
        },
      };
    return command(tree, request);
  };
  const window = new Window({ frame: { name: "scribe-index" } });
  host.environment.mount(window);
  window.visible(true);
  let view: views.ScribeView | undefined;
  let callbacks: views.ScribeViewOpts | undefined;
  let beforeClose: ((win: Window) => void) | undefined;
  let built = false;
  const events: string[] = [];
  const viewSpies: Array<{ mockRestore(): void }> = [];
  const mount: typeof toolkitWindows.mountToolkitWindow = (_manifest, build) => {
    if (built) return Promise.resolve({ win: window, value: undefined });
    built = true;
    return Promise.resolve({ win: window, value: build(window) });
  };
  const write = spyOn(files, "writeById").mockImplementation(() => {
    events.push("write");
    return options.write ?? Promise.resolve(file);
  });
  const saveFailed = spyOn(documentPolicy, "documentSaveFailed").mockImplementation(() => {});
  const noted = spyOn(scripts, "noteScriptEdited").mockResolvedValue(undefined);
  const mocks = [
    write,
    saveFailed,
    noted,
    spyOn(files, "stat").mockResolvedValue(options.stat ?? file),
    spyOn(files, "readById").mockImplementation(() => options.read ?? Promise.resolve(file)),
    spyOn(files, "isWritablePath").mockReturnValue(true),
    // (No other program writes the fixture's file: nothing is watched.)
    spyOn(files, "watch").mockReturnValue({ cancel() {} } as unknown as files.FileWatch),
    spyOn(mounts, "getAllInstanceWindows").mockImplementation(() => (built ? [window] : [])),
    spyOn(toolkitWindows, "mountToolkitWindow").mockImplementation(mount),
    spyOn(window, "onUnload").mockImplementation((callback) => {
      beforeClose = () => {
        void callback();
      };
      return window;
    }),
    spyOn(windows, "showWindowGroup").mockImplementation(() => {
      events.push("show");
    }),
    spyOn(follow, "followById").mockImplementation(() => () => {
      events.push("unfollow");
    }),
    spyOn(state, "releaseVM").mockImplementation((entry) => {
      events.push("releaseVM");
      realRelease(entry);
    }),
    spyOn(state, "createScribeDiagnostics").mockImplementation((opts) => {
      // The real compiler checker is lazy. Retire it unused and exercise
      // diagnostics with a finite checker; this fixture never creates a VM/worker.
      opts.checker.dispose();
      return realDiagnostics({
        ...opts,
        checker: {
          checkWren: () => Promise.resolve([]),
          cancel() {},
          dispose() {
            events.push("checker-dispose");
          },
        },
      });
    }),
    spyOn(views, "buildScribeView").mockImplementation((root, opts) => {
      callbacks = opts;
      view = realBuildView(root, opts);
      const failure = options.mountFailure;
      if (failure)
        viewSpies.push(
          spyOn(view.handle, "mountEditor").mockImplementation(() => {
            throw failure;
          }),
        );
      const destroy = view.handle.destroyEditor.bind(view);
      viewSpies.push(
        spyOn(view.handle, "destroyEditor").mockImplementation(() => {
          events.push("destroyEditor");
          destroy();
        }),
      );
      return view;
    }),
  ];
  const app = create();
  return {
    host,
    window,
    app,
    write,
    saveFailed,
    noted,
    events,
    view: () => required(view, "Scribe view"),
    callbacks: () => required(callbacks, "Scribe callbacks"),
    close() {
      required(beforeClose, "Scribe close callback")(window);
    },
    edit(source: string) {
      required(view, "Scribe view").handle.editor.setValue(source);
      required(callbacks, "Scribe callbacks").onEditorChange(source);
    },
    async dispose() {
      await Promise.allSettled([app.onQuit()]);
      view?.dispose();
      for (const mock of viewSpies) mock.mockRestore();
      for (const mock of mocks) mock.mockRestore();
      window.dispose();
      host.environment.dispose();
    },
  };
}
async function drain() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

test("Scribe quit flushes the current editor with its original creator and waits after eager cleanup", async () => {
  const pending = Promise.withResolvers<files.FileEntry>();
  const f = fixture({ write: pending.promise });
  try {
    await f.app.show(file.path ?? undefined);
    f.events.length = 0;
    f.edit("final source");
    const quit = f.app.onQuit();
    expect(f.app.onQuit()).toBe(quit);
    expect(f.events).toEqual([
      "write",
      "unfollow",
      "releaseVM",
      "checker-dispose",
      "destroyEditor",
    ]);
    expect(f.write.mock.calls[0]).toEqual([
      "scribe-fixture",
      { type: "wren", creator: "droplet:example", body: "final source" },
      // Over the file as it was read, and no other.
      { window: f.window, base: { modifiedAt: file.modifiedAt, size: file.size } },
    ]);
    let settled = false;
    const complete = quit.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve(file);
    await complete;
    f.app.hide();
    expect(f.write).toHaveBeenCalledTimes(1);
  } finally {
    pending.resolve(file);
    await f.dispose();
  }
});

test("Scribe close before its initial read does not overwrite the file or initialize a retired editor", async () => {
  const pending = Promise.withResolvers<files.FileEntry>();
  const f = fixture({ read: pending.promise });
  try {
    const opened = f.app.openFile({ path: "/Home/Documents/example.wren" });
    expect(opened).toBeInstanceOf(Promise);
    await drain();
    f.close();
    pending.resolve(file);
    await opened;
    expect(f.write).not.toHaveBeenCalled();
    expect(f.events.includes("show")).toBe(false);
    expect(f.events).toContain("releaseVM");
    expect(f.events).toContain("destroyEditor");
    await f.app.onQuit();
  } finally {
    pending.resolve(file);
    await f.dispose();
  }
});

test("Scribe quit during the initial read waits for admission and never mounts, saves or shows the stale editor", async () => {
  const pending = Promise.withResolvers<files.FileEntry>();
  const f = fixture({ read: pending.promise });
  try {
    const opened = f.app.show("/Home/Documents/example.wren");
    await drain();
    let settled = false;
    const quit = f.app.onQuit().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve(file);
    await opened;
    await quit;
    expect(f.write).not.toHaveBeenCalled();
    expect(f.events.includes("show")).toBe(false);
    const count = f.events.length;
    await f.app.openFile({ path: "/Home/Documents/example.wren" });
    expect(f.events).toHaveLength(count);
  } finally {
    pending.resolve(file);
    await f.dispose();
  }
});

test("Scribe closing a ready window flushes once and app retirement joins that exact pending write chain", async () => {
  const pending = Promise.withResolvers<files.FileEntry>();
  const f = fixture({ write: pending.promise });
  try {
    await f.app.show("/Home/Documents/example.wren");
    f.edit("close-time source");
    f.close();
    f.close();
    expect(f.write).toHaveBeenCalledTimes(1);
    let settled = false;
    const quit = f.app.onQuit().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve(file);
    await quit;
    expect(f.write.mock.calls[0]?.[1].body).toBe("close-time source");
  } finally {
    pending.resolve(file);
    await f.dispose();
  }
});

test("Scribe owns an admitted Run completion and preserves it across eager VM release without running a VM", async () => {
  const pending = Promise.withResolvers<undefined>();
  const failure = { run: "callback failed" };
  const run = spyOn(state, "runEditor").mockImplementation(() => pending.promise);
  const f = fixture();
  try {
    await f.app.show("/Home/Documents/example.wren");
    expect(f.callbacks().onRun()).toBe(pending.promise);
    const quit = f.app.onQuit().catch((error: unknown) => error);
    pending.reject(failure);
    expect(await quit).toBe(failure);
    expect(f.events).toContain("releaseVM");
  } finally {
    pending.resolve(undefined);
    run.mockRestore();
    await f.dispose();
  }
});

test("Scribe retires every cleanup step after an editor failure and preserves both sync and admitted async failures", async () => {
  const pending = Promise.withResolvers<undefined>();
  const sync = new Error("editor read failed");
  const asyncFailure = { run: "late failure" };
  const run = spyOn(state, "runEditor").mockImplementation(() => pending.promise);
  const f = fixture();
  let read: { mockRestore(): void } | undefined;
  try {
    await f.app.show("/Home/Documents/example.wren");
    f.callbacks().onRun();
    // What it saved as it started is not looked at here.
    f.events.length = 0;
    read = spyOn(f.view().handle, "getEditorValue").mockImplementation(() => {
      throw sync;
    });
    const quit = f.app.onQuit().catch((error: unknown) => error);
    expect(f.events).toEqual(["unfollow", "releaseVM", "checker-dispose", "destroyEditor"]);
    pending.reject(asyncFailure);
    const error = await quit;
    if (!(error instanceof AggregateError))
      throw new Error("Expected both Scribe cleanup failures");
    expect(error.errors).toEqual([sync, asyncFailure]);
  } finally {
    pending.resolve(undefined);
    read?.mockRestore();
    run.mockRestore();
    await f.dispose();
  }
});

test("Scribe closed as it was opened writes nothing", async () => {
  const f = fixture();
  try {
    await f.app.show("/Home/Documents/example.wren");
    f.close();
    await f.app.onQuit();
    expect(f.write).not.toHaveBeenCalled();
  } finally {
    await f.dispose();
  }
});

test("Scribe shows a script whose text does not come with its record, and never saves over one it cannot read", async () => {
  const listed = { ...file, body: undefined };
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const cases: Array<[Uint8Array<ArrayBuffer>, string, number]> = [
    [new TextEncoder().encode("var a = 1"), "var a = 1", 1],
    [new Uint8Array([0x66, 0xe9, 0x65]), "", 0],
  ];
  for (const [bytes, shown, writes] of cases) {
    const read = spyOn(files, "readBlob").mockResolvedValue(new Blob([bytes]));
    const f = fixture({ stat: listed, read: Promise.resolve(listed) });
    try {
      await f.app.show("/Home/Documents/example.wren");
      expect(f.view().handle.getEditorValue()).toBe(shown);
      f.edit("var b = 2");
      await Promise.allSettled([f.app.onQuit()]);
      expect(f.write).toHaveBeenCalledTimes(writes);
    } finally {
      await f.dispose();
      read.mockRestore();
    }
  }
  logged.mockRestore();
});

test("Scribe tells of a failed save, and logs it, while awaiting the handled write", async () => {
  const pending = Promise.withResolvers<files.FileEntry>();
  const failure = { save: "failed" };
  const error = spyOn(console, "error").mockImplementation(() => {});
  const f = fixture({ write: pending.promise });
  try {
    await f.app.show("/Home/Documents/example.wren");
    f.edit("save failure source");
    const quit = f.app.onQuit();
    pending.reject(failure);
    await quit;
    expect(error.mock.calls[0]?.[1]).toBe(failure);
    expect(f.saveFailed.mock.calls).toEqual([[f.window, failure]]);
  } finally {
    pending.resolve(file);
    error.mockRestore();
    await f.dispose();
  }
});

test("Scribe rejects missing VFS id metadata instead of fabricating a window key", async () => {
  const f = fixture({ stat: { ...file, id: undefined } });
  try {
    const failure = await f.app
      .show("/Home/Documents/example.wren")
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error)) throw new Error("Expected VFS id admission failure");
    expect(failure.message).toBe("Scribe requires a VFS entry id");
    expect(f.write).not.toHaveBeenCalled();
    expect(await f.app.onQuit().catch((error: unknown) => error)).toBe(failure);
  } finally {
    await f.dispose();
  }
});

test("Scribe records editor initialization failure once through the tracked public open", async () => {
  const failure = new Error("editor initialization failed");
  const f = fixture({ mountFailure: failure });
  try {
    expect(await f.app.show("/Home/Documents/example.wren").catch((error: unknown) => error)).toBe(
      failure,
    );
    expect(await f.app.onQuit().catch((error: unknown) => error)).toBe(failure);
    expect(f.events).toContain("checker-dispose");
    expect(f.events).toContain("destroyEditor");
    expect(f.write).not.toHaveBeenCalled();
  } finally {
    await f.dispose();
  }
});

test("Scribe notes what a script was edited from and to, and nothing for an untouched one", async () => {
  const f = fixture();
  try {
    await f.app.show("/Home/Documents/example.wren");
    f.callbacks().onSave();
    expect(f.noted).not.toHaveBeenCalled();
    f.edit("one");
    f.callbacks().onSave();
    f.edit("two");
    f.callbacks().onSave();
    f.callbacks().onSave();
    expect(f.noted.mock.calls).toEqual([
      ["scribe-fixture", "original source", "one"],
      ["scribe-fixture", "one", "two"],
    ]);
  } finally {
    await f.dispose();
  }
});

test("a script begun empty is noted only once the user types in it", async () => {
  const f = fixture({ read: Promise.resolve({ ...file, body: "" }) });
  try {
    await f.app.show("/Home/Documents/example.wren");
    f.edit("put there by code");
    f.callbacks().onSave();
    expect(f.noted).not.toHaveBeenCalled();
  } finally {
    await f.dispose();
  }
  const g = fixture({ read: Promise.resolve({ ...file, body: "" }) });
  try {
    await g.app.show("/Home/Documents/example.wren");
    g.edit("typed");
    g.callbacks().onEditorUserEdit();
    g.callbacks().onSave();
    expect(g.noted.mock.calls).toEqual([["scribe-fixture", "", "typed"]]);
  } finally {
    await g.dispose();
  }
});
