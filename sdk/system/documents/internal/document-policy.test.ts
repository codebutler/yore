import { fixturePromise } from "../../../std/testing/promise.ts";
import { vfsWatch } from "../../files/internal/file-watch.ts";
import { expect, test } from "bun:test";
import { Box } from "../../../gui/toolkit.ts";
import { recordingWindowEnvironment as recordingEnvironment } from "../../../gui/test-environment.ts";
import {
  consumeRestoredDocumentEdited,
  installSemanticDocumentPolicy,
  markDocumentEdited,
  restoreDrafts,
  type DocumentDraftConfirmation,
} from "../model.ts";
import {
  createSemanticWindowMounts,
  environmentDesktopWindowComposition,
} from "../../windows/internal/semantic-window-mounts.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";
import { vfsAppDataFolder, vfsFolder } from "../../files/internal/vfs-folders.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import { bindDesktopWindowSystem } from "../../windows/internal/desktop-window-binding.ts";
import { setNotifyWorkerTransport } from "../../notify/internal/transport.ts";
import { documentSaved, documentSaveFailed } from "../../documents.ts";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fixture(options: {
  readonly confirmation: DocumentDraftConfirmation;
  readonly confirm?: () => Promise<DocumentDraftConfirmation>;
  readonly beforeClose?: () => void | Promise<void>;
  readonly save?: () => Promise<unknown>;
  readonly path?: string;
}) {
  const host = recordingEnvironment();
  const events: string[] = [];
  let removed = 0;
  let trashed = 0;
  const path = options.path ?? "/Home/Library/brush/Drafts/Draft";
  const vfs = Object.freeze({
    pathFor: () => fixturePromise(() => path),
    watch: () => vfsWatch(() => {}),
    statById: () => fixturePromise(() => ({ id: "inode-1", path })),
    remove: () => {
      return fixturePromise(() => {
        removed++;
        events.push("removed");
      });
    },
    moveToTrash: () => {
      return fixturePromise(() => {
        trashed++;
        events.push("trashed");
      });
    },
    folder: vfsFolder,
    appDataFolder: vfsAppDataFolder,
  }) as unknown as AppVfs;
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => events.push("windowClosing"),
    windowClosed: () => events.push("windowClosed"),
  });
  const mounts = createSemanticWindowMounts(
    environmentDesktopWindowComposition(host.environment, {
      install: (window, config) =>
        installSemanticDocumentPolicy(window, config, {
          confirmDeleteDraft: async () => {
            events.push(`confirm:${options.confirmation}`);
            return options.confirm ? options.confirm() : options.confirmation;
          },
          reportError: (error) => {
            throw error;
          },
        }),
    }),
    system,
    (error) => {
      throw error;
    },
  );
  const mount = () =>
    mounts.mountWindow(
      {
        app: "brush",
        title: "Brush",
        instanceKey: "inode-1",
        body: new Box(),
        document: {
          vfs,
          app: "brush",
          appLabel: "Brush",
          open: () => {},
          beforeClose: options.beforeClose,
          ...(options.save ? { save: options.save } : {}),
        },
      },
      null,
    );
  return {
    ...host,
    events,
    mount,
    mounts,
    system,
    counts: () => ({ removed, trashed }),
  };
}

function restorationVfs(id: string, body = "edited"): AppVfs {
  return Object.freeze({
    list: () => fixturePromise(() => [{ id, type: "image", name: "Draft" }]),
    read: () => fixturePromise(() => ({ id, type: "image", name: "Draft", body })),
    appDataFolder: vfsAppDataFolder,
  }) as unknown as AppVfs;
}

test("draft restoration awaits each real open and isolates equal inode ids by VFS instance", async () => {
  const opened = deferred<undefined>();
  const openStarted = deferred<undefined>();
  const vfsA = restorationVfs("same-inode");
  const vfsB = restorationVfs("same-inode");
  let openEntered = false;
  const configA = {
    vfs: vfsA,
    app: "brush",
    appLabel: "Brush",
    draftBody: { body: "" },
    open: async () => {
      openEntered = true;
      openStarted.resolve(undefined);
      await opened.promise;
    },
  };
  const configB = { ...configA, vfs: vfsB, open: async () => {} };
  const restoring = restoreDrafts(configA);
  await openStarted.promise;
  expect(openEntered).toBe(true);
  let settled = false;
  void restoring.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(consumeRestoredDocumentEdited(configB, "same-inode")).toBe(false);
  expect(consumeRestoredDocumentEdited(configA, "same-inode")).toBe(true);
  opened.resolve(undefined);
  expect(await restoring).toBe(1);
});

test("a rejected restored open propagates its exact failure without stranding edited ownership", async () => {
  const vfs = restorationVfs("rejected-inode");
  const config = {
    vfs,
    app: "brush",
    appLabel: "Brush",
    draftBody: { body: "" },
    // Retain the original failure value in this propagation/cleanup regression.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    open: () => Promise.reject(undefined),
  };
  let failure: unknown = Symbol("no failure");
  try {
    await restoreDrafts(config);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeUndefined();
  expect(consumeRestoredDocumentEdited(config, "rejected-inode")).toBe(false);
});

test("native document close fails closed when semantic confirmation is unavailable", async () => {
  const host = fixture({ confirmation: "unavailable" });
  try {
    const window = await host.mount();
    expect(await host.system.close(window)).toBe(false);
    expect(window.lifecycle).toBe("mounted");
    expect(host.events).toEqual(["confirm:unavailable"]);
    expect(host.counts()).toEqual({ removed: 0, trashed: 0 });
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("accepted document close awaits save before publication and continues default detach", async () => {
  const save = deferred<undefined>();
  const saveEntered = deferred<undefined>();
  let events: string[] = [];
  const host = fixture({
    confirmation: "confirmed",
    beforeClose: async () => {
      events.push("save-started");
      saveEntered.resolve(undefined);
      await save.promise;
      events.push("save-finished");
    },
  });
  events = host.events;
  try {
    const window = await host.mount();
    markDocumentEdited(window);
    const closing = host.system.close(window);
    await saveEntered.promise;
    expect(host.events).toEqual(["confirm:confirmed", "save-started"]);
    expect(window.lifecycle).toBe("mounted");
    save.resolve(undefined);
    expect(await closing).toBe(true);
    expect(host.events).toEqual([
      "confirm:confirmed",
      "save-started",
      "save-finished",
      "windowClosing",
      "trashed",
      "windowClosed",
    ]);
    expect(host.counts()).toEqual({ removed: 0, trashed: 1 });
    expect(window.lifecycle).toBe("disposed");
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("failed document save preserves falsey error and blocks publication and deletion", async () => {
  const host = fixture({
    confirmation: "confirmed",
    // (Not a draft: one whose deletion was confirmed gives its edits up.)
    path: "/Home/Documents/Picture",
    // Retain the original failure value in this propagation/cleanup regression.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    save: () => Promise.reject(undefined),
  });
  try {
    const window = await host.mount();
    markDocumentEdited(window);
    let failure: unknown = Symbol("no failure");
    try {
      await host.system.close(window);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeUndefined();
    expect(host.events).toEqual([]);
    expect(host.counts()).toEqual({ removed: 0, trashed: 0 });
    expect(window.lifecycle).toBe("mounted");
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("disposing document policy during confirmation prevents late save and deletion", async () => {
  const confirmation = deferred<DocumentDraftConfirmation>();
  const confirmEntered = deferred<undefined>();
  let saves = 0;
  const host = fixture({
    confirmation: "confirmed",
    confirm: () => {
      confirmEntered.resolve(undefined);
      return confirmation.promise;
    },
    beforeClose: () => {
      saves++;
    },
  });
  try {
    const window = await host.mount();
    markDocumentEdited(window);
    const closing = host.system.close(window);
    await confirmEntered.promise;
    expect(host.events).toEqual(["confirm:confirmed"]);
    window.dispose();
    confirmation.resolve("confirmed");
    expect(await closing).toBe(false);
    expect(saves).toBe(0);
    expect(host.counts()).toEqual({ removed: 0, trashed: 0 });
  } finally {
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});

test("the notice of a failed save goes with a save, and with the window", async () => {
  const host = fixture({ confirmation: "confirmed" });
  const unbind = bindDesktopWindowSystem(host.system);
  const log: string[] = [];
  const restore = setNotifyWorkerTransport({
    show() {
      log.push("shown");
      return { dismiss: () => log.push("gone") };
    },
    progress: () => ({ update() {}, done() {}, dismiss() {} }),
  });
  const failure = Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  try {
    const window = await host.mount();
    documentSaveFailed(window, failure);
    documentSaveFailed(window, failure);
    expect(log).toEqual(["shown"]);
    documentSaved(window);
    expect(log).toEqual(["shown", "gone"]);
    log.length = 0;
    documentSaveFailed(window, failure);
    expect(log).toEqual(["shown"]);
    expect(await host.system.close(window)).toBe(true);
    expect(log).toContain("gone");
  } finally {
    restore();
    unbind();
    host.mounts.dispose();
    host.system.dispose();
    host.environment.dispose();
  }
});
