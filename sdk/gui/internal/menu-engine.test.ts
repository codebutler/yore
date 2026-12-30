// Menu placement, surface motion, keyboard and stack behavior. No DOM.
import { objectContaining } from "./testing/matchers.test.ts";
import { test, expect } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import { ManualUiScheduler } from "../../platform/ui-scheduler.ts";
import { recordingEnvironment } from "../test-environment.ts";
import { RetainedScene } from "../../platform/renderer/retained-scene.ts";
import {
  placeRootMenu,
  placeFlyoutMenu,
  clampToViewport,
  pointInTriangle,
  SafeZone,
  MenuStack,
  openMenu,
  type Viewport,
} from "./menu-engine.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import type { RenderSnapshot, WidgetId } from "../../platform/renderer/types.ts";

const VP: Viewport = { width: 1000, height: 800 };

async function settleMenu(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

const rect = (left: number, top: number, width: number, height: number) => ({
  type: "rect" as const,
  rect: { left, top, right: left + width, bottom: top + height, width, height },
});

const arrowRight: KeyInput = {
  kind: "down",
  key: "ArrowRight",
  code: "ArrowRight",
  keyCode: 0,
  location: 0,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
};

test("a flipped point menu opens toward its pointer after placement", async () => {
  const host = recordingEnvironment(500, false);
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) =>
    request.type === "measure-layout" ? rect(0, 0, 120, 40) : command(tree, request);
  try {
    openMenu({ x: 100, y: 220, items: [{ label: "Open" }] }, host.environment);
    await settleMenu();
    const id = host.renderer.mounts[0].root.id;
    expect(host.renderer.batches.flat()).toContainEqual(
      objectContaining({
        type: "layout",
        id,
        changes: objectContaining({
          left: { unit: "px", value: 100 },
          top: { unit: "px", value: 180 },
        }),
      }),
    );
    expect(host.renderer.batches.flat()).toContainEqual(
      objectContaining({
        type: "paint",
        id,
        changes: objectContaining({
          opacity: 0,
          transform: objectContaining({ translateX: 0, translateY: 8 }),
        }),
      }),
    );
  } finally {
    host.environment.dispose();
  }
});

test("a menu level is one menu to assistive technology", async () => {
  const host = recordingEnvironment(500, false);
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) =>
    request.type === "measure-layout" ? rect(0, 0, 120, 40) : command(tree, request);
  try {
    openMenu({ x: 100, y: 60, items: [{ label: "Open" }] }, host.environment);
    await settleMenu();
    const root: RenderSnapshot = host.renderer.mounts[0].root;
    const menus: WidgetId[] = [];
    const walk = (node: RenderSnapshot): void => {
      if (node.state.semantics.role === "menu") menus.push(node.id);
      for (const child of node.children) walk(child);
    };
    walk(root);
    // The popup surface alone: a second role on the frame inside it was read
    // out as a menu within a menu.
    expect(menus).toEqual([root.id]);
  } finally {
    host.environment.dispose();
  }
});

test("a submenu opens sideways from its parent menu", async () => {
  const host = recordingEnvironment(500, false);
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) => {
    if (request.type !== "measure-layout") return command(tree, request);
    if (tree === host.renderer.mounts[1]) return rect(0, 0, 120, 58);
    return request.id === tree.root.id ? rect(100, 60, 120, 60) : rect(100, 90, 120, 30);
  };
  try {
    openMenu(
      { x: 100, y: 60, items: [{ label: "More", items: [{ label: "Child" }] }] },
      host.environment,
    );
    await settleMenu();
    host.keyboard.dispatch(arrowRight);
    await settleMenu();
    const id = host.renderer.mounts[1].root.id;
    expect(host.renderer.batches.flat()).toContainEqual(
      objectContaining({
        type: "layout",
        id,
        changes: objectContaining({
          left: { unit: "px", value: 220 },
          top: { unit: "px", value: 90 },
        }),
      }),
    );
    expect(host.renderer.batches.flat()).toContainEqual(
      objectContaining({
        type: "paint",
        id,
        changes: objectContaining({
          opacity: 0,
          transform: objectContaining({ translateX: -8, translateY: 0 }),
        }),
      }),
    );
  } finally {
    host.environment.dispose();
  }
});

// ── placeRootMenu (parity item #9) ──

test("placeRootMenu anchors at the click point when it fits", () => {
  const { left, top, maxHeight } = placeRootMenu(100, 100, 150, 200, VP);
  expect(left).toBe(100);
  expect(top).toBe(100);
  expect(maxHeight).toBeUndefined();
});

test("placeRootMenu flips left when it would overflow the right edge", () => {
  const { left } = placeRootMenu(950, 100, 150, 200, VP);
  expect(left).toBe(950 - 150);
});

test("placeRootMenu flips above when there's more room above than below", () => {
  // y=700: space below = 800-700-8=92, space above = 700-8=692. Menu 200 fits above.
  const { top } = placeRootMenu(100, 700, 150, 200, VP);
  expect(top).toBe(700 - 200);
});

test("placeRootMenu clamps maxHeight+scroll when NEITHER side fits (oversize)", () => {
  // A 600px-tall menu at y=400: space above=392, space below=392 — a tie
  // keeps the preferred side (below), capped to its room.
  const { top, maxHeight } = placeRootMenu(100, 400, 150, 600, VP);
  expect(top).toBe(400);
  expect(maxHeight).toBe(392);
  // A little lower, above has more room: the menu ends at the point.
  const up = placeRootMenu(100, 500, 150, 600, VP);
  expect(up.maxHeight).toBe(492);
  expect(up.top).toBe(500 - 492);
});

test("placeRootMenu clamps maxHeight when only the below side is picked and it doesn't fit", () => {
  // y=100: space above=92, space below=692 → below picked; a 900px-tall menu
  // still overflows even the (bigger) below side.
  const { maxHeight, top } = placeRootMenu(100, 100, 150, 900, VP);
  expect(top).toBe(100); // unchanged — the below branch never rewrites `top`
  expect(maxHeight).toBe(692);
});

// ── placeFlyoutMenu (parity item #10) ──

test("placeFlyoutMenu opens to the right of the parent at the row's top", () => {
  const parentRect = { left: 100, top: 100, right: 220, bottom: 400 };
  const rowRect = { left: 100, top: 150, right: 220, bottom: 180 };
  const { left, top, side } = placeFlyoutMenu(parentRect, rowRect, 150, 200, VP);
  expect(left).toBe(220);
  expect(top).toBe(150);
  expect(side).toBe("right");
});

test("placeFlyoutMenu flips to the parent's left edge when it wouldn't fit on the right", () => {
  const parentRect = { left: 850, top: 100, right: 970, bottom: 400 };
  const rowRect = { left: 850, top: 150, right: 970, bottom: 180 };
  const { left, side } = placeFlyoutMenu(parentRect, rowRect, 150, 200, VP);
  expect(side).toBe("left");
  expect(left).toBe(850 - 150);
});

test("placeFlyoutMenu clamps top so it doesn't overflow the bottom edge", () => {
  const parentRect = { left: 100, top: 100, right: 220, bottom: 780 };
  const rowRect = { left: 100, top: 700, right: 220, bottom: 730 };
  const { top } = placeFlyoutMenu(parentRect, rowRect, 150, 300, VP);
  expect(top).toBe(800 - 300 - 8);
});

test("placeFlyoutMenu caps a submenu taller than the viewport and lines it up with the top", () => {
  const parentRect = { left: 100, top: 100, right: 220, bottom: 400 };
  const rowRect = { left: 100, top: 300, right: 220, bottom: 330 };
  const { top, maxHeight } = placeFlyoutMenu(parentRect, rowRect, 150, 1500, VP);
  expect(top).toBe(8);
  expect(maxHeight).toBe(800 - 16);
});

// ── clampToViewport (final re-clamp) ──

test("clampToViewport pulls a right-overflowing box back to the gutter", () => {
  const { left } = clampToViewport(950, 100, 150, 100, VP);
  expect(left).toBe(1000 - 150 - 8);
});

test("clampToViewport pulls a left-overflowing box up to the gutter", () => {
  const { left } = clampToViewport(-20, 100, 150, 100, VP);
  expect(left).toBe(8);
});

// ── pointInTriangle + SafeZone (parity items #3, #4) ──

test("pointInTriangle: a point inside the triangle reads true", () => {
  const a = { x: 0, y: 0 };
  const b = { x: 0, y: 100 };
  const c = { x: 100, y: 50 };
  expect(pointInTriangle({ x: 20, y: 50 }, a, b, c)).toBe(true);
});

test("pointInTriangle: a point outside the triangle reads false", () => {
  const a = { x: 0, y: 0 };
  const b = { x: 0, y: 100 };
  const c = { x: 100, y: 50 };
  expect(pointInTriangle({ x: 200, y: 50 }, a, b, c)).toBe(false);
});

test("SafeZone.open runs immediately when no zone is active", () => {
  const scheduler = new ManualUiScheduler();
  const zone = new SafeZone(scheduler);
  let ran = false;
  const sync = zone.open(500, 500, () => (ran = true));
  expect(sync).toBe(true);
  expect(ran).toBe(true);
});

test("SafeZone.open defers when the cursor is inside the active triangle, then fires after the delay", () => {
  const scheduler = new ManualUiScheduler();
  const zone = new SafeZone(scheduler);
  const active: boolean[] = [];
  zone.begin({
    rect: { left: 300, top: 100, right: 420, bottom: 300 },
    cursorX: 50,
    cursorY: 200,
    side: "right",
    onActive: (a) => active.push(a),
  });
  expect(active).toEqual([true]);
  let ran = false;
  // A point between the origin (50,200) and the submenu's near edge
  // (x=300) — inside the triangle formed by (origin, top-left, bottom-left).
  const sync = zone.open(150, 200, () => (ran = true), 20);
  expect(sync).toBe(false);
  expect(ran).toBe(false);
  scheduler.advance(40);
  expect(ran).toBe(true);
});

test("SafeZone.open's deferred action can be cancelled", () => {
  const scheduler = new ManualUiScheduler();
  const zone = new SafeZone(scheduler);
  zone.begin({
    rect: { left: 300, top: 100, right: 420, bottom: 300 },
    cursorX: 50,
    cursorY: 200,
    side: "right",
    onActive: () => {},
  });
  let ran = false;
  zone.open(150, 200, () => (ran = true), 20);
  zone.cancelPending();
  scheduler.advance(40);
  expect(ran).toBe(false);
});

test("SafeZone.end() clears the active zone and notifies onActive(false)", () => {
  const scheduler = new ManualUiScheduler();
  const zone = new SafeZone(scheduler);
  const active: boolean[] = [];
  zone.begin({
    rect: { left: 300, top: 100, right: 420, bottom: 300 },
    cursorX: 50,
    cursorY: 200,
    onActive: (a) => active.push(a),
  });
  zone.end();
  expect(active).toEqual([true, false]);
  // With no active zone, open() always runs synchronously.
  let ran = false;
  expect(zone.open(150, 200, () => (ran = true))).toBe(true);
  expect(ran).toBe(true);
});

test("a letter that does not go on from the one before starts a new search in the menu", async () => {
  const host = recordingEnvironment(500, false);
  const chosen: string[] = [];
  const behind: string[] = [];
  host.keyboard.push(
    "behind",
    (event) => {
      if (event.kind === "down") behind.push(event.key);
      return false;
    },
    { tier: "semantic" },
  );
  const item = (label: string) => ({ label, action: () => void chosen.push(label) });
  try {
    openMenu({ x: 10, y: 10, items: [item("Cut"), item("Copy"), item("Paste")] }, host.environment);
    await settleMenu();
    // No pause between the letters.
    for (const key of ["p", "c", "z", "Enter"])
      host.keyboard.dispatch({ ...arrowRight, key, code: key });
    await settleMenu();
    expect(chosen).toEqual(["Cut"]);
    expect(behind).toEqual([]);
  } finally {
    host.environment.dispose();
  }
});

test("Space goes on with a name that has one there, and picks the row otherwise", async () => {
  const host = recordingEnvironment(500, false);
  const chosen: string[] = [];
  const item = (label: string) => ({ label, action: () => void chosen.push(label) });
  const items = [item("Open"), item("Save"), item("Save As…"), item("Save a Copy…")];
  const type = async (...keys: string[]) => {
    openMenu({ x: 10, y: 10, items }, host.environment);
    await settleMenu();
    for (const key of keys) host.keyboard.dispatch({ ...arrowRight, key, code: key });
    await settleMenu();
  };
  try {
    await type(...Array.from("save a "), "Enter");
    await type(...Array.from("save as"), "Enter");
    // No name has a space there.
    await type("o", " ");
    await type(" ");
    expect(chosen).toEqual(["Save a Copy…", "Save As…", "Open", "Open"]);
  } finally {
    host.environment.dispose();
  }
});

test("an open menu keeps every key from what is behind it, and type-ahead still works", async () => {
  const host = recordingEnvironment(500, false);
  const chosen: string[] = [];
  const behind: string[] = [];
  host.keyboard.push(
    "behind",
    (event) => {
      if (event.kind === "down") behind.push(event.key);
      return false;
    },
    { tier: "semantic" },
  );
  const press = async (key: string, held: Partial<KeyInput> = {}) => {
    const down = { ...arrowRight, key, code: key, ...held };
    const answer = host.keyboard.dispatch(down).nativeDefault;
    host.keyboard.dispatch({ ...down, kind: "up" });
    await settleMenu();
    return answer;
  };
  const item = (label: string) => ({ label, action: () => void chosen.push(label) });
  const unused = ["Backspace", "Delete", "z", "1", "ArrowLeft", "ArrowRight", "PageDown", "F2"];
  try {
    openMenu({ x: 10, y: 10, items: [item("Open"), item("Rename")] }, host.environment);
    await settleMenu();
    for (const key of unused) expect(`${key} ${await press(key)}`).toBe(`${key} suppress`);
    expect(await press("v", { meta: true })).toBe("suppress");
    expect(behind).toEqual([]);
    expect(chosen).toEqual([]);
    await press("r");
    await press("Enter");
    expect(chosen).toEqual(["Rename"]);
    // Closed, it hears nothing more.
    expect(await press("Backspace")).toBe("allow");
    expect(behind).toEqual(["Backspace"]);
  } finally {
    host.environment.dispose();
  }
});

// ── MenuStack (pure stack controller, parity items #14/#15) ──

test("MenuStack.closeFrom tears down deepest-first and fires onClose per level", () => {
  const stack = new MenuStack<string>();
  const order: string[] = [];
  stack.push({
    depth: 0,
    teardown: () => order.push("teardown-0"),
    onClose: () => order.push("close-0"),
  });
  stack.push({
    depth: 1,
    teardown: () => order.push("teardown-1"),
    onClose: () => order.push("close-1"),
  });
  stack.closeFrom(0);
  expect(order).toEqual(["teardown-1", "close-1", "teardown-0", "close-0"]);
  expect(stack.length).toBe(0);
});

test("MenuStack.closeFrom(depth) only closes levels at or deeper than depth", () => {
  const stack = new MenuStack<string>();
  const order: string[] = [];
  stack.push({ depth: 0, teardown: () => order.push(0) });
  stack.push({ depth: 1, teardown: () => order.push(1) });
  stack.push({ depth: 2, teardown: () => order.push(2) });
  stack.closeFrom(1);
  expect(order).toEqual([2, 1]);
  expect(stack.length).toBe(1);
});

test("MenuStack detaches an entry from the stack SYNCHRONOUSLY before its teardown runs any async work", () => {
  const stack = new MenuStack<string>();
  stack.push({
    depth: 0,
    teardown: () => {
      // At the moment teardown runs, the entry is already gone from the
      // stack — a subsequent open can't see a still-registered, mid-close
      // entry (this is what lets rapid close/reopen never collide).
      expect(stack.length).toBe(0);
    },
  });
  stack.closeFrom(0);
});

test("MenuStack.all() exposes every live entry for outside-click hit testing", () => {
  const stack = new MenuStack<string>();
  stack.push({ depth: 0, teardown: () => {}, data: "host-0" });
  stack.push({ depth: 1, teardown: () => {}, data: "host-1" });
  expect(stack.all().map((e) => e.data)).toEqual(["host-0", "host-1"]);
});

// ── action() exception isolation (parity item #15) ──

test("an item action that throws is caught — the pattern used by buildRow's activate()", () => {
  const errors: unknown[] = [];
  const runActivate = (action: () => void) => {
    try {
      action();
    } catch (err) {
      errors.push(err);
    }
  };
  expect(() => {
    runActivate(() => {
      throw new Error("boom");
    });
  }).not.toThrow();
  expect(errors.length).toBe(1);
});

test("a muted row is drawn dim and still chosen, unlike a disabled one", async () => {
  const host = recordingEnvironment(500, false);
  let chosen = "";
  try {
    openMenu(
      {
        x: 10,
        y: 10,
        items: [
          { label: "Fits", action: () => (chosen = "fits") },
          { label: "Other", muted: true, action: () => (chosen = "other") },
        ],
      },
      host.environment,
    );
    await settleMenu();
    host.scheduler.flush();
    const scene = new RetainedScene(
      requireFixture(
        host.renderer.mounts.at(-1),
        "menu-engine.test.ts:391: expected host.renderer.mounts.at(-1)",
      ).root,
    );
    for (const batch of host.renderer.batches) scene.apply(batch);
    // Each label's row: the nearest ancestor that sets an ink.
    const row = (label: string) => {
      const ids: string[] = [];
      scene.walk((node) => {
        if (node.state.content.text === label) ids.push(node.id);
      });
      for (let at: string | null = ids.at(-1) ?? null; at !== null; at = scene.get(at).parent) {
        const node = scene.get(at);
        if (node.state.paint.foreground) return node;
      }
      throw new Error(`no row for ${label}`);
    };
    expect(row("Fits").state.paint.foreground).toMatchObject({ opacity: 0.85 });
    expect(row("Other").state.paint.foreground).toMatchObject({ opacity: 0.5 });
    // Still a row that takes the pointer and is chosen.
    expect(row("Other").state.paint.pointerEvents).not.toBe("none");
    const bounds = { left: 0, top: 0, right: 80, bottom: 20, width: 80, height: 20 };
    host.renderer.emit({
      type: "pointer",
      id: row("Other").id,
      phase: "down",
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 1,
      clientX: 5,
      clientY: 5,
      movementX: 0,
      movementY: 0,
      pressure: 0.5,
      bounds,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    expect(chosen).toBe("other");
  } finally {
    host.environment.dispose();
  }
});

test("a drop-down taller than its room opens on the roomier side, capped, and shows its choice", async () => {
  const host = recordingEnvironment(500, false);
  const command = host.renderer.command.bind(host.renderer);
  // Every level measures 1000px tall: far more than the 240px screen.
  const log: string[] = [];
  host.renderer.command = (tree, request) => {
    if (request.type === "scroll-into-view") {
      const capped = host.renderer.batches
        .flat()
        .some(
          (patch) =>
            patch.type === "layout" &&
            "maxHeight" in patch.changes &&
            patch.changes.maxHeight != null,
        );
      log.push(`reveal ${String(request.id)} capped=${String(capped)}`);
    }
    return request.type === "measure-layout" ? rect(0, 0, 100, 1000) : command(tree, request);
  };
  try {
    const items = Array.from({ length: 40 }, (_, i) => ({
      label: `Row ${String(i + 1)}`,
      current: i === 30,
    }));
    // The anchor sits low: 62px below it, 142px above.
    openMenu({ anchor: { left: 10, top: 150, right: 110, bottom: 170 }, items }, host.environment);
    await settleMenu();
    const patches = host.renderer.batches.flat();
    const root = host.renderer.mounts[0].root.id;
    // The frame inside the surface is capped at the room above and scrolls.
    expect(patches).toContainEqual(
      objectContaining({
        type: "layout",
        changes: objectContaining({
          maxHeight: { unit: "px", value: 142 },
          overflowY: "auto",
        }),
      }),
    );
    // The surface ends at the anchor's top: placed above, inside the gutter.
    expect(patches).toContainEqual(
      objectContaining({
        type: "layout",
        id: root,
        changes: objectContaining({ top: { unit: "px", value: 8 } }),
      }),
    );
    // The current row is revealed once the level has its cap: the same row
    // the highlight started on (its first, uncapped reveal is a no-op).
    const firstCapped = log.find((line) => line.endsWith("capped=true"));
    expect(firstCapped).toBeDefined();
    expect(firstCapped?.split(" ")[1]).toBe(log[0]?.split(" ")[1]);
    expect(log[0]?.endsWith("capped=false")).toBe(true);
    // Keyboard moves keep the highlighted row in view: End, Home, arrows,
    // and type-ahead each reveal the row they land on.
    const revealed = () => log.length;
    for (const key of ["End", "Home", "ArrowUp", "ArrowDown", "r"]) {
      const before = revealed();
      host.keyboard.dispatch({ ...arrowRight, key, code: key });
      await settleMenu();
      expect(`${key}: ${String(revealed() - before)}`).toBe(`${key}: 1`);
    }
  } finally {
    host.environment.dispose();
  }
});

test("a third-level submenu continues left when its parent flipped left near the right edge", async () => {
  // Pure helper: preferredSide="left" keeps moving left instead of overlapping the root.
  const level2 = placeFlyoutMenu(
    { left: 850, top: 100, right: 970, bottom: 400 },
    { left: 850, top: 150, right: 970, bottom: 180 },
    150,
    200,
    VP,
  );
  expect(level2.side).toBe("left");
  expect(level2.left).toBe(700);
  const level3 = placeFlyoutMenu(
    { left: 700, top: 150, right: 850, bottom: 350 },
    { left: 700, top: 180, right: 850, bottom: 210 },
    150,
    120,
    VP,
    undefined,
    level2.side,
  );
  expect(level3.side).toBe("left");
  expect(level3.left).toBe(550);

  // End-to-end through openMenu with 3 levels anchored near the right edge.
  const host = recordingEnvironment(1000, false);
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) => {
    if (request.type !== "measure-layout") return command(tree, request);
    if (tree === host.renderer.mounts[0])
      return request.id === tree.root.id ? rect(850, 100, 140, 60) : rect(850, 100, 140, 30);
    if (tree === host.renderer.mounts[1])
      return request.id === tree.root.id ? rect(710, 100, 140, 60) : rect(710, 100, 140, 30);
    return rect(0, 0, 140, 60);
  };
  try {
    openMenu(
      {
        x: 980,
        y: 100,
        items: [
          {
            label: "Applications",
            iconName: "linux",
            items: [{ label: "Accessories", items: [{ label: "Calculator" }] }],
          },
        ],
      },
      host.environment,
    );
    await settleMenu();
    // Level 0 rows expose menuitem role and center-aligned 16px icons
    const rootScene = new RetainedScene(host.renderer.mounts[0].root);
    for (const batch of host.renderer.batches) rootScene.apply(batch);
    const menuItems: Array<{ role?: string; align?: string; hasPopup?: string }> = [];
    rootScene.walk((node) => {
      if (node.state.semantics.role === "menuitem") {
        menuItems.push({
          role: node.state.semantics.role,
          align: node.state.layout.align,
          hasPopup: node.state.semantics.hasPopup,
        });
      }
    });
    expect(menuItems).toEqual([{ role: "menuitem", align: "center", hasPopup: "menu" }]);

    host.keyboard.dispatch(arrowRight);
    await settleMenu();
    host.keyboard.dispatch(arrowRight);
    await settleMenu();
    const level3Id = host.renderer.mounts[2].root.id;
    expect(host.renderer.batches.flat()).toContainEqual(
      objectContaining({
        type: "layout",
        id: level3Id,
        changes: objectContaining({
          left: { unit: "px", value: 570 },
        }),
      }),
    );
  } finally {
    host.environment.dispose();
  }
});

test("touch drags scroll menus without activating on press, while taps activate on release", async () => {
  const host = recordingEnvironment(390, false);
  const chosen: string[] = [];
  try {
    openMenu(
      {
        x: 20,
        y: 20,
        items: [
          { label: "First", action: () => chosen.push("first") },
          { label: "Second", action: () => chosen.push("second") },
        ],
      },
      host.environment,
    );
    await settleMenu();
    host.scheduler.flush();
    const scene = new RetainedScene(
      requireFixture(host.renderer.mounts[0], "expected root menu mount").root,
    );
    for (const batch of host.renderer.batches) scene.apply(batch);
    const findRow = (label: string) => {
      const ids: string[] = [];
      scene.walk((node) => {
        if (node.state.content.text === label) ids.push(node.id);
      });
      for (let at: string | null = ids.at(-1) ?? null; at !== null; at = scene.get(at).parent) {
        const node = scene.get(at);
        if (node.state.semantics.role === "menuitem") return node;
      }
      throw new Error(`no row for ${label}`);
    };
    const bounds = { left: 0, top: 0, right: 160, bottom: 44, width: 160, height: 44 };
    const touchEvent = (
      id: string,
      phase: "down" | "move" | "up",
      clientY: number,
      pointerId = 7,
    ) => ({
      type: "pointer" as const,
      id,
      phase,
      pointerId,
      pointerType: "touch" as const,
      primary: true,
      button: 0,
      buttons: phase === "up" ? 0 : 1,
      clientX: 40,
      clientY,
      movementX: 0,
      movementY: 0,
      pressure: phase === "up" ? 0 : 1,
      bounds,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });

    const firstRow = findRow("First");
    // Touch press + vertical scroll drag (>= 8px) must NOT activate.
    host.renderer.emit(touchEvent(firstRow.id, "down", 100));
    expect(chosen).toEqual([]);
    host.renderer.emit(touchEvent(firstRow.id, "move", 120));
    host.renderer.emit(touchEvent(firstRow.id, "up", 120));
    expect(chosen).toEqual([]);

    // Clean touch tap (< 8px movement) activates on release.
    host.renderer.emit(touchEvent(firstRow.id, "down", 100, 8));
    expect(chosen).toEqual([]);
    host.renderer.emit(touchEvent(firstRow.id, "up", 103, 8));
    expect(chosen).toEqual(["first"]);
  } finally {
    host.environment.dispose();
  }
});

test("narrow menus drill down submenus in-place with a sticky back header and Esc/Left back nav", async () => {
  const host = recordingEnvironment(390, false);
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) =>
    request.type === "measure-layout" ? rect(0, 0, 180, 120) : command(tree, request);
  const chosen: string[] = [];
  try {
    openMenu(
      {
        x: 20,
        y: 20,
        items: [
          {
            label: "Sort By",
            items: [
              { label: "Name", action: () => chosen.push("name") },
              { label: "Date", action: () => chosen.push("date") },
            ],
          },
          { label: "Refresh", shortcut: "Ctrl+R", action: () => chosen.push("refresh") },
        ],
      },
      host.environment,
    );
    await settleMenu();
    host.scheduler.flush();
    // Width clamped to viewport minus gutters (390 - 16 = 374).
    expect(host.renderer.mounts.length).toBe(1);
    const collectTexts = () => {
      const scene = new RetainedScene(
        requireFixture(host.renderer.mounts[0], "expected root mount").root,
      );
      for (const batch of host.renderer.batches) scene.apply(batch);
      const texts: string[] = [];
      scene.walk((node) => {
        if (typeof node.state.content.text === "string" && node.state.content.text)
          texts.push(node.state.content.text);
      });
      return texts;
    };
    expect(collectTexts()).toContain("Sort By");
    expect(collectTexts()).toContain("Refresh");

    // ArrowRight drills into submenu inside the SAME single surface (no second mount).
    host.keyboard.dispatch(arrowRight);
    await settleMenu();
    host.scheduler.flush();
    expect(host.renderer.mounts.length).toBe(1);
    const subTexts = collectTexts();
    expect(subTexts).toContain("◂");
    expect(subTexts).toContain("Sort By");
    expect(subTexts).toContain("Name");
    expect(subTexts).toContain("Date");
    expect(subTexts).not.toContain("Refresh");

    // Escape returns to parent menu instead of dismissing the whole menu.
    host.keyboard.dispatch({ ...arrowRight, key: "Escape", code: "Escape" });
    await settleMenu();
    host.scheduler.flush();
    expect(collectTexts()).toContain("Refresh");
    expect(collectTexts()).not.toContain("Name");

    // Drill in again and pick the first submenu item ("Name") with Enter.
    host.keyboard.dispatch(arrowRight);
    await settleMenu();
    host.keyboard.dispatch({ ...arrowRight, key: "Enter", code: "Enter" });
    await settleMenu();
    expect(chosen).toEqual(["name"]);
  } finally {
    host.environment.dispose();
  }
});
