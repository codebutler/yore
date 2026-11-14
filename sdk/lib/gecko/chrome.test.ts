import { describe, expect, test } from "bun:test";
import {
  contextMenuItems,
  reverseContextMenuInfo,
  displayUrlFromEngine,
  engineToViewport,
  decodePopupProtocol,
  encodePopupProtocol,
  confirmExButtons,
  type GeckoChromeActions,
  type GeckoContextMenuInfo,
  type GeckoMenuItem,
  type GeckoPopup,
} from "./chrome.ts";

const KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const A = KEY.slice(0, 32);
const B = KEY.slice(32);
const ZONE = "yore.internal";

function labels(items: GeckoMenuItem[]): string[] {
  return items.map((i) => (i.separator ? "|" : `${i.disabled ? "!" : ""}${String(i.label)}`));
}

function icons(items: GeckoMenuItem[]): Array<string | undefined> {
  return items.filter((i) => !i.separator).map((i) => i.icon);
}

function stubActions(log: string[] = []): GeckoChromeActions {
  return {
    back: () => log.push("back"),
    forward: () => log.push("forward"),
    reload: () => log.push("reload"),
    selectAll: () => log.push("selectAll"),
    copyText: (t) => log.push(`copy:${t}`),
    cut: () => log.push("cut"),
    paste: () => log.push("paste"),
    navigate: (u) => log.push(`nav:${u}`),
    newWindow: (u) => log.push(`new:${u}`),
    saveUrl: (u) => log.push(`save:${u}`),
  };
}

function base(over: Partial<GeckoContextMenuInfo> = {}): GeckoContextMenuInfo {
  return {
    x: 10,
    y: 20,
    pageUrl: "file:///Home/page.html",
    canBack: true,
    canForward: false,
    flags: {},
    ...over,
  };
}

describe("contextMenuItems", () => {
  test("document: back/forward/reload + copy/select all + save page", () => {
    const items = contextMenuItems(base(), stubActions());
    expect(labels(items)).toEqual([
      "Back",
      "!Forward",
      "Reload",
      "|",
      "!Copy",
      "Select All",
      "|",
      "Save Page As…",
    ]);
    expect(icons(items)).toEqual([
      "px-arrow-left",
      "px-arrow-right",
      "px-reload",
      "px-copy",
      "px-section-copy",
      "px-save",
    ]);
  });

  test("disabled back when canBack is false", () => {
    const items = contextMenuItems(base({ canBack: false, canForward: true }), stubActions());
    expect(labels(items).slice(0, 3)).toEqual(["!Back", "Forward", "Reload"]);
  });

  test("link section uses display URLs and fires reversed actions", () => {
    const log: string[] = [];
    const items = contextMenuItems(
      base({
        flags: { link: true },
        linkUrl: "yore://alice/post",
      }),
      stubActions(log),
    );
    expect(labels(items)).toContain("Open Link");
    expect(labels(items)).toContain("Open Link in New Window");
    expect(labels(items)).toContain("Copy Link");
    const copy = items.find((i) => i.label === "Copy Link");
    copy?.action?.();
    const open = items.find((i) => i.label === "Open Link");
    open?.action?.();
    const nw = items.find((i) => i.label === "Open Link in New Window");
    nw?.action?.();
    expect(log).toEqual([
      "copy:yore://alice/post",
      "nav:yore://alice/post",
      "new:yore://alice/post",
    ]);
  });

  test("image+link includes both sections", () => {
    const items = contextMenuItems(
      base({
        flags: { link: true, image: true },
        linkUrl: "https://example.com/a",
        imageUrl: "https://example.com/a.png",
      }),
      stubActions(),
    );
    const l = labels(items);
    expect(l).toContain("Open Link");
    expect(l).toContain("Copy Link");
    expect(l).toContain("Open Image in New Window");
    expect(l).toContain("Copy Image URL");
    expect(l).toContain("Save Image As…");
  });

  test("selection enables Copy", () => {
    const log: string[] = [];
    const items = contextMenuItems(
      base({ flags: { selection: true }, selectionText: "hello" }),
      stubActions(log),
    );
    const copy = items.find((i) => i.label === "Copy");
    expect(copy?.disabled).toBeFalsy();
    copy?.action?.();
    expect(log).toEqual(["copy:hello"]);
  });

  test("editable: cut/copy/paste/select all, copy disabled without selection", () => {
    const log: string[] = [];
    const items = contextMenuItems(base({ flags: { editable: true } }), stubActions(log));
    expect(labels(items)).toEqual([
      "Back",
      "!Forward",
      "Reload",
      "|",
      "Cut",
      "!Copy",
      "Paste",
      "Select All",
      "|",
      "Save Page As…",
    ]);
    items.find((i) => i.label === "Cut")?.action?.();
    items.find((i) => i.label === "Paste")?.action?.();
    items.find((i) => i.label === "Select All")?.action?.();
    expect(log).toEqual(["cut", "paste", "selectAll"]);
  });

  test("no necko URLs in labels or copy payload (builder never sees them)", () => {
    const log: string[] = [];
    const items = contextMenuItems(
      base({
        flags: { link: true },
        linkUrl: "file:///Home/x.html",
        pageUrl: "file:///Home/x.html",
      }),
      stubActions(log),
    );
    const dumped = JSON.stringify(labels(items));
    expect(dumped).not.toContain("local.");
    expect(dumped).not.toContain("yore.internal");
    items.find((i) => i.label === "Copy Link")?.action?.();
    expect(log[0]).toBe("copy:file:///Home/x.html");
  });
});

test("saving a link to the current URL remains distinct from saving the loaded document", () => {
  const calls: Array<{ url: string; document: boolean }> = [];
  const info = base({ flags: { link: true }, linkUrl: "file:///Home/page.html" });
  const items = contextMenuItems(info, {
    ...stubActions(),
    saveUrl: (url, options) => calls.push({ url, document: !!options?.document }),
  });
  items.find((item) => item.label === "Save Link As…")?.action?.();
  items.find((item) => item.label === "Save Page As…")?.action?.();
  expect(calls).toEqual([
    { url: info.pageUrl, document: false },
    { url: info.pageUrl, document: true },
  ]);
});

describe("displayUrlFromEngine / reverseContextMenuInfo", () => {
  test("file gateway → file://", () => {
    const engine = `http://local.${ZONE}/Home/Sites/index.md`;
    expect(displayUrlFromEngine(engine, [ZONE])).toBe("file:///Home/Sites/index.md");
  });

  test("yore split-key host → yore://", () => {
    const engine = `http://buttercup-${A}.${B}.${ZONE}/posts/1`;
    expect(displayUrlFromEngine(engine, [ZONE])).toBe("yore://buttercup/posts/1");
  });

  test("https identity", () => {
    expect(displayUrlFromEngine("https://example.com/x", [ZONE])).toBe("https://example.com/x");
  });

  test("reverseContextMenuInfo rewrites every URL field", () => {
    const raw: GeckoContextMenuInfo = {
      x: 0,
      y: 0,
      pageUrl: `http://local.${ZONE}/Home/p.html`,
      canBack: false,
      canForward: false,
      flags: { link: true, image: true },
      linkUrl: `http://buttercup-${A}.${B}.${ZONE}/go`,
      imageUrl: `http://local.${ZONE}/Home/pic.png`,
    };
    const rev = reverseContextMenuInfo(raw, [ZONE]);
    expect(rev.pageUrl).toBe("file:///Home/p.html");
    expect(rev.linkUrl).toBe("yore://buttercup/go");
    expect(rev.imageUrl).toBe("file:///Home/pic.png");
    expect(rev.pageEngineUrl).toBe(raw.pageUrl);
    expect(rev.linkEngineUrl).toBe(raw.linkUrl);
    expect(rev.imageEngineUrl).toBe(raw.imageUrl);
  });
});

describe("engineToViewport", () => {
  test("engine (10,20) + rect {left:100,top:50,width:200,height:100} + 200×100 → (110, 70)", () => {
    expect(
      engineToViewport(10, 20, { left: 100, top: 50, width: 200, height: 100 }, { w: 200, h: 100 }),
    ).toEqual({ x: 110, y: 70 });
  });
});

describe("popup pixel protocol", () => {
  test("count=0 / empty / null → []", () => {
    expect(decodePopupProtocol(null)).toEqual([]);
    expect(decodePopupProtocol(new Uint8Array(0))).toEqual([]);
    const z = new Uint8Array(4);
    new DataView(z.buffer).setUint32(0, 0, true);
    expect(decodePopupProtocol(z)).toEqual([]);
  });

  test("round-trip two popups; copy-out is owned (not a view onto the source)", () => {
    const a: GeckoPopup = {
      id: 1,
      x: 10,
      y: 20,
      w: 2,
      h: 1,
      pixels: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    };
    const b: GeckoPopup = {
      id: 2,
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      pixels: new Uint8Array([9, 10, 11, 12]),
    };
    const encoded = encodePopupProtocol([a, b]);
    const decoded = decodePopupProtocol(encoded);
    expect(decoded).toHaveLength(2);
    expect(decoded[0]).toMatchObject({ id: 1, x: 10, y: 20, w: 2, h: 1 });
    expect([...decoded[0].pixels]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...decoded[1].pixels]).toEqual([9, 10, 11, 12]);
    encoded.fill(0);
    expect(decoded[0].pixels[0]).toBe(1);
  });
});

describe("confirmExButtons", () => {
  test("STD_OK_CANCEL_BUTTONS → OK / Cancel", () => {
    // BUTTON_TITLE_OK * POS_0 + BUTTON_TITLE_CANCEL * POS_1 = 1 + (2<<8)
    const r = confirmExButtons(1 + (2 << 8));
    expect(r.okLabel).toBe("OK");
    expect(r.cancelLabel).toBe("Cancel");
    expect(r.extra).toEqual([]);
  });

  test("Yes / No / Cancel", () => {
    const r = confirmExButtons(3 + (4 << 8) + (2 << 16));
    expect(r.okLabel).toBe("Yes");
    expect(r.extra).toEqual(["No"]);
    expect(r.cancelLabel).toBe("Cancel");
  });

  test("custom string titles", () => {
    const r = confirmExButtons(127 + (127 << 8), "Keep", "Discard");
    expect(r.okLabel).toBe("Keep");
    expect(r.cancelLabel).toBe("Discard");
  });
});

test("menu delegation retains the action receiver and opaque return value", () => {
  const result = Promise.resolve("completed");
  const actions: GeckoChromeActions = {
    ...stubActions(),
    reload() {
      expect(this).toBe(actions);
      return result;
    },
  };
  const reload = contextMenuItems(base(), actions).find((item) => item.label === "Reload");
  expect(reload?.action?.()).toBe(result);
});
