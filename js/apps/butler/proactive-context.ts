// Build the short context pack + system prompt for a proactive model turn.

import { minutesUntilEra, type AwarenessSnapshot } from "../../awareness-state.ts";
import { now } from "../../time.ts";

export function buildProactiveSystemPrompt(): string {
  const date = now().toLocaleDateString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  return (
    `You are B.U.T.L.E.R., a friendly Office Assistant–style character inside pc, ` +
    `a retro early-2000s personal computer. Today is ${date}. ` +
    `You are offering ONE unsolicited tip about what the user is doing. ` +
    `Reply with ONLY a single JSON object, no markdown fences, no prose outside JSON. ` +
    `Schema: {"action":"silent"} OR ` +
    `{"action":"tip","text":"<one short sentence>","openApp":"<optional app id or null>"}. ` +
    `Use silent if nothing helpful comes to mind, the buffer is empty/trivial, or a tip would nag. ` +
    `Keep text under 140 characters. Era-appropriate tone, never mention being an AI or JSON.`
  );
}

export function buildProactiveUserContent(ctx: AwarenessSnapshot): string {
  const lines: string[] = [];
  lines.push(`idleMs: ${ctx.idleMs}`);
  lines.push(`network: ${ctx.network}`);
  if (ctx.focus) lines.push(`focus: ${ctx.focus.appId} — ${ctx.focus.title}`);
  else lines.push("focus: (none)");
  if (ctx.activity.game) lines.push(`game: ${ctx.activity.game.label}`);
  if (ctx.activity.music) lines.push(`music: ${ctx.activity.music.title}`);
  if (ctx.mail.unread) lines.push(`mailUnread: ${ctx.mail.unread}`);
  if (ctx.tasks.dueToday) lines.push(`tasksDueToday: ${ctx.tasks.dueToday}`);
  if (ctx.calendar.nextEvent) {
    const mins = minutesUntilEra(ctx.calendar.nextEvent.dtStart);
    lines.push(`nextEvent: "${ctx.calendar.nextEvent.title}" in ${mins} min`);
  }
  const doc = ctx.document;
  if (doc && ctx.focus?.appId === doc.appId) {
    lines.push(`documentApp: ${doc.appId}`);
    lines.push(`documentPath: ${doc.path || "(untitled)"}`);
    lines.push(`documentTitle: ${doc.title}`);
    lines.push(`documentDirty: ${doc.dirty}`);
    if (doc.selection) lines.push(`selection:\n${doc.selection}`);
    lines.push(`documentText:\n${doc.text || "(empty)"}`);
  } else {
    lines.push("document: (none focused)");
  }
  lines.push(
    "Decide: silent, or one tip. Prefer tips about the open document when present " +
      "(structure, greeting, save, next step). openApp only if launching something clearly helps.",
  );
  return lines.join("\n");
}

/** Min trimmed chars before we spend a local-model turn on the buffer. */
export const MODEL_DOC_MIN_CHARS = 15;

/** True when the focused document is meaty enough to bother the model. */
export function shouldAskModel(ctx: AwarenessSnapshot): boolean {
  const doc = ctx.document;
  if (!doc || ctx.focus?.appId !== doc.appId) return false;
  if (doc.appId !== "text" && doc.appId !== "page") return false;
  const text = (doc.text || "").trim();
  // Short/empty buffers get a canned tip instead (see proactive-tips).
  if (text.length < MODEL_DOC_MIN_CHARS) return false;
  return ctx.idleMs >= 20_000;
}
