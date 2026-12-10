import type { GeckoScopes } from "../../../sdk/lib/gecko/internal/protocol.ts";

/** Test-only view of the exact gecko-session worker transport, retaining unknown
 * engine results until their consuming probe validates the serialized payload. */
export interface GeckoProbeEngine {
  cmd: boolean;
  destroyed: boolean;
  displayPaced: boolean;
  presents: number;
  resizes: number;
  pickers: Set<number>;
  worker: Worker;
  canvas: HTMLCanvasElement | null;
  opts: { env: Record<string, string> };
  scopes: GeckoScopes["scopes"];
  evalChrome(js: string): Promise<string>;
  load(url: string): Promise<unknown>;
  resize(width: number, height: number): Promise<unknown>;
  save(url: string, options: unknown): Promise<unknown>;
  setTheme(theme: unknown): Promise<unknown>;
}

/** Node-side driver contract; serialized guest results stay unknown at entry. */
export interface GeckoThemeContext {
  evaluate: (source: string) => unknown;
  guest: (source: string) => unknown;
  guestPredicate: (source: string) => string;
  until: (source: string, timeout?: number) => Promise<unknown>;
  command: (args: string[], input?: string) => string;
  check: (name: string, condition: unknown, detail?: unknown) => void;
  clickGuest: (selector: string, button?: string) => void;
  fillHostTextbox: (value: string, name?: string) => void;
  waitForSurface: () => Promise<void>;
  out: string;
  scenario: string;
  baseline?: boolean;
}
