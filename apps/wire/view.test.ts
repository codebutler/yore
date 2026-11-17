import { expect, spyOn, test } from "bun:test";
import { signal } from "../../sdk/std/signal.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Button, Input, Select, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { buildWireView } from "./view.ts";
import type { TransferRow, WireStore } from "./store.ts";

function nodes(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const bounds = { left: 0, top: 0, width: 80, height: 24, right: 80, bottom: 24 };

function fixture(downloads: TransferRow[] = []) {
  const host = recordingEnvironment();
  const root = new Window({ frame: { name: "wire-view" } });
  host.environment.mount(root);
  const pending = Promise.withResolvers<undefined>();
  const queries: Array<{ query: string; kind: string }> = [];
  const opened: string[] = [];
  const store: WireStore = {
    activeTab: signal(downloads.length ? "transfer" : "search"),
    searchKind: signal(""),
    netReady: signal(true),
    selected: signal(new Set<string>()),
    searchRows: () => [],
    resultCount: () => 0,
    hasSelection: () => false,
    isSelected: () => false,
    contacts: () => [],
    lobbyMembers: () => [],
    lobbyLines: () => [],
    wishRows: () => [],
    transfers: () => ({ downloads, uploads: [] }),
    libraryStats: () => ({
      count: 0,
      bytes: 0,
      tagged: 0,
      taggedTotal: 0,
      kinds: "",
      lastScan: 0,
      scanning: false,
    }),
    shareRoots: () => [],
    runSearch(query) {
      expect(this).toBe(store);
      queries.push({ query, kind: store.searchKind.get() });
      return pending.promise;
    },
    searchActive: () => true,
    cancelSearch() {},
    toggleSelect() {},
    downloadSelected: () => false,
    addToHotList() {},
    removeFromHotList() {},
    addWishlist() {},
    removeWishlist() {},
    clearWishHits() {},
    sendChat() {},
    addShareRoot() {},
    removeShareRoot() {},
    rootCount: () => 0,
    rescan() {},
    clearCompleted() {},
    resumeDownload() {},
    cancelDownload() {},
    cancelUpload() {},
    downloadFrom: () => false,
    copyWireLink() {},
    handleWireUrl: () => false,
    openSavedFile(path) {
      opened.push(path);
    },
    bindSubscriptions() {},
    dispose() {},
  };
  const view = buildWireView(root, { store });
  const searchInput = required(
    nodes(root).find((node): node is Input => node instanceof Input),
    "Wire search input",
  );
  const button = (label: string) =>
    required(
      nodes(root).find(
        (node): node is Button => node instanceof Button && node.getText() === label,
      ),
      `Wire ${label} button`,
    );
  const press = (node: WidgetNode) =>
    host.renderer.emit({
      type: "press",
      id: node.id,
      button: 0,
      clientX: 4,
      clientY: 4,
      clickCount: 1,
      bounds,
      modifiers,
    });
  const input = (value: string) => host.renderer.emit({ type: "input", id: searchInput.id, value });
  const dispose = () => {
    pending.resolve(undefined);
    view.dispose();
    root.dispose();
    host.environment.dispose();
  };
  return {
    host,
    root,
    store,
    view,
    pending,
    queries,
    opened,
    button,
    press,
    input,
    searchInput,
    dispose,
  };
}

test("Input Enter and Search button own the original pending search and keep eager parameters", async () => {
  const f = fixture();
  const own = spyOn(f.host.environment.retirement, "own");
  const failure = { search: "network unavailable" };
  try {
    f.input("first query");
    expect(
      f.host.renderer.emit({
        type: "key",
        id: f.searchInput.id,
        kind: "down",
        key: "Enter",
        code: "Enter",
        repeat: false,
        composing: false,
        keyCode: 0,
        modifiers,
      }),
    ).toEqual({
      type: "consume",
    });
    f.input("second query");
    f.press(f.button("Search"));
    expect(f.queries).toEqual([
      { query: "first query", kind: "" },
      { query: "second query", kind: "" },
    ]);
    expect(own.mock.calls.at(0)?.[0]).toBe(f.pending.promise);
    expect(own.mock.calls.at(1)?.[0]).toBe(f.pending.promise);
    const retirement = f.host.environment.retirement.settled().then(
      () => ({ kind: "resolved" as const }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    f.pending.reject(failure);
    expect(await retirement).toEqual({ kind: "rejected", error: failure });
  } finally {
    own.mockRestore();
    f.dispose();
  }
});

test("Select changes search kind before eagerly dispatching the owned current query", async () => {
  const f = fixture();
  try {
    f.input("selected query");
    const select = required(
      nodes(f.root).find((node): node is Select => node instanceof Select),
      "Wire kind Select",
    );
    f.host.renderer.emit({ type: "change", id: select.id, value: "audio", checked: null });
    expect(f.store.searchKind.get()).toBe("audio");
    expect(f.queries).toEqual([{ query: "selected query", kind: "audio" }]);
    let finished = false;
    const retirement = f.host.environment.retirement.settled().then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    f.pending.resolve(undefined);
    await retirement;
    expect(finished).toBe(true);
  } finally {
    f.dispose();
  }
});

test("a Search callback that disposes its window retains the original lifetime owner", async () => {
  const f = fixture();
  const failure = { search: "disposed while starting" };
  f.store.runSearch = () => {
    f.root.dispose();
    return f.pending.promise;
  };
  try {
    f.press(f.button("Search"));
    expect(f.root.lifecycle).toBe("disposed");
    const retirement = f.host.environment.retirement.settled().then(
      () => ({ kind: "resolved" as const }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    f.pending.reject(failure);
    expect(await retirement).toEqual({ kind: "rejected", error: failure });
  } finally {
    f.dispose();
  }
});

test("Open reads the current saved path at click time and skips a revoked path", () => {
  const row: TransferRow = {
    reqId: "complete",
    name: "result",
    peerScreenName: "peer",
    bytesTotal: 1,
    bytesSent: 1,
    status: "complete",
    savePath: "/Home/original",
    fraction: 1,
    speedBps: 0,
  };
  const f = fixture([row]);
  try {
    const open = f.button("Open");
    row.savePath = "/Home/current";
    f.press(open);
    expect(f.opened).toEqual(["/Home/current"]);
    row.savePath = null;
    f.press(open);
    expect(f.opened).toEqual(["/Home/current"]);
  } finally {
    f.dispose();
  }
});
