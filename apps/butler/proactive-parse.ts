// Parse the model's proactive JSON reply into a Clippy-style tip or silent.

import type { TipChoice, TipChoiceAction, TipPresentation } from "./proactive-tips.ts";

export type ProactiveParse =
  | { kind: "silent" }
  | { kind: "tip"; tip: TipPresentation }
  | { kind: "invalid"; reason: string };

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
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

type RawChoice = {
  label?: string;
  do?: string;
  app?: string;
  prompt?: string;
  help?: string;
  dismiss?: boolean;
};

function parseChoice(raw: RawChoice, index: number): TipChoice | null {
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  if (!label) return null;
  const id = `c${String(index)}`;

  if (raw.dismiss === true || raw.do === "dismiss") {
    return { id, label, action: { kind: "dismiss" } };
  }
  if (raw.do === "dismiss_forever") {
    return { id, label, action: { kind: "dismiss_forever" } };
  }
  if (raw.do === "open_network_status") {
    return { id, label, action: { kind: "open_network_status" } };
  }
  if (raw.do === "open_app" && typeof raw.app === "string" && raw.app.trim()) {
    return { id, label, action: { kind: "open_app", app: raw.app.trim() } };
  }
  const helpPrompt =
    (typeof raw.prompt === "string" && raw.prompt.trim()) ||
    (typeof raw.help === "string" && raw.help.trim()) ||
    (raw.do === "help" ? label : "");
  if (raw.do === "help" || helpPrompt) {
    const action: TipChoiceAction = {
      kind: "help",
      prompt: helpPrompt || "Help me with what I'm working on, using tools if useful.",
    };
    return { id, label, action };
  }
  // Bare label with openApp-style leftover — treat as dismiss.
  return { id, label, action: { kind: "dismiss" } };
}

export function parseProactiveReply(raw: string): ProactiveParse {
  const obj = extractJsonObject(raw) as {
    action?: string;
    text?: string;
    openApp?: string | null;
    choices?: RawChoice[];
  } | null;
  if (!obj || typeof obj !== "object") return { kind: "invalid", reason: "not-json" };
  if (obj.action === "silent") return { kind: "silent" };
  if (obj.action !== "tip") return { kind: "invalid", reason: "bad-action" };
  const text = typeof obj.text === "string" ? obj.text.trim() : "";
  if (!text) return { kind: "invalid", reason: "empty-text" };

  const choices: TipChoice[] = [];
  if (Array.isArray(obj.choices)) {
    for (let i = 0; i < obj.choices.length && choices.length < 4; i++) {
      const c = parseChoice(obj.choices[i] || {}, i);
      if (c) choices.push(c);
    }
  }

  // Legacy single-openApp responses → synthesize Clippy choices.
  if (!choices.length) {
    const openApp =
      typeof obj.openApp === "string" && obj.openApp.trim() ? obj.openApp.trim() : null;
    if (openApp) {
      choices.push({
        id: "c0",
        label: `Open ${openApp}`,
        action: { kind: "open_app", app: openApp },
      });
    } else {
      choices.push({
        id: "c0",
        label: "Get help with this",
        action: {
          kind: "help",
          prompt:
            "Help me with the document I'm working on. Use tools if you need to read or edit it.",
        },
      });
    }
    choices.push({
      id: "c1",
      label: "Just keep working without help",
      action: { kind: "dismiss" },
    });
  }

  // Ensure there's always a way out.
  if (!choices.some((c) => c.action.kind === "dismiss" || c.action.kind === "dismiss_forever")) {
    choices.push({
      id: `c${String(choices.length)}`,
      label: "Just keep working without help",
      action: { kind: "dismiss" },
    });
  }

  return {
    kind: "tip",
    tip: {
      id: "model-doc-suggest",
      text: text.slice(0, 200),
      animation: "Suggest",
      speak: true,
      choices,
    },
  };
}
