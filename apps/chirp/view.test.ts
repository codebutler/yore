import { expect, spyOn, test } from "bun:test";
import { required } from "../../sdk/std/testing/required.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Button, Image, Input, Text, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import {
  bindServiceStorageHost,
  type ServiceStorageHost,
} from "../../sdk/platform/service-storage-host.ts";
import { createTestServiceStorage } from "../../sdk/platform/service-storage-test-fixture.ts";
import { bindPortableLinkBase } from "../../sdk/platform/portable-link-base.ts";
import { bindAppRuntime } from "../../sdk/system/apps.ts";
import type { AppRuntime } from "../../sdk/system/apps/internal/app-runtime.ts";
import { createChirpStore, type ChirpEvent } from "./store.ts";
import { buildChirpView, type ChirpViewOpts } from "./view.ts";
import type { ComposeRequest } from "./compose-view.ts";
import * as net from "./service/net.ts";
import { putMedia } from "./service/store.ts";

const modifiers = { shift: false, ctrl: false, alt: false, meta: false };
const bounds = { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 };
function nodes(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
function fixture(event?: ChirpEvent) {
  const host = recordingEnvironment();
  const root = new Window({ frame: { name: "chirp-view" } });
  host.environment.mount(root);
  const store = createChirpStore();
  if (event) store.ingestEvent(event);
  const requests: ComposeRequest[] = [];
  const pending = Promise.withResolvers<number>();
  const options: ChirpViewOpts = {
    store,
    compose(request) {
      expect(this).toBe(options);
      requests.push(request);
      return pending.promise;
    },
  };
  const view = buildChirpView(root, options);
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
  const compose = () =>
    required(
      nodes(root).find(
        (node): node is Button => node instanceof Button && node.getAriaLabel() === "New Chirp",
      ),
      "New Chirp button",
    );
  const texts = () =>
    nodes(root)
      .filter((node): node is Text => node instanceof Text)
      .map((node) => node.getText());
  const dispose = () => {
    pending.resolve(42);
    view.dispose();
    root.dispose();
    store.revokeAvatarUrls();
    host.environment.dispose();
  };
  return { host, root, store, options, view, requests, pending, press, compose, texts, dispose };
}

test("New Chirp button and command preserve the compose receiver, request, and original Promise", async () => {
  const f = fixture();
  const own = spyOn(f.host.environment.retirement, "own");
  const failure = { compose: "unavailable" };
  try {
    f.press(f.compose());
    required(f.root.command("new-chirp"), "New Chirp command").run();
    expect(f.requests).toEqual([{ kind: "new" }, { kind: "new" }]);
    const admitted: Promise<unknown>[] = own.mock.calls.map(([completion]) => completion);
    expect(admitted.filter((completion) => completion === f.pending.promise)).toHaveLength(2);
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

test("a compose handler can dispose its window while its original completion stays owned", async () => {
  const f = fixture();
  const failure = { compose: "disposed during launch" };
  f.options.compose = () => {
    f.root.dispose();
    return f.pending.promise;
  };
  try {
    f.press(f.compose());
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

test("Enter searches keep their eager text and reject stale results and completion status", async () => {
  const searches: Array<{
    query: string;
    options: Parameters<typeof net.search>[1];
    pending: ReturnType<typeof Promise.withResolvers<ChirpEvent[]>>;
  }> = [];
  const search = spyOn(net, "search").mockImplementation((query, options) => {
    const pending = Promise.withResolvers<ChirpEvent[]>();
    searches.push({ query, options, pending });
    return pending.promise;
  });
  const f = fixture();
  try {
    required(f.root.command("find"), "Find command").run();
    const input = required(
      nodes(f.root).find(
        (node): node is Input =>
          node instanceof Input && node.getPlaceholder() === "Find posts or #tags",
      ),
      "Find input",
    );
    const enter = (value: string) => {
      f.host.renderer.emit({ type: "input", id: input.id, value });
      const response = f.host.renderer.emit({
        type: "key",
        id: input.id,
        kind: "down",
        key: "Enter",
        code: "Enter",
        repeat: false,
        composing: false,
        modifiers,
      });
      f.host.renderer.emit({
        type: "key",
        id: input.id,
        kind: "up",
        key: "Enter",
        code: "Enter",
        repeat: false,
        composing: false,
        modifiers,
      });
      return response;
    };
    expect(enter(" first ")).toEqual({ type: "consume" });
    expect(enter("second")).toEqual({ type: "consume" });
    expect(searches.map((request) => request.query)).toEqual(["first", "second"]);
    const first = required(searches.at(0), "first search"),
      second = required(searches.at(1), "second search");
    first.options?.onResult?.({
      id: "old",
      author: "a".repeat(64),
      kind: "post",
      ts: 1,
      text: "Old result",
    });
    second.options?.onResult?.({
      id: "new",
      author: "b".repeat(64),
      kind: "post",
      ts: 2,
      text: "New result",
    });
    expect(f.texts()).not.toContain("Old result");
    expect(f.texts()).toContain("New result");
    first.pending.resolve([]);
    await Promise.resolve();
    expect(f.texts()).toContain("0 here · asking relays…");
    second.pending.resolve([]);
    await f.host.environment.retirement.settled();
    expect(f.texts()).toContain("1 found · 0 here, 1 from relays");
  } finally {
    for (const request of searches) request.pending.resolve([]);
    f.dispose();
    search.mockRestore();
  }
});

test("media arriving after view disposal never allocates an object URL", async () => {
  const base = createTestServiceStorage();
  const gate = Promise.withResolvers<undefined>();
  let holdMedia = false,
    reads = 0;
  const storage: ServiceStorageHost = {
    transaction(database, stores, mode, operation) {
      if (holdMedia && database === "chirp" && stores.includes("media")) {
        reads++;
        return gate.promise.then(() => base.transaction(database, stores, mode, operation));
      }
      return base.transaction(database, stores, mode, operation);
    },
  };
  const release = bindServiceStorageHost(storage);
  try {
    await putMedia("held", { blob: new Blob([new Uint8Array([1, 2])]), mime: "image/png" });
    holdMedia = true;
    const create = spyOn(URL, "createObjectURL");
    const f = fixture({
      id: "held-post",
      author: "a".repeat(64),
      kind: "post",
      ts: 1,
      media: { hash: "held", mime: "image/png" },
    });
    try {
      expect(reads).toBeGreaterThan(0);
      f.view.dispose();
      gate.resolve(undefined);
      await f.host.environment.retirement.settled();
      expect(create).not.toHaveBeenCalled();
    } finally {
      gate.resolve(undefined);
      create.mockRestore();
      f.dispose();
    }
  } finally {
    release();
  }
});

test("a picture that could run scripts is shown at no address of the desktop's", async () => {
  const release = bindServiceStorageHost(createTestServiceStorage());
  const create = spyOn(URL, "createObjectURL");
  try {
    const mime = "image/svg+xml";
    await putMedia("drawing", { blob: new Blob(["<svg/>"], { type: mime }), mime });
    const f = fixture({
      id: "drawing-post",
      author: "a".repeat(64),
      kind: "post",
      ts: 1,
      media: { hash: "drawing", mime },
    });
    try {
      await f.host.environment.retirement.settled();
      const sources = nodes(f.root).flatMap((node) =>
        node instanceof Image ? [node.getSource() ?? ""] : [],
      );
      expect(sources.some((source) => source.startsWith(`data:${mime}`))).toBe(true);
      expect(create).not.toHaveBeenCalled();
    } finally {
      f.dispose();
    }
  } finally {
    create.mockRestore();
    release();
  }
});

test("an admitted image URL is reclaimed once across load, error, and view disposal", async () => {
  const release = bindServiceStorageHost(createTestServiceStorage());
  try {
    await putMedia("image", { blob: new Blob([new Uint8Array([1, 2])]), mime: "image/png" });
    const create = spyOn(URL, "createObjectURL"),
      revoke = spyOn(URL, "revokeObjectURL");
    const f = fixture({
      id: "image-post",
      author: "a".repeat(64),
      kind: "post",
      ts: 1,
      media: { hash: "image", mime: "image/png" },
    });
    try {
      await f.host.environment.retirement.settled();
      expect(create).toHaveBeenCalledTimes(1);
      const image = required(
        nodes(f.root).find(
          (node): node is Image => node instanceof Image && !!node.getSource()?.startsWith("blob:"),
        ),
        "decoded image widget",
      );
      const url = image.getSource();
      f.host.renderer.emit({ type: "image-load", id: image.id });
      f.host.renderer.emit({ type: "image-error", id: image.id });
      f.view.dispose();
      expect(revoke).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith(url);
    } finally {
      create.mockRestore();
      revoke.mockRestore();
      f.dispose();
    }
  } finally {
    release();
  }
});

for (const mime of ["audio/mpeg", "video/mp4"]) {
  test(`${mime} retains its URL while active and reclaims it once on disposal`, async () => {
    const release = bindServiceStorageHost(createTestServiceStorage());
    try {
      await putMedia("playable", { blob: new Blob([new Uint8Array([1, 2])]), mime });
      const create = spyOn(URL, "createObjectURL"),
        revoke = spyOn(URL, "revokeObjectURL");
      const f = fixture({
        id: "playable-post",
        author: "a".repeat(64),
        kind: "post",
        ts: 1,
        media: { hash: "playable", mime },
      });
      try {
        await f.host.environment.retirement.settled();
        expect(create).toHaveBeenCalledTimes(1);
        expect(revoke).not.toHaveBeenCalled();
        f.view.dispose();
        f.view.dispose();
        expect(revoke).toHaveBeenCalledTimes(1);
      } finally {
        create.mockRestore();
        revoke.mockRestore();
        f.dispose();
      }
    } finally {
      release();
    }
  });
}

test("a stranger's web link opens as the page it is, never the internal URL it wraps", async () => {
  const opened: string[] = [];
  const app = (scheme: string) => ({ label: scheme, kind: "app", icon: "px-app", scheme });
  const releases = [
    bindPortableLinkBase("https://desktop.test/"),
    bindAppRuntime({
      APPS: { browser: app("https"), folders: app("sync") },
      loadAppModule: (id: string) =>
        Promise.resolve({ openUrl: (url: URL) => void opened.push(`${id} ${url.href}`) }),
    } as unknown as AppRuntime),
  ];
  const link = "https://evil.test/#link=sync%3Ajoin%3Fs%3D1";
  const pk = "ab".repeat(32);
  const f = fixture();
  f.store.ingestProfile({ author: pk, ts: 1, links: [link] });
  try {
    f.root.visible(true);
    f.view.openProfileByPk(pk);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const row = nodes(f.root).find((node) =>
      node.childNodes.some(
        (child) => child instanceof Text && child.getText().includes("evil.test"),
      ),
    );
    f.press(required(row, "the profile's link"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(opened).toEqual([`browser ${link}`]);
  } finally {
    f.dispose();
    for (const release of releases) release();
  }
});
