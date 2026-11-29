// Build the short context pack + system prompt for a proactive model turn.

import { minutesUntilEra, type AwarenessSnapshot } from "../../sdk/system/awareness.ts";
import { now } from "../../sdk/std/time.ts";

export function buildProactiveSystemPrompt(): string {
  const date = new Date(now()).toLocaleDateString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  return (
    `You are B.U.T.L.E.R., a Clippy-style Office Assistant inside pc ` +
    `(a retro early-2000s personal computer). Today is ${date}. ` +
    `You may offer ONE unsolicited balloon tip, or stay quiet. ` +
    `Reply with ONLY a single JSON object, no markdown fences, no other prose. ` +
    `Schema:\n` +
    `{"action":"silent"}\n` +
    `OR\n` +
    `{"action":"tip","text":"<observation + would you like help?>","choices":[` +
    `{"label":"<option>","do":"help","prompt":"<what to do if they click>"},` +
    `{"label":"<option>","do":"dismiss"}` +
    `]}\n` +
    `Choice "do" values: help (requires prompt — a user message Butler will run with tools), ` +
    `dismiss, open_app (requires app id), open_network_status.\n` +
    `Rules:\n` +
    `- Prefer silent unless you notice something specific (letter, list, date/meeting, empty page).\n` +
    `- text should sound like Clippy: "It looks like you're writing a letter. Would you like help?"\n` +
    `- Offer 2 choices (help vs keep working). Optionally a third open_app choice.\n` +
    `- help.prompt must be concrete and tool-friendly (edit the doc, draft lines, make a calendar event).\n` +
    `- Never give generic writing-coach advice as the tip text.\n` +
    `- Keep text under 120 characters. Never mention AI or JSON.`
  );
}

export function buildProactiveUserContent(ctx: AwarenessSnapshot): string {
  const lines: string[] = [];
  lines.push(`idleMs: ${String(ctx.idleMs)}`);
  lines.push(`network: ${ctx.network}`);
  if (ctx.focus) lines.push(`focus: ${ctx.focus.appId} — ${ctx.focus.title}`);
  else lines.push("focus: (none)");
  if (ctx.activity.game) lines.push(`game: ${ctx.activity.game.label}`);
  if (ctx.activity.music) lines.push(`music: ${ctx.activity.music.title}`);
  if (ctx.mail.unread) lines.push(`mailUnread: ${String(ctx.mail.unread)}`);
  if (ctx.tasks.dueToday) lines.push(`tasksDueToday: ${String(ctx.tasks.dueToday)}`);
  if (ctx.calendar.nextEvent) {
    const mins = minutesUntilEra(ctx.calendar.nextEvent.dtStart);
    lines.push(`nextEvent: "${ctx.calendar.nextEvent.title}" in ${String(mins)} min`);
  }
  const doc = ctx.document;
  if (doc && ctx.focus?.appId === doc.appId) {
    lines.push(`documentApp: ${doc.appId}`);
    lines.push(`documentPath: ${doc.path || "(untitled)"}`);
    lines.push(`documentTitle: ${doc.title}`);
    lines.push(`documentDirty: ${String(doc.dirty)}`);
    if (doc.selection) lines.push(`selection:\n${doc.selection}`);
    lines.push(`documentText:\n${doc.text || "(empty)"}`);
  } else {
    lines.push("document: (none focused)");
  }
  lines.push(
    "Decide: silent, or a Clippy tip with choices. " +
      "If it looks like a letter/list/note with a date, tip; otherwise silent.",
  );
  return lines.join("\n");
}

/** Min trimmed chars before we spend a local-model turn on the buffer. */
export const MODEL_DOC_MIN_CHARS = 15;

/** Idle before asking the model about a focused document (aligned with gate). */
export const MODEL_DOC_IDLE_MS = 3_000;

/** True when the focused document is meaty enough to bother the model. */
export function shouldAskModel(ctx: AwarenessSnapshot): boolean {
  const doc = ctx.document;
  if (!doc || ctx.focus?.appId !== doc.appId) return false;
  if (doc.appId !== "text" && doc.appId !== "page") return false;
  const text = (doc.text || "").trim();
  if (text.length < MODEL_DOC_MIN_CHARS) return false;
  return ctx.idleMs >= MODEL_DOC_IDLE_MS;
}
