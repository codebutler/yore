import { expect, spyOn, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window, Text, Input } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import * as tray from "../../sdk/system/tray.ts";
import { required } from "../../sdk/std/testing/required.ts";
import * as net from "./service/net.ts";
import * as store from "./service/store.ts";
import * as subscriptions from "./service/subs.ts";
import * as rss from "./service/rss.ts";
import { buildBeaconView } from "./view.ts";

function nodes(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
function fixture(
  options: {
    requestShow?: () => unknown;
    reads?: Promise<Set<string>>;
    stop?: Promise<void>;
    subscriptions?: subscriptions.Subscription[];
    feed?: Promise<rss.RssFeed>;
    events?: store.BeaconEvent[];
    markRead?: Promise<void>;
  } = {},
) {
  const host = recordingEnvironment();
  const window = new Window({ frame: { name: "beacon-view-lifecycle" } });
  host.environment.mount(window);
  let trayClick: Parameters<typeof tray.onClick>[1] | undefined;
  const start = spyOn(net, "start").mockResolvedValue(undefined);
  const stop = spyOn(net, "stop").mockImplementation(() => options.stop ?? Promise.resolve());
  const feed = spyOn(rss, "fetchRssFeed").mockImplementation(
    () => options.feed ?? Promise.resolve({ title: "Feed", items: [] }),
  );
  const persist = spyOn(store, "putManySeen").mockResolvedValue(undefined);
  const markRead = spyOn(store, "markRead").mockImplementation(
    () => options.markRead ?? Promise.resolve(),
  );
  const mocks = [
    start,
    stop,
    feed,
    persist,
    markRead,
    spyOn(store, "getReadIds").mockImplementation(
      () => options.reads ?? Promise.resolve(new Set<string>()),
    ),
    spyOn(store, "getSeen").mockResolvedValue(options.events ?? []),
    spyOn(store, "getMeta").mockResolvedValue(1),
    spyOn(subscriptions, "getSubs").mockResolvedValue(options.subscriptions ?? []),
    spyOn(tray, "has").mockReturnValue(false),
    spyOn(tray, "add").mockImplementation(() => {}),
    spyOn(tray, "update").mockImplementation(() => {}),
    spyOn(tray, "remove").mockImplementation(() => {}),
    spyOn(tray, "onClick").mockImplementation((_id, callback) => {
      trayClick = callback;
    }),
  ];
  const hooks = { requestShow: options.requestShow ?? (() => {}) };
  const view = buildBeaconView(window, hooks);
  function clickTray() {
    const bounds = { x: 0, y: 0, left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 };
    required(
      trayClick,
      "Beacon tray callback",
    )({
      ...bounds,
      source: window.id,
      button: 0,
      clickCount: 1,
      bounds,
      shift: false,
      ctrl: false,
      alt: false,
      meta: false,
    });
  }
  function dispose() {
    view.dispose();
    window.dispose();
    host.environment.dispose();
    for (const mock of mocks) mock.mockRestore();
  }
  return { host, window, view, hooks, start, stop, feed, persist, clickTray, dispose };
}

async function drain() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

test("Beacon tray eagerly preserves hook receiver and exact completion across window disposal", async () => {
  const pending = Promise.withResolvers<number>();
  const f = fixture();
  const own = spyOn(f.host.environment.retirement, "own");
  const failure = { tray: "failed after disposal" };
  f.hooks.requestShow = function () {
    expect(this).toBe(f.hooks);
    f.window.dispose();
    return pending.promise;
  };
  try {
    f.clickTray();
    expect(f.window.lifecycle).toBe("disposed");
    expect(own.mock.calls.some(([completion]) => completion === pending.promise)).toBe(true);
    const retired = f.host.environment.retirement.settled().catch((error: unknown) => error);
    pending.reject(failure);
    expect(await retired).toBe(failure);
  } finally {
    own.mockRestore();
    f.dispose();
  }
});

test("Beacon cleanup owns the original delayed network stop once after its window is disposed", async () => {
  const pending = Promise.withResolvers<undefined>();
  const f = fixture({ stop: pending.promise });
  const own = spyOn(f.host.environment.retirement, "own");
  const failure = { stop: "retirement failure" };
  try {
    f.window.dispose();
    f.view.dispose();
    f.view.dispose();
    expect(f.stop).toHaveBeenCalledTimes(1);
    expect(own.mock.calls.some(([completion]) => completion === pending.promise)).toBe(true);
    const retired = f.host.environment.retirement.settled().catch((error: unknown) => error);
    pending.reject(failure);
    expect(await retired).toBe(failure);
  } finally {
    own.mockRestore();
    f.dispose();
  }
});

test("Beacon disposal during cache hydration prevents a late network or RSS start", async () => {
  const pending = Promise.withResolvers<Set<string>>();
  const f = fixture({ reads: pending.promise });
  try {
    f.view.dispose();
    pending.resolve(new Set());
    await f.host.environment.retirement.settled();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.feed).not.toHaveBeenCalled();
  } finally {
    f.dispose();
  }
});

test("Beacon disposal during RSS fetch prevents late article persistence and publication", async () => {
  const pending = Promise.withResolvers<rss.RssFeed>();
  const f = fixture({
    feed: pending.promise,
    subscriptions: [{ id: "https://feed.test/news.xml", kind: "rss", title: "Feed", addedAt: 0 }],
  });
  try {
    await drain();
    expect(f.feed).toHaveBeenCalledTimes(1);
    f.view.dispose();
    pending.resolve({
      title: "Feed",
      items: [
        {
          id: "late",
          author: "https://feed.test/news.xml",
          ts: 1,
          title: "Late article",
          body: "Late body",
          format: "html",
        },
      ],
    });
    await f.host.environment.retirement.settled();
    expect(f.persist).not.toHaveBeenCalled();
    expect(
      nodes(f.window).some((node) => node instanceof Text && node.getText() === "Late article"),
    ).toBe(false);
  } finally {
    f.dispose();
  }
});

test("a delayed read watermark cannot replace a newer composer selection", async () => {
  const pending = Promise.withResolvers<undefined>();
  const id = "b".repeat(64);
  const author = "a".repeat(64);
  const f = fixture({
    markRead: pending.promise,
    events: [{ id, author, ts: 1, title: "Earlier article", body: "Earlier body" }],
  });
  try {
    await drain();
    const opened = f.view.openUrl(`beacon:post?k=${author}&id=${id}`);
    required(f.window.command("beacon.compose"), "Beacon compose command").run();
    pending.resolve(undefined);
    await opened;
    expect(
      nodes(f.window).some(
        (node) => node instanceof Input && node.getPlaceholder() === "Post title",
      ),
    ).toBe(true);
    expect(
      nodes(f.window).some((node) => node instanceof Text && node.getText() === "Earlier article"),
    ).toBe(false);
  } finally {
    pending.resolve(undefined);
    f.dispose();
  }
});
