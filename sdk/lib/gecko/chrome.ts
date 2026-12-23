import { desktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
// sdk/lib/gecko/chrome.ts — map Gecko embedder chrome syscalls onto Yore OS widgets.
//
// Pure half (this file, bun-tested): context-menu builder, URL reverse-map
// for user-facing strings, engine→viewport coords, popup pixel-protocol decode.
// DOM half (showContextMenu) dynamically imports sdk/gui/menu.ts so this module
// still loads under `bun test` without a document.
//
// Debug: localStorage["yore.gecko.chromeDebug"]="1" → [gecko-chrome] logs.

import { fromEngineUrl } from "./url.ts";
import type { Window } from "../../gui/toolkit.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";
import { readLocalStorage } from "../../platform/storage.ts";
import { requiredItem } from "../../std/array.ts";

export interface GeckoContextMenuFlags {
  link?: boolean;
  image?: boolean;
  media?: boolean;
  selection?: boolean;
  editable?: boolean;
}

/** Payload from the engine (or already reversed). URLs in the builder are display URLs. */
export interface GeckoContextMenuInfo {
  x: number;
  y: number;
  pageUrl: string;
  canBack: boolean;
  canForward: boolean;
  flags?: GeckoContextMenuFlags;
  linkUrl?: string;
  linkText?: string;
  imageUrl?: string;
  imageAlt?: string;
  mediaUrl?: string;
  selectionText?: string;
  /** Engine (Necko) URLs — factory uses these for in-engine navigation; builder ignores them. */
  pageEngineUrl?: string;
  linkEngineUrl?: string;
  imageEngineUrl?: string;
  mediaEngineUrl?: string;
}

/** Delegated results are opaque and forwarded unchanged (including promises). */
export interface GeckoChromeActions {
  back: () => unknown;
  forward: () => unknown;
  reload: () => unknown;
  selectAll: () => unknown;
  copyText: (text: string) => unknown;
  cut: () => unknown;
  paste: () => unknown;
  navigate: (displayUrl: string) => unknown;
  newWindow: (displayUrl: string) => unknown;
  saveUrl: (displayUrl: string, options?: { document?: boolean }) => unknown;
}

/** Menu row the builder emits (pure, so it is tested headless); opening
 *  the menu makes each one a `Menu` item. */
export interface GeckoMenuItem {
  label?: string;
  icon?: string;
  action?: () => unknown;
  disabled?: boolean;
  separator?: boolean;
}

export interface EngineSize {
  w: number;
  h: number;
}

export interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function chromeDebugEnabled(): boolean {
  return readLocalStorage("yore.gecko.chromeDebug") === "1";
}

export function dbg(...args: unknown[]): void {
  if (chromeDebugEnabled()) console.log("[gecko-chrome]", ...args);
}

/** Reverse a Necko/engine URL to the display URL (file://, yore://, http(s)). */
export function displayUrlFromEngine(engineUrl: string, zones: string[]): string {
  const raw = (engineUrl || "").trim();
  if (!raw) return raw;
  const r = fromEngineUrl(raw, zones);
  if (r.kind === "unknown") return raw;
  return r.url;
}

/** Reverse every URL field on a context-menu payload. Keeps engine URLs for in-engine loads. */
export function reverseContextMenuInfo(
  raw: GeckoContextMenuInfo,
  zones: string[],
): GeckoContextMenuInfo {
  const rev = (u?: string) => (u ? displayUrlFromEngine(u, zones) : u);
  return {
    ...raw,
    pageEngineUrl: raw.pageUrl,
    linkEngineUrl: raw.linkUrl,
    imageEngineUrl: raw.imageUrl,
    mediaEngineUrl: raw.mediaUrl,
    pageUrl: displayUrlFromEngine(raw.pageUrl, zones),
    linkUrl: rev(raw.linkUrl),
    imageUrl: rev(raw.imageUrl),
    mediaUrl: rev(raw.mediaUrl),
  };
}

/**
 * Engine CSS px → viewport (client) px. Inverse of gecko.js `xy()`.
 * Example: engine (10,20) + rect {left:100,top:50,width:200,height:100} +
 * engine 200×100 → viewport (110, 70).
 */
export function engineToViewport(
  x: number,
  y: number,
  rect: ViewportRect,
  engine: EngineSize,
): { x: number; y: number } {
  const sx = rect.width / Math.max(1, engine.w);
  const sy = rect.height / Math.max(1, engine.h);
  return { x: rect.left + x * sx, y: rect.top + y * sy };
}

function pushSep(items: GeckoMenuItem[]): void {
  if (items.length && !requiredItem(items, items.length - 1).separator)
    items.push({ separator: true });
}

function trimSeps(items: GeckoMenuItem[]): GeckoMenuItem[] {
  while (items.length && requiredItem(items, 0).separator) items.shift();
  while (items.length && requiredItem(items, items.length - 1).separator) items.pop();
  return items;
}

/**
 * Build the OS context menu. `info` URLs MUST already be display URLs
 * (call reverseContextMenuInfo first). The builder never sees a Necko URL.
 */
export function contextMenuItems(
  info: GeckoContextMenuInfo,
  actions: GeckoChromeActions,
): GeckoMenuItem[] {
  const items: GeckoMenuItem[] = [];
  const flags = info.flags || {};

  items.push({
    label: "Back",
    icon: "px-arrow-left",
    disabled: !info.canBack,
    action: () => actions.back(),
  });
  items.push({
    label: "Forward",
    icon: "px-arrow-right",
    disabled: !info.canForward,
    action: () => actions.forward(),
  });
  items.push({
    label: "Reload",
    icon: "px-reload",
    action: () => actions.reload(),
  });

  if (flags.link && info.linkUrl) {
    const url = info.linkUrl;
    pushSep(items);
    items.push({
      label: "Open Link",
      icon: "px-external-link",
      action: () => actions.navigate(url),
    });
    items.push({
      label: "Open Link in New Window",
      icon: "px-plus",
      action: () => actions.newWindow(url),
    });
    items.push({
      label: "Copy Link",
      icon: "px-link",
      action: () => actions.copyText(url),
    });
    items.push({
      label: "Save Link As…",
      icon: "px-save",
      action: () => actions.saveUrl(url),
    });
  }

  if (flags.image && info.imageUrl) {
    const url = info.imageUrl;
    pushSep(items);
    items.push({
      label: "Open Image in New Window",
      icon: "px-image",
      action: () => actions.newWindow(url),
    });
    items.push({
      label: "Copy Image URL",
      icon: "px-link",
      action: () => actions.copyText(url),
    });
    items.push({
      label: "Save Image As…",
      icon: "px-save",
      action: () => actions.saveUrl(url),
    });
  }

  if (flags.media && info.mediaUrl) {
    const url = info.mediaUrl;
    pushSep(items);
    items.push({
      label: "Open Media in New Window",
      icon: "px-external-link",
      action: () => actions.newWindow(url),
    });
    items.push({
      label: "Copy Media URL",
      icon: "px-link",
      action: () => actions.copyText(url),
    });
    items.push({
      label: "Save Media As…",
      icon: "px-save",
      action: () => actions.saveUrl(url),
    });
  }

  if (flags.editable) {
    pushSep(items);
    items.push({
      label: "Cut",
      icon: "px-scissors",
      action: () => actions.cut(),
    });
    items.push({
      label: "Copy",
      icon: "px-copy",
      disabled: !info.selectionText,
      action: () => {
        if (info.selectionText) actions.copyText(info.selectionText);
      },
    });
    items.push({
      label: "Paste",
      action: () => actions.paste(),
    });
    items.push({
      label: "Select All",
      icon: "px-section-copy",
      action: () => actions.selectAll(),
    });
  } else {
    pushSep(items);
    const sel = (info.selectionText || "").trim();
    items.push({
      label: "Copy",
      icon: "px-copy",
      disabled: !sel && !flags.selection,
      action: () => {
        if (sel) actions.copyText(sel);
      },
    });
    items.push({
      label: "Select All",
      icon: "px-section-copy",
      action: () => actions.selectAll(),
    });
  }

  if (info.pageUrl) {
    pushSep(items);
    items.push({
      label: "Save Page As…",
      icon: "px-save",
      action: () => actions.saveUrl(info.pageUrl, { document: true }),
    });
  }

  return trimSeps(items);
}

/** Open the Yore context menu at an already converted viewport point. */
export function showContextMenuAt(
  info: GeckoContextMenuInfo,
  actions: GeckoChromeActions,
  point: { x: number; y: number },
  environment: UiEnvironment = desktopEnvironment(),
): void {
  const items = contextMenuItems(info, actions);
  dbg("contextmenu", {
    flags: info.flags,
    pageUrl: info.pageUrl,
    linkUrl: info.linkUrl,
    imageUrl: info.imageUrl,
    x: point.x,
    y: point.y,
    labels: items.map((i) => (i.separator ? "|" : i.label)),
  });
  void Promise.all([import("../../gui/menu.ts"), import("../../gui/toolkit.ts")]).then(
    ([{ openContextMenu }, { Menu }]) => {
      const menu = new Menu().replaceItems(
        items.map((item) =>
          item.separator
            ? new Menu().separator()
            : new Menu(item.label ?? "")
                .icon(item.icon ?? null)
                .enabled(!item.disabled)
                .onClick(() => item.action?.()),
        ),
      );
      openContextMenu(point.x, point.y, menu, environment);
    },
  );
}

// ── Popup pixel protocol (Phase 2; bun-tested now so the decoder is frozen) ──
//
// g_cmd->result layout (little-endian), one allocation, freed next command:
//   u32 count
//   repeat count:
//     i32 id, x, y, w, h
//     u32 byteLength          // w*h*4, BGRA
//     u8  pixels[byteLength]
//     pad to 4-byte alignment
// count==0 (or empty buffer) = all popups closed.

export interface GeckoPopup {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Owned copy of BGRA pixels (w*h*4). Never a HEAP view. */
  pixels: Uint8Array;
}

export function decodePopupProtocol(buf: ArrayBuffer | Uint8Array | null): GeckoPopup[] {
  if (!buf) return [];
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < 4) return [];
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const count = view.getUint32(0, true);
  if (count === 0) return [];
  const out: GeckoPopup[] = [];
  let off = 4;
  for (let i = 0; i < count; i++) {
    if (off + 24 > u8.byteLength) break;
    const id = view.getInt32(off, true);
    const x = view.getInt32(off + 4, true);
    const y = view.getInt32(off + 8, true);
    const w = view.getInt32(off + 12, true);
    const h = view.getInt32(off + 16, true);
    const len = view.getUint32(off + 20, true);
    off += 24;
    if (off + len > u8.byteLength) break;
    const pixels = new Uint8Array(len);
    pixels.set(u8.subarray(off, off + len));
    off += len;
    const pad = (4 - (len % 4)) % 4;
    off += pad;
    out.push({ id, x, y, w, h, pixels });
  }
  return out;
}

/** Encode the protocol (tests + a future C++-side fixture). */
export function encodePopupProtocol(popups: GeckoPopup[]): Uint8Array {
  let size = 4;
  for (const p of popups) {
    const len = p.pixels.byteLength;
    const pad = (4 - (len % 4)) % 4;
    size += 24 + len + pad;
  }
  const buf = new Uint8Array(size);
  const view = new DataView(buf.buffer);
  view.setUint32(0, popups.length, true);
  let off = 4;
  for (const p of popups) {
    view.setInt32(off, p.id, true);
    view.setInt32(off + 4, p.x, true);
    view.setInt32(off + 8, p.y, true);
    view.setInt32(off + 12, p.w, true);
    view.setInt32(off + 16, p.h, true);
    view.setUint32(off + 20, p.pixels.byteLength, true);
    off += 24;
    buf.set(p.pixels, off);
    off += p.pixels.byteLength;
    const pad = (4 - (p.pixels.byteLength % 4)) % 4;
    off += pad;
  }
  return buf;
}

// ── Prompts (nsIPrompt → Yore dialogs) ──

export type GeckoPromptKind = "alert" | "confirm" | "prompt" | "confirmEx" | "userPass";

export interface GeckoPromptReq {
  kind: GeckoPromptKind;
  title?: string;
  message?: string;
  defaultValue?: string;
  flags?: number;
  button0?: string;
  button1?: string;
  button2?: string;
  user?: string;
  pass?: string;
}

export interface GeckoPromptReply {
  ok: boolean;
  value?: string;
  button?: number;
  user?: string;
  pass?: string;
}

const TITLE_OK = 1,
  TITLE_CANCEL = 2,
  TITLE_YES = 3,
  TITLE_NO = 4,
  TITLE_SAVE = 5,
  TITLE_DONT_SAVE = 6,
  TITLE_REVERT = 7,
  TITLE_IS_STRING = 127;

function titleCode(code: number, custom?: string): string | null {
  switch (code & 255) {
    case 0:
      return null;
    case TITLE_OK:
      return "OK";
    case TITLE_CANCEL:
      return "Cancel";
    case TITLE_YES:
      return "Yes";
    case TITLE_NO:
      return "No";
    case TITLE_SAVE:
      return "Save";
    case TITLE_DONT_SAVE:
      return "Don't Save";
    case TITLE_REVERT:
      return "Revert";
    case TITLE_IS_STRING:
      return custom || "OK";
    default:
      return null;
  }
}

/** Decode nsIPrompt ConfirmEx buttonFlags into Yore extraButtons labels. */
export function confirmExButtons(
  flags: number,
  button0?: string,
  button1?: string,
  button2?: string,
): { okLabel: string; cancelLabel: string | null; extra: string[] } {
  const t0 = titleCode(flags, button0) || "OK";
  const t1 = titleCode(flags >> 8, button1);
  const t2 = titleCode(flags >> 16, button2);
  const labels = [t0, t1, t2].filter((x): x is string => !!x);
  return {
    okLabel: labels[0] || "OK",
    cancelLabel: labels.length > 1 ? requiredItem(labels, labels.length - 1) : null,
    extra: labels.length > 2 ? labels.slice(1, -1) : [],
  };
}

/** Show a Yore dialog for an nsIPrompt request. Dynamic-imports dialog.ts. */
export async function handlePrompt(
  req: GeckoPromptReq,
  parent?: Window | null,
  signal?: AbortSignal,
): Promise<GeckoPromptReply> {
  if (signal?.aborted) return { ok: false };
  dbg("prompt", req.kind, req.title, req.message);
  const [{ alertDialog, confirmDialog, promptDialog }, { customDialog }, tk] = await Promise.all([
    import("../../system/dialog.ts"),
    import("../../system/dialog.ts"),
    import("../../gui/toolkit.ts"),
  ]);
  if (signal?.aborted) return { ok: false };
  const title = req.title || undefined;
  const message = req.message || "";
  switch (req.kind) {
    case "alert":
      await alertDialog(message, { title, parent, signal });
      return { ok: true };
    case "confirm": {
      const ok = await confirmDialog(message, { title, parent, signal });
      return { ok };
    }
    case "prompt": {
      const value = await promptDialog(message, {
        title,
        defaultValue: req.defaultValue,
        trim: false,
        parent,
        signal,
      });
      return { ok: value != null, value: value ?? "" };
    }
    case "confirmEx": {
      const btns = confirmExButtons(req.flags || 0, req.button0, req.button1, req.button2);
      const body = new tk.Text().text(message);
      const extra = btns.extra.map((label, i) => ({ label, value: i + 1 }));
      const result = await customDialog({
        title,
        body,
        okLabel: btns.okLabel,
        cancelLabel: btns.cancelLabel || undefined,
        extraButtons: extra,
        parent,
        signal,
      }).result();
      if (result === true) return { ok: true, button: 0 };
      if (result === false || result == null) return { ok: false, button: extra.length + 1 };
      return { ok: true, button: Number(result) };
    }
    case "userPass": {
      const user = new tk.Input({ bare: true }).flat().w("100%");
      const pass = new tk.Input({ bare: true }).flat().w("100%");
      pass.type("password");
      if (req.user) user.value(req.user);
      const body = new tk.Box().child(new tk.Text().text(message)).child(user).child(pass);
      const ok = await customDialog({
        title: title || "Authentication",
        body,
        parent,
        signal,
      }).result();
      if (!ok) return { ok: false };
      return { ok: true, user: user.getValue(), pass: pass.getValue() };
    }
    default:
      return { ok: false };
  }
}
