// Canned proactive tips — Clippy-style prompts with multiple-choice actions.
// The model path emits the same TipPresentation shape.

import {
  minutesUntilEra,
  type AwarenessSnapshot,
} from "../../../sdk/system/awareness/internal/awareness-state.ts";
import { MODEL_DOC_MIN_CHARS } from "./proactive-context.ts";

export type ProactiveMode = "off" | "tray" | "tips";

/** What happens when the user clicks a choice link. */
export type TipChoiceAction =
  | { kind: "dismiss" }
  | { kind: "dismiss_forever" }
  | { kind: "open_app"; app: string }
  | { kind: "open_network_status" }
  /** Load the model / wake Butler (cold-start tip). */
  | { kind: "wake" }
  /** Start a normal Butler chat turn (tools on) with this user prompt. */
  | { kind: "help"; prompt: string };

export type TipChoice = {
  id: string;
  label: string;
  action: TipChoiceAction;
};

export type TipPresentation = {
  id: string;
  /** Observation / question shown above the choices (Clippy balloon prompt). */
  text: string;
  animation?: string;
  speak?: boolean;
  choices: TipChoice[];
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
    idleMs: 3_000,
    cooldownMs: 30 * 60_000,
    match: (ctx) => {
      const next = ctx.calendar.nextEvent;
      if (!next) return null;
      const mins = minutesUntilEra(next.dtStart);
      if (mins < 0 || mins > 15) return null;
      const when = mins <= 1 ? "about to start" : `in ${mins} minutes`;
      return {
        id: "meeting-soon",
        text: `It looks like "${next.title}" is ${when}. Would you like help?`,
        animation: "GetAttention",
        speak: true,
        choices: [
          {
            id: "open-cal",
            label: "Open Calendar",
            action: { kind: "open_app", app: "calendar" },
          },
          {
            id: "no-help",
            label: "Just keep working",
            action: { kind: "dismiss" },
          },
        ],
      };
    },
  },
  {
    id: "offline-networked",
    idleMs: 4_000,
    cooldownMs: 20 * 60_000,
    once: true,
    match: (ctx) => {
      if (ctx.network === "online") return null;
      const app = ctx.focus?.appId;
      if (!app || !NETWORKED_APPS.has(app)) return null;
      return {
        id: "offline-networked",
        text: "It looks like you're offline. Would you like to dial up?",
        animation: "Suggest",
        speak: true,
        choices: [
          {
            id: "dial",
            label: "Open Network Status",
            action: { kind: "open_network_status" },
          },
          {
            id: "no-dial",
            label: "Keep working offline",
            action: { kind: "dismiss" },
          },
        ],
      };
    },
  },
  {
    id: "doc-getting-started",
    idleMs: 4_000,
    cooldownMs: 12 * 60_000,
    match: (ctx) => {
      const doc = ctx.document;
      if (!doc || ctx.focus?.appId !== doc.appId) return null;
      if (doc.appId !== "text" && doc.appId !== "page") return null;
      const n = (doc.text || "").trim().length;
      if (n >= MODEL_DOC_MIN_CHARS) return null;
      const label = doc.appId === "page" ? "Page" : "Text";
      return {
        id: "doc-getting-started",
        text:
          n === 0
            ? `It looks like you have a blank ${label} page. Would you like help?`
            : `It looks like you're just getting started in ${label}. Would you like help?`,
        animation: "Suggest",
        speak: true,
        choices: [
          {
            id: "help-start",
            label: "Get help getting started",
            action: {
              kind: "help",
              prompt:
                "I'm staring at a mostly blank document. Suggest a short outline or opening lines I can use, then offer to write them into the document with tools if I want.",
            },
          },
          {
            id: "no-help",
            label: "Just type without help",
            action: { kind: "dismiss" },
          },
        ],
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
