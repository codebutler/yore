// In-memory chat state. Butler intentionally does not persist
// conversations — every launch starts with a fresh chat. The Chat
// typedef + makeFreshChat factory live here so index.js can stay
// type-annotated without an inline schema declaration.

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  name?: string;
  ts: number;
};
export type Chat = {
  schema: 2;
  id: string;
  model: string;
  voice?: boolean;
  tools?: boolean;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
};

/** Fresh chat with no messages. A `model` of "" is the engine's own choice. */
export function makeFreshChat({ model = "" } = {}) {
  // The fallback intentionally supports hosts without randomUUID. Retain the
  // native crypto receiver when the capability is available.
  const idSource: { randomUUID?(): string } = crypto;
  const id =
    idSource.randomUUID?.() ?? `c-${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  return {
    schema: 2 as const,
    id,
    model,
    messages: [] as ChatMessage[],
    createdAt: now,
    updatedAt: now,
  };
}
