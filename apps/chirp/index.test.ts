import { expect, spyOn, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import * as tray from "../../sdk/system/tray.ts";
import * as nostr from "../../sdk/system/nostr.ts";
import { emit } from "../../sdk/system/bus.ts";
import * as stores from "./store.ts";
import * as views from "./view.ts";
import * as net from "./service/net.ts";
import { TOPIC_FOLLOWS_CHANGED } from "./service/lists.ts";
import { create } from "./index.ts";
import { required } from "../../sdk/std/testing/required.ts";
import * as toolkitWindows from "../../sdk/system/windows/toolkit-app.ts";
import * as windows from "../../sdk/system/windows.ts";
import * as composeViews from "./compose-view.ts";

const originalWatchDms = nostr.watchDms;
async function fixture(
  options: {
    hydrate?: Promise<void>;
    refresh?: Promise<void>;
    dms?: Promise<nostr.NostrSubscription>;
  } = {},
) {
  const host = recordingEnvironment();
  const window = new Window({ frame: { name: "chirp-index-lifecycle" } });
  host.environment.mount(window);
  const store = stores.createChirpStore();
  const subscription = await originalWatchDms(() => {});
  const calls: unknown[][] = [];
  const view: views.ChirpViewHandle = {
    root: window,
    dispose() {
      calls.push(["dispose"]);
    },
    openNotifications() {
      calls.push(["notifications"]);
    },
    openProfileByPk(pk) {
      calls.push(["profile", pk]);
    },
    openMessages(pk) {
      calls.push(["messages", pk]);
    },
    openThread(id) {
      calls.push(["thread", id]);
    },
    bumpStatus() {
      calls.push(["status"]);
    },
    refreshLists() {
      calls.push(["lists"]);
    },
  };
  const context: AppFactoryContext = {
    appId: "chirp",
    windows: {
      async mount(manifest) {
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
        value.setVisibility(false);
        return Promise.resolve(true);
      },
      onBeforeClose: () => () => {},
    },
    get vfs(): never {
      throw new Error("Chirp index fixture does not use a filesystem context");
    },
    catalog: { list: () => [] },
    content: { readText: () => Promise.reject(new Error("No fixture content")) },
    urls: {
      openHttp: () =>
        Promise.resolve({ disposition: "unavailable", reason: "web-content-unavailable" }),
    },
    lifecycle: { onSuspend: () => () => {} },
  };
  let compose: views.ChirpViewOpts["compose"] | undefined;
  const start = spyOn(net, "start").mockResolvedValue(undefined);
  const stop = spyOn(net, "stop").mockImplementation(() => {
    calls.push(["stop"]);
  });
  const refresh = spyOn(store, "refreshFollows").mockImplementation(
    () => options.refresh ?? Promise.resolve(),
  );
  const mocks = [
    start,
    stop,
    refresh,
    spyOn(stores, "createChirpStore").mockReturnValue(store),
    spyOn(store, "hydrate").mockImplementation(() => options.hydrate ?? Promise.resolve()),
    spyOn(views, "buildChirpView").mockImplementation((_window, options) => {
      compose = (request) => options.compose(request);
      return view;
    }),
    spyOn(nostr, "watchDms").mockImplementation(() => options.dms ?? Promise.resolve(subscription)),
    spyOn(tray, "has").mockReturnValue(false),
    spyOn(tray, "add").mockImplementation(() => {}),
    spyOn(tray, "onClick").mockImplementation(() => {}),
    spyOn(tray, "update").mockImplementation(() => {}),
    spyOn(tray, "remove").mockImplementation(() => {
      calls.push(["tray-remove"]);
    }),
  ];
  const app = create(context);
  return {
    host,
    window,
    store,
    subscription,
    app,
    calls,
    start,
    stop,
    refresh,
    compose(request: composeViews.ComposeRequest) {
      return required(compose, "Chirp compose callback")(request);
    },
    dispose() {
      subscription.cancel();
      for (const mock of mocks) mock.mockRestore();
      window.dispose();
      host.environment.dispose();
    },
  };
}
async function drain() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

test("Chirp quit joins pending hydration and prevents its late network start", async () => {
  const pending = Promise.withResolvers<undefined>();
  const f = await fixture({ hydrate: pending.promise });
  try {
    const shown = f.app.show();
    await drain();
    let settled = false;
    const quit = Promise.resolve(f.app.onQuit()).then(() => {
      settled = true;
    });
    expect(f.calls).toEqual([["dispose"], ["tray-remove"], ["stop"]]);
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve(undefined);
    await quit;
    await shown;
    expect(f.start).not.toHaveBeenCalled();
    expect(f.calls.some(([kind]) => kind === "status")).toBe(false);
  } finally {
    pending.resolve(undefined);
    f.dispose();
  }
});

test("Chirp bus refresh completion stays owned until quit and retains its original rejection", async () => {
  const pending = Promise.withResolvers<undefined>();
  const failure = { refresh: "failure" };
  const f = await fixture({ refresh: pending.promise });
  try {
    await f.app.show();
    emit(TOPIC_FOLLOWS_CHANGED);
    expect(f.refresh).toHaveBeenCalledTimes(1);
    let settled = false;
    const quit = Promise.resolve(f.app.onQuit()).then(
      () => {
        settled = true;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.reject(failure);
    expect(await quit).toBe(failure);
  } finally {
    pending.resolve(undefined);
    f.dispose();
  }
});

test("Chirp records a DM acquisition failure once even when cleanup attaches later", async () => {
  const pending = Promise.withResolvers<nostr.NostrSubscription>();
  const failure = { dms: "acquisition failed" };
  const f = await fixture({ dms: pending.promise });
  try {
    await f.app.show();
    pending.reject(failure);
    await drain();
    expect(await Promise.resolve(f.app.onQuit()).catch((error: unknown) => error)).toBe(failure);
  } finally {
    pending.resolve(f.subscription);
    f.dispose();
  }
});

test("Chirp quit waits for late DM acquisition and cancels the actual subscription once", async () => {
  const pending = Promise.withResolvers<nostr.NostrSubscription>();
  const f = await fixture({ dms: pending.promise });
  const cancel = spyOn(f.subscription, "cancel");
  try {
    await f.app.show();
    let settled = false;
    const quit = Promise.resolve(f.app.onQuit()).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve(f.subscription);
    await quit;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(f.subscription.active).toBe(false);
  } finally {
    pending.resolve(f.subscription);
    cancel.mockRestore();
    f.dispose();
  }
});

test("Chirp foreign deep links preserve native coercion receiver, defaulting, and thrown identity", async () => {
  const f = await fixture();
  const pubkey = "a".repeat(64);
  const source = {
    toString() {
      expect(this).toBe(source);
      return `chirp:dm?pk=${pubkey}`;
    },
  };
  const failure = { url: "coercion failed" };
  try {
    await f.app.openUrl(source);
    await f.app.openUrl(0);
    const broken = {
      toString(): string {
        // Deliberate foreign coercion oracle: preserve the exact thrown identity.
        // oxlint-disable-next-line typescript/only-throw-error
        throw failure;
      },
    };
    expect(await f.app.openUrl(broken).catch((error: unknown) => error)).toBe(failure);
    expect(f.calls.filter(([kind]) => kind === "messages")).toEqual([["messages", pubkey]]);
    await f.app.onQuit();
    const before = f.calls.length;
    await f.app.openUrl(source);
    await f.app.openDm(pubkey);
    expect(f.calls).toHaveLength(before);
  } finally {
    f.dispose();
  }
});

test("Chirp quit joins an admitted compose mount and retires its late window without focusing it", async () => {
  const gate = Promise.withResolvers<undefined>();
  const f = await fixture();
  const window = new Window({ frame: { name: "late-chirp-compose" } });
  f.host.environment.mount(window);
  let disposed = 0;
  let focused = 0;
  const mount: typeof toolkitWindows.mountToolkitWindow = async (_manifest, build) => {
    const value = build(window);
    await gate.promise;
    return { win: window, value };
  };
  const mocks = [
    spyOn(toolkitWindows, "mountToolkitWindow").mockImplementation(mount),
    spyOn(composeViews, "buildComposeView").mockReturnValue({
      dispose() {
        disposed++;
      },
      focus() {
        focused++;
      },
    }),
    spyOn(windows, "closeWindow").mockImplementation((target) => {
      expect(target).toBe(window);
      return Promise.resolve(true);
    }),
  ];
  const show = spyOn(windows, "showWindowGroup").mockImplementation(() => {});
  try {
    await f.app.show();
    const launch = f.compose({ kind: "new" });
    if (!(launch instanceof Promise))
      throw new Error("Compose did not return its native completion");
    let settled = false;
    const quit = Promise.resolve(f.app.onQuit()).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    gate.resolve(undefined);
    await launch;
    await quit;
    expect(disposed).toBe(1);
    expect(focused).toBe(0);
    expect(show).not.toHaveBeenCalled();
  } finally {
    gate.resolve(undefined);
    show.mockRestore();
    for (const mock of mocks) mock.mockRestore();
    window.dispose();
    f.dispose();
  }
});
