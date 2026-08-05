// terminal-model.ts — pure, browser-free helpers for the Terminal app: the
// session-provider taxonomy, the persisted new-tab defaults parser, and the
// small tab-chrome derivations (glyph, renderer label). No DOM, no signals, no
// session/renderer imports — safe to `bun test` and to import from anywhere.
// The actual session openers + renderers live in terminal-window.ts (the DOM
// driver); this file is only the metadata + pure logic.

export interface ProviderMeta {
  /** Provider id, also the tab's `shell` field. */
  id: string;
  /** Human label in the "+" new-tab / defaults menus + the tab tooltip. */
  label: string;
  /** Listed in the "+" left-click new-tab menu (user-facing taxonomy). */
  menu: boolean;
  /** Accepts + reports a starting cwd (OSC 7) — a new tab inherits it. */
  cwd: boolean;
}

// Everything a tab's "shell" can be. `ash` (Yore Shell) is the default; `js` is
// the legacy JS shell (reachable only via the defaults menu); `linux` boots the
// Linux kernel console on demand; `remote` opens a peer's ash over P2P
// (shell-server). Mirrors the classic PROVIDERS table.
export const PROVIDER_META: ProviderMeta[] = [
  { id: "ash", label: "Yore Shell", menu: true, cwd: true },
  { id: "js", label: "JS shell (legacy)", menu: false, cwd: true },
  { id: "linux", label: "Linux", menu: true, cwd: false },
  { id: "remote", label: "Remote…", menu: true, cwd: false },
];

export const DEFAULTS_KEY = "yore.term.defaults";

export type RendererKind = "ghostty" | "xterm";

export interface TabDefaults {
  renderer: RendererKind;
  shell: string;
}

export function providerById(id: string): ProviderMeta | undefined {
  return PROVIDER_META.find((p) => p.id === id);
}

export function isProvider(id: string | undefined | null): boolean {
  return PROVIDER_META.some((p) => p.id === id);
}

/** Parse the persisted new-tab defaults JSON, clamping to known values.
 *  Ghostty + Yore Shell (ash) are the fallbacks. Pure — the caller reads the raw
 *  localStorage string and hands it in. */
export function parseTabDefaults(raw: string | null): TabDefaults {
  try {
    const d = JSON.parse(raw || "{}");
    // `remote` needs a peer pubkey — never a persisted default.
    const shell = d.shell === "remote" || !isProvider(d.shell) ? "ash" : d.shell;
    return {
      renderer: d.renderer === "xterm" ? "xterm" : "ghostty",
      shell,
    };
  } catch {
    return { renderer: "ghostty", shell: "ash" };
  }
}

/** The bare pixelarticons glyph name for a tab's shell (Icon prepends `px-`). */
export function tabGlyph(shell: string): string {
  if (shell === "linux") return "linux";
  if (shell === "remote") return "chart-network";
  return "terminal";
}

/** How a renderer kind reads in the tab tooltip. */
export function rendererLabel(kind: string): string {
  return kind === "ghostty" ? "Ghostty" : "xterm.js";
}
