import { bindClipboardHost } from "../../sdk/platform/clipboard.ts";
import { browserClipboard } from "../../sdk/platform/browser-clipboard.ts";
import { expect, spyOn, test } from "bun:test";
import * as files from "../../sdk/system/files.ts";
import type { FileEntry } from "../../sdk/system/files.ts";
import { createWireStore } from "./store.ts";
import * as net from "./net.ts";
import * as library from "./library.ts";

async function drain() {
  for (let n = 0; n < 10; n++) await Promise.resolve(undefined);
}

test("Wire store retires the actual clipboard completion and keeps its original rejection", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const pending = Promise.withResolvers<undefined>();
  const calls: string[] = [];
  const clipboard = {
    writeText(text: string) {
      expect(this).toBe(clipboard);
      calls.push(text);
      return pending.promise;
    },
  };
  Object.defineProperty(globalThis, "navigator", { value: { clipboard }, configurable: true });
  const unbindClipboard = bindClipboardHost(browserClipboard);
  const store = createWireStore();
  try {
    store.copyWireLink("peer", "/Shared/file");
    expect(calls).toHaveLength(1);
    const disposed = store.dispose();
    expect(store.dispose()).toBe(disposed);
    let settled = false;
    const receipt = Promise.resolve(disposed).then(
      () => {
        settled = true;
        return undefined;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    await drain();
    expect(settled).toBe(false);
    const failure = new Error("clipboard refused");
    pending.reject(failure);
    expect(await receipt).toBe(failure);
    store.copyWireLink("peer", "/Shared/late");
    expect(calls).toHaveLength(1);
  } finally {
    pending.resolve(undefined);
    unbindClipboard();
    if (descriptor) Object.defineProperty(globalThis, "navigator", descriptor);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});

test("Wire store skips a search admitted before quit when network readiness arrives late", async () => {
  const pending = Promise.withResolvers<undefined>();
  const store = createWireStore({ ensureNet: () => pending.promise });
  const search = spyOn(net, "search").mockReturnValue("unexpected");
  try {
    const request = store.runSearch("old search");
    await store.dispose();
    store.netReady.set(true);
    pending.resolve(undefined);
    await request;
    expect(search).not.toHaveBeenCalled();
  } finally {
    pending.resolve(undefined);
    search.mockRestore();
  }
});

test("Wire store joins an admitted saved-file lookup without opening its late entry", async () => {
  const pending = Promise.withResolvers<FileEntry | null>();
  const started = Promise.withResolvers<undefined>();
  let typeReads = 0;
  const lateEntry: FileEntry = {
    get type(): string {
      typeReads++;
      throw new Error("late opener must not inspect this entry");
    },
  };
  const stat = spyOn(files, "stat").mockImplementation(() => {
    started.resolve(undefined);
    return pending.promise;
  });
  const store = createWireStore();
  try {
    store.openSavedFile("/Shared/file");
    await started.promise;
    let settled = false;
    const receipt = Promise.resolve(store.dispose()).then(() => {
      settled = true;
    });
    await drain();
    expect(settled).toBe(false);
    pending.resolve(lateEntry);
    await receipt;
    expect(typeReads).toBe(0);
  } finally {
    pending.resolve(null);
    stat.mockRestore();
  }
});

test("Wire disposed store cannot reinstall library watchers or request another scan", async () => {
  const store = createWireStore();
  const watchers = spyOn(library, "installWatchers").mockImplementation(() => {});
  const scan = spyOn(library, "requestScan").mockImplementation(() => {});
  try {
    await store.dispose();
    store.addShareRoot("/Shared/new");
    store.removeShareRoot("/Shared/old");
    store.rescan();
    expect(watchers).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
  } finally {
    watchers.mockRestore();
    scan.mockRestore();
  }
});
