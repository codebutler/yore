// Parse the model's proactive JSON reply into a tip or silent.

import type { TipAction, TipPresentation } from "./proactive-tips.ts";

export type ProactiveParse =
  | { kind: "silent" }
  | { kind: "tip"; tip: TipPresentation }
  | { kind: "invalid"; reason: string };

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Tolerate optional markdown fences the model sometimes emits.
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1].trim() : trimmed;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

export function parseProactiveReply(raw: string): ProactiveParse {
  const obj = extractJsonObject(raw) as {
    action?: string;
    text?: string;
    openApp?: string | null;
  } | null;
  if (!obj || typeof obj !== "object") return { kind: "invalid", reason: "not-json" };
  if (obj.action === "silent") return { kind: "silent" };
  if (obj.action !== "tip") return { kind: "invalid", reason: "bad-action" };
  const text = typeof obj.text === "string" ? obj.text.trim() : "";
  if (!text) return { kind: "invalid", reason: "empty-text" };
  const openApp =
    typeof obj.openApp === "string" && obj.openApp.trim() ? obj.openApp.trim() : null;
  const action: TipAction = openApp ? { kind: "open_app", app: openApp } : { kind: "none" };
  return {
    kind: "tip",
    tip: {
      id: "model-doc-suggest",
      text: text.slice(0, 200),
      animation: "Suggest",
      action,
      speak: true,
    },
  };
}
