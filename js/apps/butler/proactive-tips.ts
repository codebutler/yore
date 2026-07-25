// Canned proactive tips — deterministic matchers over an AwarenessSnapshot.
// The model path (proactive-context / proactive.ts) handles content-aware
// suggestions; these cover high-signal system moments that should work even
// when the LLM is cold.

import { minutesUntilEra, type AwarenessSnapshot } from "../../awareness-state.ts";

export type ProactiveMode = "off" | "tray" | "tips";

export type TipAction =
  | { kind: "open_app"; app: string }
  | { kind: "open_network_status" }
  | { kind: "none" };

export type TipPresentation = {
  id: string;
  text: string;
  animation?: string;
  action: TipAction;
  /** Speak the tip when mode is tips + voice; otherwise think/text only. */
  speak?: boolean;
};

export type CannedTip = {
  id: string;
  /** Minimum idle ms before this tip may fire. */
  idleMs: number;
  cooldownMs: number;
  once?: boolean;
  match: (ctx: AwarenessSnapshot) => TipPresentation | null;
};

const NETWORKED_APPS = new Set(["mail", "buzz", "chirp", "beacon", "cards", "surf"]);

export const CANNED_TIPS: CannedTip[] = [
  {
    id: "meeting-soon",
    idleMs: 8_000,
    cooldownMs: 30 * 60_000,
    match: (ctx) => {
      const next = ctx.calendar.nextEvent;
      if (!next) return null;
      const mins = minutesUntilEra(next.dtStart);
      if (mins < 0 || mins > 15) return null;
      const when = mins <= 1 ? "about to start" : `in ${mins} minutes`;
      return {
        id: "meeting-soon",
        text: `Looks like "${next.title}" is ${when}. Want me to open Calendar?`,
        animation: "GetAttention",
        action: { kind: "open_app", app: "calendar" },
        speak: true,
      };
    },
  },
  {
    id: "offline-networked",
    idleMs: 12_000,
    cooldownMs: 20 * 60_000,
    once: true,
    match: (ctx) => {
      if (ctx.network === "online") return null;
      const app = ctx.focus?.appId;
      if (!app || !NETWORKED_APPS.has(app)) return null;
      return {
        id: "offline-networked",
        text: "You're offline — want me to open Network Status so we can dial up?",
        animation: "Suggest",
        action: { kind: "open_network_status" },
        speak: true,
      };
    },
  },
];

/** First matching canned tip, or null. */
export function matchCannedTip(ctx: AwarenessSnapshot): TipPresentation | null {
  for (const tip of CANNED_TIPS) {
    if (ctx.idleMs < tip.idleMs) continue;
    const hit = tip.match(ctx);
    if (hit) return hit;
  }
  return null;
}
