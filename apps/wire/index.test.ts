import { expect, spyOn, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import * as tray from "../../sdk/system/tray.ts";
import * as stores from "./store.ts";
import * as views from "./view.ts";
import * as library from "./library.ts";
import * as net from "./net.ts";
import * as wishlist from "./wishlist.ts";
import * as peers from "./peer-state.ts";
import * as transfer from "./transfer.ts";
import { create } from "./index.ts";

function fixture(
  options: {
    start?: Promise<void>;
    mount?: Promise<void>;
    restore?: Promise<void>;
    stop?: Promise<void>;
    libraryReset?: Promise<void>;
    transferCancellation?: Promise<void>;
  } = {},
) {
  const host = recordingEnvironment();
  const window = new Window({ frame: { name: "wire-index-lifecycle" } });
  host.environment.mount(window);
  const store = stores.createWireStore();
  const calls: string[] = [];
  const view: views.WireViewHandle = {
    root: window,
    dispose() {
      calls.push("view-dispose");
    },
  };
  const context: AppFactoryContext = {
    appId: "wire",
    windows: {
      async mount(manifest) {
        if (options.mount) await options.mount;
        const setup = manifest.setup?.(window);
        if (setup instanceof Promise) await setup;
        return window;
      },
      windows: () => [window],
      frontmost: () => window,
      show(value) {
        value.setVisibility(true);
      },
      hide(value) {
        value.setVisibility(false);
      },
      close(value) {
        calls.push("close");
        value.setVisibility(false);
        return Promise.resolve(true);
      },
      onBeforeClose: () => () => {},
    },
    get vfs(): never {
      throw new Error("Wire index fixture does not use context files");
    },
    catalog: { list: () => [] },
    content: { readText: () => Promise.reject(new Error("No fixture content")) },
    urls: {
      openHttp: () =>
        Promise.resolve({ disposition: "unavailable", reason: "web-content-unavailable" }),
    },
    lifecycle: { onSuspend: () => () => {} },
  };
  let restoreSignal: AbortSignal | undefined;
  const start = spyOn(net, "start").mockImplementation(() => {
    calls.push("start");
    return options.start ?? Promise.resolve(undefined);
  });
  const restore = spyOn(transfer, "restoreFromIdb").mockImplementation((signal) => {
    restoreSignal = signal;
    calls.push("restore");
    return options.restore ?? Promise.resolve(undefined);
  });
  const watch = spyOn(library, "installWatchers").mockImplementation(() => {
    calls.push("watch");
  });
  const mocks = [
    start,
    restore,
    watch,
    spyOn(stores, "createWireStore").mockReturnValue(store),
    spyOn(views, "buildWireView").mockReturnValue(view),
    spyOn(library, "requestScan").mockImplementation(() => {
      calls.push("scan");
    }),
    spyOn(library, "reset").mockImplementation(() => {
      calls.push("library-reset");
      return options.libraryReset ?? Promise.resolve(undefined);
    }),
    spyOn(net, "stop").mockImplementation(() => {
      calls.push("stop");
      return options.stop ?? Promise.resolve(undefined);
    }),
    spyOn(wishlist, "start").mockImplementation(() => {
      calls.push("wishlist-start");
    }),
    spyOn(wishlist, "stop").mockImplementation(() => {
      calls.push("wishlist-stop");
    }),
    spyOn(transfer, "cancelAll").mockImplementation(() => {
      calls.push("cancel");
      return options.transferCancellation ?? Promise.resolve();
    }),
    spyOn(peers, "subscribe").mockImplementation(() => () => true),
    spyOn(peers, "reset").mockImplementation(() => {
      calls.push("peers-reset");
    }),
    spyOn(tray, "has").mockReturnValue(false),
    spyOn(tray, "add").mockImplementation(() => {
      calls.push("tray-add");
    }),
    spyOn(tray, "onClick").mockImplementation(() => {}),
    spyOn(tray, "onContextMenu").mockImplementation(() => {}),
    spyOn(tray, "remove").mockImplementation(() => {
      calls.push("tray-remove");
    }),
  ];
  const app = create(context);
  return {
    app,
    calls,
    store,
    start,
    restore,
    watch,
    signal: () => restoreSignal,
    async dispose() {
      await store.dispose();
      for (const mock of mocks) mock.mockRestore();
      window.dispose();
      host.environment.dispose();
    },
  };
}
async function drain() {
  for (let n = 0; n < 12; n++) await Promise.resolve(undefined);
}

test("Wire quit immediately cancels services then joins pending startup without late readiness or wishlist", async () => {
  const pending = Promise.withResolvers<undefined>();
  const f = fixture({ start: pending.promise });
  try {
    await f.app.show();
    expect(f.calls.slice(0, 4)).toEqual(["tray-add", "watch", "scan", "start"]);
    let settled = false;
    const quit = f.app.onQuit();
    expect(f.app.onQuit()).toBe(quit);
    const observed = quit.then(() => {
      settled = true;
    });
    expect(f.calls.slice(4)).toEqual([
      "view-dispose",
      "tray-remove",
      "wishlist-stop",
      "cancel",
      "stop",
      "library-reset",
      "peers-reset",
    ]);
    await drain();
    expect(settled).toBe(false);
    pending.resolve(undefined);
    await observed;
    expect(f.store.netReady.get()).toBe(false);
    expect(f.calls).not.toContain("wishlist-start");
    expect(f.restore).not.toHaveBeenCalled();
    expect(await f.app.show()).toBeUndefined();
    expect(f.start).toHaveBeenCalledTimes(1);
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});

test("Wire quit aborts an admitted restore before cancellation and joins its completion", async () => {
  const pending = Promise.withResolvers<undefined>();
  const f = fixture({ restore: pending.promise });
  try {
    await f.app.show();
    await drain();
    expect(f.restore).toHaveBeenCalledTimes(1);
    expect(f.signal()?.aborted).toBe(false);
    let settled = false;
    const quit = f.app.onQuit().then(() => {
      settled = true;
    });
    expect(f.signal()?.aborted).toBe(true);
    await drain();
    expect(settled).toBe(false);
    pending.resolve(undefined);
    await quit;
    expect(f.store.netReady.get()).toBe(false);
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});

test("Wire quit joins library retirement and preserves its original sole rejection", async () => {
  const pending = Promise.withResolvers<undefined>();
  const f = fixture({ libraryReset: pending.promise });
  try {
    await f.app.show();
    await drain();
    let settled = false;
    const observed = f.app.onQuit().then(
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
    const failure = new Error("library retirement failed");
    pending.reject(failure);
    expect(await observed).toBe(failure);
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});

test("Wire quit before mounting prevents services and closes the late mounted view", async () => {
  const pending = Promise.withResolvers<undefined>();
  const f = fixture({ mount: pending.promise });
  try {
    const shown = f.app.show();
    const quit = f.app.onQuit();
    pending.resolve(undefined);
    await shown;
    await quit;
    expect(f.start).not.toHaveBeenCalled();
    expect(f.watch).not.toHaveBeenCalled();
    expect(f.calls).toContain("view-dispose");
    expect(f.calls).toContain("close");
    expect(f.calls).not.toContain("tray-add");
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});

test("Wire quit reentered from show preparation disposes its view once and prevents startup", async () => {
  const f = fixture();
  let quitting: Promise<void> | undefined;
  try {
    await f.app.show(() => {
      quitting = f.app.onQuit();
    });
    await quitting;
    expect(f.calls.filter((call) => call === "view-dispose")).toHaveLength(1);
    expect(f.calls).toContain("close");
    expect(f.start).not.toHaveBeenCalled();
  } finally {
    await f.dispose();
  }
});

test("Wire app quit joins the transfer drain and preserves its native sole failure", async () => {
  const pending = Promise.withResolvers<undefined>();
  const f = fixture({ transferCancellation: pending.promise });
  try {
    await f.app.show();
    await drain();
    let settled = false;
    const observed = f.app.onQuit().then(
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
    const failure = new Error("transfer cleanup failed");
    pending.reject(failure);
    expect(await observed).toBe(failure);
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});
