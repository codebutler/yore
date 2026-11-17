// Proactive tip engine for Butler. Subscribes to yore.awareness, runs a cheap
// gate, then either fires a canned tip or (when the model is warm + a focused
// document looks tip-worthy) a short constrained completion.
//
// DOM-free: all presentation / openApp / tray / LLM calls go through deps
// injected by index.ts.

import { awarenessProp, type AwarenessSnapshot } from "../../sdk/system/awareness.ts";
import {
  buildProactiveSystemPrompt,
  buildProactiveUserContent,
  shouldAskModel,
} from "./proactive-context.ts";
import { parseProactiveReply } from "./proactive-parse.ts";
import {
  CANNED_TIPS,
  matchCannedTip,
  type ProactiveMode,
  type TipPresentation,
} from "./proactive-tips.ts";

const GLOBAL_COOLDOWN_MS = 8 * 60_000;
const MODEL_BUDGET_PER_HOUR = 6;
/** After we actually showed a model tip. */
const MODEL_COOLDOWN_MS = 10 * 60_000;
/** After the model said silent — short, so a later edit can ask again. */
const MODEL_SILENT_COOLDOWN_MS = 45_000;

export type ProactiveDeps = {
  getMode: () => ProactiveMode;
  isDismissed: (id: string) => boolean;
  dismiss: (id: string, forever: boolean) => void;
  isBusy: () => boolean;
  isModelLoaded: () => boolean;
  /** Run a short non-tool completion; return assistant text. */
  complete: (system: string, user: string) => Promise<string>;
  present: (tip: TipPresentation, mode: ProactiveMode) => Promise<void>;
  dbg: (...args: unknown[]) => void;
};

export type ProactiveHandle = {
  /** Force an evaluate pass (tests / debug). */
  tick: () => void;
  /** User dismissed; forever=true → persist don't-show-again. */
  dismissPending: (forever?: boolean) => void;
  /** Clear pending after a choice was taken (without marking dismissed). */
  clearPending: () => void;
  dispose: () => void;
  /** Last presented tip (balloon still up). */
  pending: () => TipPresentation | null;
};

type GateReason =
  | "ok"
  | "off"
  | "busy"
  | "screensaver"
  | "gaming"
  | "modal"
  | "cooldown"
  | "idle"
  | "dismissed";

export function gateReason(
  ctx: AwarenessSnapshot,
  opts: {
    mode: ProactiveMode;
    busy: boolean;
    lastFireAt: number;
    now?: number;
  },
): GateReason {
  if (opts.mode === "off") return "off";
  if (opts.busy) return "busy";
  if (ctx.screensaver) return "screensaver";
  if (ctx.activity.game) return "gaming";
  if (ctx.modalOpen) return "modal";
  const now = opts.now ?? Date.now();
  if (now - opts.lastFireAt < GLOBAL_COOLDOWN_MS) return "cooldown";
  if (ctx.idleMs < 3_000) return "idle";
  return "ok";
}

export function installProactive(deps: ProactiveDeps): ProactiveHandle {
  let lastFireAt = 0;
  let pending: TipPresentation | null = null;
  let inFlight = false;
  let disposed = false;
  const tipLastFire = new Map<string, number>();
  /** Cooldown length last applied per tip id (so silent can be shorter). */
  const tipCooldownFor = new Map<string, number>();
  const modelCalls: number[] = [];

  let lastGateLog = "";
  const unsub = awarenessProp.on((ctx: AwarenessSnapshot) => {
    void evaluate(ctx);
  });

  // Periodic nudge so idleMs buckets still trigger when awareness only
  // patches idleMs (same reference equality on other fields).
  const interval = setInterval(() => {
    if (!disposed) void evaluate(awarenessProp.get());
  }, 2_000);

  function recordModelCall(at: number): boolean {
    const cutoff = at - 60 * 60_000;
    while (modelCalls.length) {
      const oldest = modelCalls[0];
      if (oldest === undefined || oldest >= cutoff) break;
      modelCalls.shift();
    }
    if (modelCalls.length >= MODEL_BUDGET_PER_HOUR) return false;
    modelCalls.push(at);
    return true;
  }

  function tipCooldownMs(id: string): number {
    const configured = tipCooldownFor.get(id);
    if (configured !== undefined) return configured;
    const canned = CANNED_TIPS.find((t) => t.id === id);
    if (id === "model-doc-suggest") return MODEL_COOLDOWN_MS;
    return canned?.cooldownMs ?? GLOBAL_COOLDOWN_MS;
  }

  function tipCooldownOk(id: string, at: number): boolean {
    const last = tipLastFire.get(id) ?? 0;
    return at - last >= tipCooldownMs(id);
  }

  function tipCooldownRemaining(id: string, at: number): number {
    const last = tipLastFire.get(id) ?? 0;
    return Math.max(0, tipCooldownMs(id) - (at - last));
  }

  async function evaluate(ctx: AwarenessSnapshot): Promise<void> {
    if (disposed || inFlight || pending) return;
    const mode = deps.getMode();
    const reason = gateReason(ctx, {
      mode,
      busy: deps.isBusy(),
      lastFireAt,
    });
    if (reason !== "ok") {
      // Deduplicate the idle/cooldown spam so the console is readable.
      const sig = `${reason}:${mode}:${String(Math.floor(ctx.idleMs / 1000))}`;
      if (sig !== lastGateLog) {
        lastGateLog = sig;
        deps.dbg("gate", reason, {
          idleMs: ctx.idleMs,
          mode,
          focus: ctx.focus?.appId ?? null,
          doc: ctx.document?.appId ?? null,
          model: deps.isModelLoaded(),
        });
      }
      return;
    }
    lastGateLog = "ok";

    // Prefer canned tips (cheap, reliable) before spending a model turn.
    const canned = matchCannedTip(ctx);
    if (canned && !deps.isDismissed(canned.id) && tipCooldownOk(canned.id, Date.now())) {
      await fire(canned, mode);
      return;
    }

    // Meaty doc + tips on, but model still cold → visible nudge (don't wait
    // silently on WebLLM download).
    if (
      mode === "tips" &&
      shouldAskModel(ctx) &&
      !deps.isModelLoaded() &&
      !deps.isDismissed("doc-model-cold") &&
      tipCooldownOk("doc-model-cold", Date.now())
    ) {
      await fire(
        {
          id: "doc-model-cold",
          text: "It looks like you're writing something. Wake me up if you'd like help.",
          animation: "GetAttention",
          speak: true,
          choices: [
            {
              id: "wake",
              label: "Wake up B.U.T.L.E.R.",
              action: { kind: "wake" },
            },
            {
              id: "no",
              label: "Just keep writing",
              action: { kind: "dismiss" },
            },
          ],
        },
        mode,
      );
      return;
    }

    const at = Date.now();
    const ask = shouldAskModel(ctx);
    const loaded = deps.isModelLoaded();
    const dismissed = deps.isDismissed("model-doc-suggest");
    const coolLeft = tipCooldownRemaining("model-doc-suggest", at);
    const wantModel = mode === "tips" && loaded && ask && !dismissed && coolLeft === 0;

    if (wantModel) {
      if (!recordModelCall(at)) {
        deps.dbg("gate", "ok-no-tip", { why: "model-budget", idleMs: ctx.idleMs });
        return;
      }
      inFlight = true;
      try {
        deps.dbg("model-turn", { app: ctx.document?.appId, chars: ctx.document?.text.length });
        const raw = await deps.complete(
          buildProactiveSystemPrompt(),
          buildProactiveUserContent(ctx),
        );
        const parsed = parseProactiveReply(raw);
        if (parsed.kind === "tip") {
          tipCooldownFor.set("model-doc-suggest", MODEL_COOLDOWN_MS);
          await fire(parsed.tip, mode);
        } else {
          deps.dbg("model-result", parsed.kind === "silent" ? "silent" : parsed.reason);
          // Short cooldown only — a later edit should be allowed to ask again.
          tipLastFire.set("model-doc-suggest", Date.now());
          tipCooldownFor.set("model-doc-suggest", MODEL_SILENT_COOLDOWN_MS);
        }
      } catch (e) {
        deps.dbg("model-error", e);
      } finally {
        inFlight = false;
      }
      return;
    }

    const why = !ask
      ? ctx.idleMs < 3_000
        ? "shouldAsk-idle"
        : "shouldAsk-other"
      : !loaded
        ? "model-cold"
        : dismissed
          ? "dismissed"
          : coolLeft > 0
            ? "model-cooldown"
            : "no-match";
    const noTipSig = `ok-no-tip:${why}:${String(coolLeft)}:${String(ctx.document?.text.trim().length)}`;
    if (noTipSig !== lastGateLog) {
      lastGateLog = noTipSig;
      deps.dbg("gate", "ok-no-tip", {
        why,
        idleMs: ctx.idleMs,
        mode,
        focus: ctx.focus?.appId ?? null,
        docApp: ctx.document?.appId ?? null,
        docChars: ctx.document?.text.trim().length ?? 0,
        model: loaded,
        shouldAsk: ask,
        cooldownMs: coolLeft,
      });
    }
  }

  async function fire(tip: TipPresentation, mode: ProactiveMode): Promise<void> {
    if (disposed) return;
    const at = Date.now();
    lastFireAt = at;
    tipLastFire.set(tip.id, at);
    if (!tipCooldownFor.has(tip.id)) {
      const canned = CANNED_TIPS.find((t) => t.id === tip.id);
      tipCooldownFor.set(tip.id, canned?.cooldownMs ?? MODEL_COOLDOWN_MS);
    }
    pending = tip;
    deps.dbg("fire", tip.id, tip.text);
    try {
      await deps.present(tip, mode);
    } catch (e) {
      deps.dbg("present-error", e);
    }
  }

  return {
    tick: () => void evaluate(awarenessProp.get()),
    dismissPending: (forever = false) => {
      const tip = pending;
      pending = null;
      if (!tip) return;
      deps.dismiss(tip.id, forever);
      deps.dbg("dismiss", tip.id, { forever });
    },
    clearPending: () => {
      pending = null;
    },
    dispose: () => {
      disposed = true;
      pending = null;
      unsub();
      clearInterval(interval);
    },
    pending: () => pending,
  };
}
