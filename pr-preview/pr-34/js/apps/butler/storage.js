// In-memory chat state. Butler intentionally does not persist
// conversations — every launch starts with a fresh chat. The Chat
// typedef + makeFreshChat factory live here so index.js can stay
// type-annotated without an inline schema declaration.

import { DEFAULT_MODEL_ID } from "./models.js";

/** @typedef {{ role: 'user' | 'assistant' | 'tool', content: string, name?: string, ts: number }} ChatMessage */
/** @typedef {{ schema: 2, id: string, model: string, voice?: boolean, voiceName?: string, tools?: boolean, messages: ChatMessage[], createdAt: number, updatedAt: number }} Chat */

/** Fresh chat with no messages. */
export function makeFreshChat({ model = DEFAULT_MODEL_ID } = {}) {
  const id = crypto.randomUUID?.() ?? `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  return {
    schema: /** @type {2} */ (2),
    id,
    model,
    messages: /** @type {ChatMessage[]} */ ([]),
    createdAt: now,
    updatedAt: now,
  };
}
