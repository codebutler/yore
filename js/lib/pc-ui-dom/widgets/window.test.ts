// Window widget — pure chrome-flag → attr/style resolution (bun-testable, no
// DOM). The DOM-coupled wiring (drag/resize/min/max/close) is verified in
// Playwright (scripts/visual/window-e2e.mjs). These assert the inert-spec
// output: the flags every chrome opt resolves to, the spec tree shape, and that
// colors/cursors come from tokens/cursor vars (CLAUDE.md).
import { test, expect } from "bun:test";
import { Window, resolveWindowChrome, type WindowProps } from "./window.ts";
import { getMountHook } from "../host-hooks.ts";
import type { ElementSpec } from "/js/lib/pc-ui/types.ts";

const base: WindowProps = { title: "Calc", width: 240, height: 320 };

test("resolveWindowChrome: defaults — full chrome, both-axis resize, normal band", () => {
  const c = resolveWindowChrome(base);
  expect(c.titlebar).toBe(true);
  expect(c.titlebarHeight).toBe(20);
  expect(c.showClose).toBe(true);
  expect(c.showMinimize).toBe(true);
  expect(c.showMaximize).toBe(true);
  expect(c.showCollapse).toBe(true);
  expect(c.resize).toBe(true);
  expect(c.resizeAxis).toBe("both");
  expect(c.sticky).toBe(false);
  expect(c.alwaysOnTop).toBe(false);
  expect(c.modal).toBe(false);
  expect(c.width).toBe(240);
  expect(c.height).toBe(320);
});

test("missing width/height falls back to 600×420", () => {
  const c = resolveWindowChrome({ title: "X", width: 0, height: 0 } as WindowProps);
  expect(c.width).toBe(600);
  expect(c.height).toBe(420);
});

test("instanceKey: explicit > singleton(title-keyed) > fresh-per-call", () => {
  expect(resolveWindowChrome({ ...base, instanceKey: "n7" }).instanceKey).toBe("n7");
  expect(resolveWindowChrome({ ...base, singleton: true }).instanceKey).toBe("singleton:Calc");
  const a = resolveWindowChrome(base).instanceKey;
  const b = resolveWindowChrome(base).instanceKey;
  expect(a).not.toBe(b); // fresh per call
  expect(a.startsWith("win:Calc:")).toBe(true);
});

test("utility compacts the titlebar height", () => {
  const c = resolveWindowChrome({ ...base, utility: true });
  expect(c.titlebarHeight).toBe(14);
  expect(c.utility).toBe(true);
  expect(c.attrs["data-utility"]).toBe("");
  expect(c.className).toContain("cb-window-utility");
});

test("noTitlebar omits the titlebar and all its buttons", () => {
  const c = resolveWindowChrome({ ...base, noTitlebar: true });
  expect(c.titlebar).toBe(false);
  expect(c.showClose).toBe(false);
  expect(c.showMinimize).toBe(false);
  expect(c.showMaximize).toBe(false);
  expect(c.showCollapse).toBe(false);
});

test("noResize omits the resize handle", () => {
  expect(resolveWindowChrome({ ...base, noResize: true }).resize).toBe(false);
});

test("resizeY restricts the resize axis to vertical", () => {
  expect(resolveWindowChrome({ ...base, resizeY: true }).resizeAxis).toBe("y");
});

test("no* flags drop individual chrome buttons", () => {
  expect(resolveWindowChrome({ ...base, noClose: true }).showClose).toBe(false);
  expect(resolveWindowChrome({ ...base, noMinimize: true }).showMinimize).toBe(false);
  expect(resolveWindowChrome({ ...base, noMaximize: true }).showMaximize).toBe(false);
});

test("sticky / alwaysOnTop set band flags + frame attrs", () => {
  const s = resolveWindowChrome({ ...base, sticky: true });
  expect(s.sticky).toBe(true);
  expect(s.attrs["data-sticky"]).toBe("");
  expect(s.className).toContain("cb-window-sticky");
  const a = resolveWindowChrome({ ...base, alwaysOnTop: true });
  expect(a.alwaysOnTop).toBe(true);
  expect(a.attrs["data-always-on-top"]).toBe("");
});

test("modal | sheet → modal flag + attr/class", () => {
  expect(resolveWindowChrome({ ...base, modal: true }).modal).toBe(true);
  const sheet = resolveWindowChrome({ ...base, sheet: { instanceKey: "parent" } });
  expect(sheet.modal).toBe(true);
  expect(resolveWindowChrome({ ...base, modal: true }).attrs["data-modal"]).toBe("");
  expect(resolveWindowChrome({ ...base, modal: true }).className).toContain("cb-window-modal");
});

test("cluster subordinate (group, non-lead) drops close/min/max", () => {
  const sub = resolveWindowChrome({ ...base, group: "amp" });
  expect(sub.showClose).toBe(false);
  expect(sub.showMinimize).toBe(false);
  expect(sub.showMaximize).toBe(false);
  expect(sub.attrs["data-group"]).toBe("amp");
  // The lead keeps full chrome.
  const lead = resolveWindowChrome({ ...base, group: "amp", groupLead: true });
  expect(lead.showClose).toBe(true);
  expect(lead.attrs["data-group-lead"]).toBe("");
});

test("displayLabel = label ?? title + labelSuffix", () => {
  expect(resolveWindowChrome(base).displayLabel).toBe("Calc");
  expect(resolveWindowChrome({ ...base, label: "Calculator" }).displayLabel).toBe("Calculator");
  expect(resolveWindowChrome({ ...base, labelSuffix: " — 1" }).displayLabel).toBe("Calc — 1");
});

test("persistKey: true → title; string → custom suffix; absent → null", () => {
  expect(resolveWindowChrome({ ...base, persistPosition: true }).persistKey).toBe("Calc");
  expect(resolveWindowChrome({ ...base, persistPosition: "calc-main" }).persistKey).toBe(
    "calc-main",
  );
  expect(resolveWindowChrome(base).persistKey).toBe(null);
});

// ── Spec-tree output ─────────────────────────────────────────────────────────
function findClass(spec: ElementSpec, cls: string): ElementSpec | null {
  if (spec._pcui === "el" && (spec.class ?? "").split(" ").includes(cls)) return spec;
  const kids = Array.isArray(spec.children) ? spec.children : [spec.children];
  for (const k of kids) {
    if (k && typeof k === "object" && (k as ElementSpec)._pcui === "el") {
      const found = findClass(k as ElementSpec, cls);
      if (found) return found;
    }
  }
  return null;
}

test("Window returns an inert ElementSpec (NEVER a DOM node); host hook is NOT app-reachable", () => {
  const w = Window(base);
  expect(w._pcui).toBe("el");
  expect(w.tag).toBe("div");
  expect(w.attrs?.["data-wm-key"]).toBeDefined();
  // SECURITY (code-review CRITICAL #1): the host-element wiring hook must NOT
  // ride on attrs (an app fully controls its App() return, so an attrs callback
  // is forgeable/injectable). It lives in the host-private WeakMap, keyed by
  // the spec object — present via getMountHook, absent from attrs.
  expect((w.attrs as Record<string, unknown>)._mount).toBeUndefined();
  expect(typeof getMountHook(w)).toBe("function");
});

test("Window tree contains titlebar (drag surface), body, and resize handle", () => {
  const w = Window(base);
  const frameKey = w.attrs?.["data-wm-key"];
  const tb = findClass(w, "cb-titlebar");
  expect(tb).not.toBe(null);
  // The titlebar is stamped with the same wm key so the WM's composedPath()
  // drag handler moves THIS window.
  expect(tb!.attrs?.["data-wm-drag"]).toBe(frameKey);
  expect(findClass(w, "cb-window-body")).not.toBe(null);
  const resize = findClass(w, "cb-resize");
  expect(resize).not.toBe(null);
  expect(resize!.attrs?.["data-wm-resize"]).toBe(frameKey);
  expect(findClass(w, "cb-close")).not.toBe(null);
});

test("noTitlebar Window tree omits the titlebar node", () => {
  const w = Window({ ...base, noTitlebar: true });
  expect(findClass(w, "cb-titlebar")).toBe(null);
  expect(findClass(w, "cb-window-body")).not.toBe(null);
});

test("noResize Window tree omits the resize handle", () => {
  expect(findClass(Window({ ...base, noResize: true }), "cb-resize")).toBe(null);
});

test("dragAnywhere is resolved on the chrome", () => {
  expect(resolveWindowChrome({ ...base, dragAnywhere: true }).dragAnywhere).toBe(true);
  expect(resolveWindowChrome(base).dragAnywhere).toBe(false);
});

test("a non-clustered Window frame is a <div>; a clustered one is <cb-window>", () => {
  // The carried window-clusters.js selectors target `cb-window[group]`, so a
  // clustered frame must realize as that tag (Step 6). Non-clustered windows
  // stay the Box default <div>.
  expect(Window(base).tag).toBe("div");
  expect(Window({ ...base, group: "amp", groupLead: true }).tag).toBe("cb-window");
  expect(Window({ ...base, group: "amp", dockTo: "Calc", dockSide: "bottom" }).tag).toBe(
    "cb-window",
  );
  // The group/lead frame attrs ride on the spec for the WM; the carried
  // name/dock attrs are stamped host-side at _mount (DOM), not in the spec.
  expect(Window({ ...base, group: "amp" }).attrs?.["data-group"]).toBe("amp");
});

test("colors come from tokens / chrome vars; cursors from cursor vars (no bare keywords)", () => {
  const w = Window(base);
  const json = JSON.stringify(w, (_k, v) => (typeof v === "function" ? "[fn]" : v));
  // No bare CSS cursor keywords (must use var(--cursor-*)).
  expect(json).not.toMatch(/"cursor":"(pointer|grab|grabbing|default|move|text)"/);
  expect(json).toContain("var(--cursor-");
  // Chrome colors reference tokens or --cb-* vars, never hex literals.
  expect(json).not.toMatch(/#[0-9a-fA-F]{3,6}/);
});
