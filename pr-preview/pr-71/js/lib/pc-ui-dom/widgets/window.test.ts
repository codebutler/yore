// Window widget — pure chrome-flag → attr/style resolution (bun-testable, no
// DOM). The DOM-coupled wiring (drag/resize/min/max/close) is verified in
// Playwright (scripts/visual/window-e2e.mjs). These assert the inert-spec
// output: the flags every chrome opt resolves to, the spec tree shape, and that
// colors/cursors come from tokens/cursor vars (CLAUDE.md).
import { test, expect } from "bun:test";
import { Window, resolveWindowChrome, deriveInstanceKey, type WindowProps } from "./window.tsx";
import { getMountHook } from "../host-hooks.ts";
import type { ElementSpec } from "/js/lib/pc-ui/types.ts";

const base: WindowProps = { title: "Calc", width: 240, height: 320 };

// resolveWindowChrome is now PURE — it takes the instanceKey IN (fresh-id
// allocation moved to deriveInstanceKey). These flag tests don't care about the
// key, so pass a fixed one.
function rc(props: WindowProps) {
  return resolveWindowChrome(props, "k");
}

test("resolveWindowChrome: defaults — full chrome, both-axis resize, normal band", () => {
  const c = rc(base);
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
  const c = rc({ title: "X", width: 0, height: 0 } as WindowProps);
  expect(c.width).toBe(600);
  expect(c.height).toBe(420);
});

test("taskbar icon defaults to the title, or uses props.icon when given", () => {
  expect(rc(base).icon).toBe("Calc");
  expect(rc({ ...base, icon: "px-calculator" }).icon).toBe("px-calculator");
});

test("deriveInstanceKey: explicit > singleton(title-keyed) > fresh-per-call", () => {
  expect(deriveInstanceKey({ ...base, instanceKey: "n7" })).toBe("n7");
  expect(deriveInstanceKey({ ...base, singleton: true })).toBe("singleton:Calc");
  const a = deriveInstanceKey(base);
  const b = deriveInstanceKey(base);
  expect(a).not.toBe(b); // fresh per call (the only impure arm)
  expect(a.startsWith("win:Calc:")).toBe(true);
});

test("resolveWindowChrome is pure — same args yield the same instanceKey", () => {
  // The fresh-id side effect lives in deriveInstanceKey, NOT here: passing the
  // same key twice must produce the same resolved key (referential transparency).
  expect(resolveWindowChrome(base, "fixed").instanceKey).toBe("fixed");
  expect(resolveWindowChrome(base, "fixed").instanceKey).toBe("fixed");
});

test("utility compacts the titlebar height", () => {
  const c = rc({ ...base, utility: true });
  expect(c.titlebarHeight).toBe(14);
  expect(c.utility).toBe(true);
  expect(c.attrs["data-utility"]).toBe("");
});

test("noTitlebar omits the titlebar and all its buttons", () => {
  const c = rc({ ...base, noTitlebar: true });
  expect(c.titlebar).toBe(false);
  expect(c.showClose).toBe(false);
  expect(c.showMinimize).toBe(false);
  expect(c.showMaximize).toBe(false);
  expect(c.showCollapse).toBe(false);
});

test("noResize omits the resize handle", () => {
  expect(rc({ ...base, noResize: true }).resize).toBe(false);
});

test("resizeY restricts the resize axis to vertical", () => {
  expect(rc({ ...base, resizeY: true }).resizeAxis).toBe("y");
});

test("no* flags drop individual chrome buttons", () => {
  expect(rc({ ...base, noClose: true }).showClose).toBe(false);
  expect(rc({ ...base, noMinimize: true }).showMinimize).toBe(false);
  expect(rc({ ...base, noMaximize: true }).showMaximize).toBe(false);
});

test("sticky / alwaysOnTop set band flags + frame attrs", () => {
  const s = rc({ ...base, sticky: true });
  expect(s.sticky).toBe(true);
  expect(s.attrs["data-sticky"]).toBe("");
  const a = rc({ ...base, alwaysOnTop: true });
  expect(a.alwaysOnTop).toBe(true);
  expect(a.attrs["data-always-on-top"]).toBe("");
});

test("modal | sheet → modal flag + attr/class", () => {
  expect(rc({ ...base, modal: true }).modal).toBe(true);
  const sheet = rc({ ...base, sheet: { instanceKey: "parent" } });
  expect(sheet.modal).toBe(true);
  expect(rc({ ...base, modal: true }).attrs["data-modal"]).toBe("");
});

test("cluster subordinate (group, non-lead) drops close/min/max", () => {
  const sub = rc({ ...base, group: "amp" });
  expect(sub.showClose).toBe(false);
  expect(sub.showMinimize).toBe(false);
  expect(sub.showMaximize).toBe(false);
  expect(sub.attrs["data-group"]).toBe("amp");
  // The lead keeps full chrome.
  const lead = rc({ ...base, group: "amp", groupLead: true });
  expect(lead.showClose).toBe(true);
  expect(lead.attrs["data-group-lead"]).toBe("");
});

test("displayLabel = label ?? title + labelSuffix", () => {
  expect(rc(base).displayLabel).toBe("Calc");
  expect(rc({ ...base, label: "Calculator" }).displayLabel).toBe("Calculator");
  expect(rc({ ...base, labelSuffix: " — 1" }).displayLabel).toBe("Calc — 1");
});

test("displayLabel is callable-safe — an accessor label falls back to title for the chip", () => {
  // A document-mode reactive label (`() => string`) must NOT be flattened into
  // the chip string (that would stringify the function); the chip path falls back
  // to the title. Document mode reads props.label directly in renderTitlebar.
  const c = rc({ ...base, label: () => "Notes.txt" });
  expect(c.displayLabel).toBe("Calc");
});

test("document config resolves documentTitle + fileIcon; absent → false/null", () => {
  expect(rc(base).documentTitle).toBe(false);
  expect(rc(base).fileIcon).toBe(null);
  const d = rc({ ...base, document: { fileIcon: "file-text" } });
  expect(d.documentTitle).toBe(true);
  expect(d.fileIcon).toBe("file-text");
});

test("taskbarEligible: normal window yes; utility/modal/noTaskButton/subordinate no", () => {
  expect(rc(base).taskbarEligible).toBe(true);
  expect(rc({ ...base, utility: true }).taskbarEligible).toBe(false);
  expect(rc({ ...base, modal: true }).taskbarEligible).toBe(false);
  expect(rc({ ...base, sheet: { instanceKey: "p" } }).taskbarEligible).toBe(false);
  expect(rc({ ...base, noTaskButton: true }).taskbarEligible).toBe(false);
  expect(rc({ ...base, noTitlebar: true }).taskbarEligible).toBe(false);
  // cluster lead keeps a button; a non-lead subordinate does not.
  expect(rc({ ...base, group: "amp", groupLead: true }).taskbarEligible).toBe(true);
  expect(rc({ ...base, group: "amp" }).taskbarEligible).toBe(false);
});

test("persistKey: true → title; string → custom suffix; absent → null", () => {
  expect(rc({ ...base, persistPosition: true }).persistKey).toBe("Calc");
  expect(rc({ ...base, persistPosition: "calc-main" }).persistKey).toBe("calc-main");
  expect(rc(base).persistKey).toBe(null);
});

// ── Spec-tree output ─────────────────────────────────────────────────────────
// Selector hooks are data-* attributes (NOT classnames): [data-titlebar],
// [data-window-body], [data-wm-resize], [data-chrome="close"], … (the v2 model
// paints via emotion + queries via data-attrs).
function findAttr(spec: ElementSpec, attr: string, value?: string): ElementSpec | null {
  const a = spec.attrs as Record<string, unknown> | undefined;
  if (spec._pcui === "el" && a && attr in a && (value === undefined || a[attr] === value)) {
    return spec;
  }
  const kids = Array.isArray(spec.children) ? spec.children : [spec.children];
  for (const k of kids) {
    if (k && typeof k === "object" && (k as ElementSpec)._pcui === "el") {
      const found = findAttr(k as ElementSpec, attr, value);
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
  const tb = findAttr(w, "data-titlebar");
  expect(tb).not.toBe(null);
  // The titlebar is stamped with the same wm key so the WM's composedPath()
  // drag handler moves THIS window.
  expect(tb!.attrs?.["data-wm-drag"]).toBe(frameKey);
  expect(findAttr(w, "data-window-body")).not.toBe(null);
  const resize = findAttr(w, "data-wm-resize");
  expect(resize).not.toBe(null);
  expect(resize!.attrs?.["data-wm-resize"]).toBe(frameKey);
  expect(findAttr(w, "data-chrome", "close")).not.toBe(null);
});

test("noTitlebar Window tree omits the titlebar node", () => {
  const w = Window({ ...base, noTitlebar: true });
  expect(findAttr(w, "data-titlebar")).toBe(null);
  expect(findAttr(w, "data-window-body")).not.toBe(null);
});

test("noResize Window tree omits the resize handle", () => {
  expect(findAttr(Window({ ...base, noResize: true }), "data-wm-resize")).toBe(null);
});

test("dragAnywhere is resolved on the chrome", () => {
  expect(rc({ ...base, dragAnywhere: true }).dragAnywhere).toBe(true);
  expect(rc(base).dragAnywhere).toBe(false);
});

test("dragAnywhere stamps data-wm-drag on the FRAME (not only the titlebar)", () => {
  // The WM's composedPath() drag handler keys off data-wm-drag; without the
  // frame stamp the flag was dead (a body drag found no key, and a
  // noTitlebar+dragAnywhere window had no drag surface at all).
  const w = Window({ ...base, dragAnywhere: true });
  expect(w.attrs?.["data-wm-drag"]).toBe(w.attrs?.["data-wm-key"]);
  // A normal window does NOT stamp the frame (only the titlebar is draggable).
  expect(Window(base).attrs?.["data-wm-drag"]).toBeUndefined();
  // noTitlebar + dragAnywhere: the frame is the only drag surface.
  const nt = Window({ ...base, noTitlebar: true, dragAnywhere: true });
  expect(nt.attrs?.["data-wm-drag"]).toBe(nt.attrs?.["data-wm-key"]);
  expect(findAttr(nt, "data-titlebar")).toBe(null);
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

// ── Document-window titlebar ───────────────────────────────────────────────
test("standard Window renders the uppercase chip, NOT a document-title zone", () => {
  const w = Window(base);
  expect(findAttr(w, "data-title-label")).not.toBe(null); // the chip
  expect(findAttr(w, "data-document-title")).toBe(null); // no doc zone
});

test("document Window renders a file-icon | label | chevron click zone", () => {
  const w = Window({ ...base, document: { fileIcon: "file-text" }, label: "Notes.txt" });
  const zone = findAttr(w, "data-document-title");
  expect(zone).not.toBe(null);
  // The zone opts OUT of window drag (a click opens the menu instead) — matching
  // v1's exclusion of [data-document-title] from the titlebar drag.
  expect(zone!.attrs?.["data-no-drag"]).toBe("");
  // Interactive (NOT the chip's pointerEvents:none) so clicks reach the handler.
  expect((zone!.style as Record<string, unknown>).pointerEvents).toBeUndefined();
  // The filename is a child Text [data-title-label] — the inline-rename target.
  const label = findAttr(w, "data-title-label");
  expect(label).not.toBe(null);
  expect(label!.children).toBe("Notes.txt");
});

test("standard (non-document) title chip accepts a reactive label accessor", () => {
  // Filer retitles to the current folder name via a callable label (v2 equivalent
  // of v1's win.setTitle); the chip must keep it as a reactive function child.
  const w = Window({ ...base, label: () => "Live Folder" });
  const chip = findAttr(w, "data-title-label");
  expect(typeof chip!.children).toBe("function");
  expect((chip!.children as () => string)()).toBe("Live Folder");
});

test("document Window with an accessor label keeps it as a reactive function child", () => {
  // A `() => string` label must reach the label Text AS A FUNCTION (the renderer
  // wires function children as reactive slots), so a followById rename retitles
  // in place rather than being frozen at build time.
  const w = Window({ ...base, document: { fileIcon: "file" }, label: () => "Live.txt" });
  const label = findAttr(w, "data-title-label");
  expect(typeof label!.children).toBe("function");
  expect((label!.children as () => string)()).toBe("Live.txt");
});

test("bodyPadding overrides the default body inset (full-bleed editors)", () => {
  const def = findAttr(Window(base), "data-window-body");
  expect((def!.style as Record<string, unknown>).padding).toBe("8px");
  const zero = findAttr(Window({ ...base, bodyPadding: 0 }), "data-window-body");
  expect((zero!.style as Record<string, unknown>).padding).toBe("0px");
  const css = findAttr(Window({ ...base, bodyPadding: "4px 0" }), "data-window-body");
  expect((css!.style as Record<string, unknown>).padding).toBe("4px 0");
});

test("close button carries the dirty-tint rule keyed off the frame's [data-dirty]", () => {
  // The red unsaved-changes tint (v1 cb-window[data-dirty] cb-close) is an emotion
  // ancestor selector on the close button; the host wiring toggles [data-dirty] on
  // the frame (verified in Playwright). Assert the CSS seam is present.
  const close = findAttr(Window(base), "data-chrome", "close");
  const style = close!.style as Record<string, unknown>;
  expect(style["[data-dirty] &"]).toBeDefined();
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
