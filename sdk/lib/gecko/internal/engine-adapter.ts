// Worker-side adapter between Yore's Gecko session protocol and a vendored
// `gecko.js` instance (supporting both `codebutler/firefox-wasm#33` HiDPI DPR +
// inline `OP_IME` and older 1x / `OP_KEY`-only vendored `gecko.mjs` builds).
import type { GeckoWorkerHost } from "../../../platform/vendors/gecko-worker-host.ts";
import { clampGeckoDpr, GECKO_DPR_DEFAULT } from "./dpr.ts";
import { normalizeGeckoImeState } from "./ime-input.ts";
import type {
  GeckoCapabilities,
  GeckoImeMessage,
  GeckoImeState,
  GeckoImeUpdateOptions,
} from "./protocol.ts";

/** The gecko.js surface the worker drives (plain JS bundle). */
export interface GeckoEngineInstance {
  init(): Promise<void>;
  load(url: string): Promise<void>;
  resize(width: number, height: number, dpr?: number): Promise<void>;
  setDevicePixelRatio?(dpr: number): Promise<void>;
  imeStart?(): Promise<void>;
  imeUpdate?(text: string, options?: GeckoImeUpdateOptions): Promise<void>;
  imeCommit?(text?: string): Promise<void>;
  imeCommitAsIs?(): Promise<void>;
  imeCancel?(): Promise<void>;
  queryImeState?(): Promise<GeckoImeState | null>;
  destroy(): void;
  evalChrome(js: string): Promise<string>;
  save(url: string, options?: { document?: boolean }): Promise<void>;
  setTheme?(theme: unknown): Promise<void>;
  /** Optional embedder diagnostics; reads shared state without an engine command. */
  diagnostics?(): Record<string, number | null> | null;
  /** Where `setTheme`'s assets are served; absent on older engines. */
  readonly themeAssetBase?: unknown;
  readonly firstPaint?: Promise<void>;
}

/** Feature-detect DPR and inline `OP_IME` support on a loaded Gecko instance. */
export function detectGeckoCapabilities(
  engine: Pick<GeckoEngineInstance, "setDevicePixelRatio" | "imeStart" | "imeUpdate" | "imeCommit">,
): GeckoCapabilities {
  return {
    dpr: typeof engine.setDevicePixelRatio === "function",
    ime:
      typeof engine.imeStart === "function" &&
      typeof engine.imeUpdate === "function" &&
      typeof engine.imeCommit === "function",
  };
}

export interface GeckoEngineAdapter {
  readonly capabilities: GeckoCapabilities;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly dpr: number;
  resize(logicalWidth: number, logicalHeight: number, dpr?: number): Promise<void>;
  setDevicePixelRatio(dpr: number): Promise<void>;
  dispatchIme(message: GeckoImeMessage): Promise<void>;
  queryImeState(): Promise<GeckoImeState | null>;
}

export function createGeckoEngineAdapter(
  engine: GeckoEngineInstance,
  host: Pick<GeckoWorkerHost, "dispatchInput" | "setLogicalSize">,
  initial: { readonly width: number; readonly height: number; readonly dpr?: number },
): GeckoEngineAdapter {
  const capabilities = detectGeckoCapabilities(engine);
  let logicalWidth = Math.max(1, Math.round(initial.width));
  let logicalHeight = Math.max(1, Math.round(initial.height));
  let dpr = capabilities.dpr ? clampGeckoDpr(initial.dpr) : GECKO_DPR_DEFAULT;

  host.setLogicalSize(logicalWidth, logicalHeight);

  return {
    capabilities,
    get logicalWidth() {
      return logicalWidth;
    },
    get logicalHeight() {
      return logicalHeight;
    },
    get dpr() {
      return dpr;
    },
    async resize(rawWidth, rawHeight, rawDpr) {
      logicalWidth = Math.max(1, Math.round(rawWidth));
      logicalHeight = Math.max(1, Math.round(rawHeight));
      host.setLogicalSize(logicalWidth, logicalHeight);
      if (capabilities.dpr) {
        if (rawDpr !== undefined) dpr = clampGeckoDpr(rawDpr);
        await engine.resize(logicalWidth, logicalHeight, dpr);
        return;
      }
      dpr = GECKO_DPR_DEFAULT;
      await engine.resize(logicalWidth, logicalHeight);
    },
    async setDevicePixelRatio(rawDpr) {
      if (!capabilities.dpr || typeof engine.setDevicePixelRatio !== "function") return;
      const nextDpr = clampGeckoDpr(rawDpr);
      dpr = nextDpr;
      await engine.setDevicePixelRatio(nextDpr);
    },
    async dispatchIme(message) {
      if (capabilities.ime) {
        switch (message.action) {
          case "start":
            await engine.imeStart?.();
            return;
          case "update":
            await engine.imeUpdate?.(message.text, message.options);
            return;
          case "commit":
            if (message.text === undefined) {
              if (typeof engine.imeCommitAsIs === "function") await engine.imeCommitAsIs();
              else await engine.imeCommit?.();
            } else {
              await engine.imeCommit?.(message.text);
            }
            return;
          case "commit-as-is":
            if (typeof engine.imeCommitAsIs === "function") await engine.imeCommitAsIs();
            else await engine.imeCommit?.();
            return;
          case "cancel":
            await engine.imeCancel?.();
            return;
        }
      }
      // Legacy fallback for vendored gecko.mjs builds without OP_IME:
      // deliver committed text through the OP_KEY bridge; preedit/cancel are no-ops.
      if (message.action === "commit" && message.text) {
        host.dispatchInput({ ev: "text", text: message.text });
      }
    },
    async queryImeState() {
      if (typeof engine.queryImeState !== "function") return null;
      return normalizeGeckoImeState(await engine.queryImeState());
    },
  };
}
