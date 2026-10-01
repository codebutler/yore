export type BroadcastVfsEvent = {
  path: string;
  kind?: string;
  id?: string;
  from?: string;
  to?: string;
  fromId?: string;
  toId?: string;
};

export type VfsBroadcastChannel = {
  postMessage(value: BroadcastVfsEvent): void;
  addEventListener(type: "message", fn: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", fn: (event: { data: unknown }) => void): void;
  close(): void;
};

export function createVfsBroadcast(
  channel: VfsBroadcastChannel | null,
  receive: (event: BroadcastVfsEvent) => void,
) {
  let active = true;
  const listener = ({ data }: { data: unknown }) => {
    if (!active || !isBroadcastVfsEvent(data)) return;
    receive(data);
  };
  try {
    channel?.addEventListener("message", listener);
  } catch (error) {
    channel?.close();
    throw error;
  }
  return {
    post(event: BroadcastVfsEvent) {
      if (active) channel?.postMessage(event);
    },
    dispose() {
      if (!active) return;
      active = false;
      try {
        channel?.removeEventListener("message", listener);
      } finally {
        channel?.close();
      }
    },
  };
}

function isBroadcastVfsEvent(value: unknown): value is BroadcastVfsEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Record<string, unknown>;
  if (typeof event.path !== "string") return false;
  return ["kind", "id", "from", "to", "fromId", "toId"].every(
    (key) => event[key] === undefined || typeof event[key] === "string",
  );
}
