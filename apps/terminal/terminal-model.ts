// terminal-model.ts — pure, browser-free helpers for the Terminal app: the
// session-provider taxonomy, the persisted new-tab defaults parser, and the
// small tab-chrome derivations (glyph). No DOM, no signals, no
// session/renderer imports — safe to `bun test` and to import from anywhere.
// Session openers and semantic terminal widgets live in terminal-window.ts;
// vendor realization is private to the platform.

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

// The user's own shell on this computer, where there is one. It is then the
// only kind: the shells below stand in for it in a browser.
const SYSTEM_SHELL: ProviderMeta = { id: "system", label: "Shell", menu: true, cwd: true };

// Everything a tab's "shell" can be in a browser. `ash` (Yore Shell) is the default; `linux`
// boots the Linux kernel console on demand; `remote` opens a peer's ash over P2P
// (shell-server). Mirrors the classic PROVIDERS table.
export const PROVIDER_META: ProviderMeta[] = [
  { id: "ash", label: "Yore Shell", menu: true, cwd: true },
  { id: "linux", label: "Linux", menu: true, cwd: false },
  { id: "remote", label: "Remote…", menu: true, cwd: false },
];

export const DEFAULTS_KEY = "yore.term.defaults";

export interface TabDefaults {
  shell: string;
}

/** The kinds of shell a tab may be, the default first. `system`: this
 *  computer has a shell of the user's. */
export function shellProviders(system: boolean): readonly ProviderMeta[] {
  return system ? [SYSTEM_SHELL] : PROVIDER_META;
}

export function providerById(id: string): ProviderMeta | undefined {
  return [SYSTEM_SHELL, ...PROVIDER_META].find((p) => p.id === id);
}

export function isProvider(id: unknown): id is string {
  return PROVIDER_META.some((p) => p.id === id);
}

/** Parse the persisted new-tab defaults JSON, clamping to known values.
 *  Yore Shell (ash) is the fallback. Pure — the caller reads the raw
 *  localStorage string and hands it in. */
export function parseTabDefaults(raw: string | null): TabDefaults {
  try {
    const d: unknown = JSON.parse(raw || "{}");
    const candidate = d !== null && typeof d === "object" && "shell" in d ? d.shell : undefined;
    // `remote` needs a peer pubkey — never a persisted default.
    const shell = candidate === "remote" || !isProvider(candidate) ? "ash" : candidate;
    return {
      shell,
    };
  } catch {
    return { shell: "ash" };
  }
}

/** The bare pixelarticons glyph name for a tab's shell (Icon prepends `px-`). */
export function tabGlyph(shell: string): string {
  if (shell === "linux") return "linux";
  if (shell === "remote") return "modem";
  return "terminal";
}
