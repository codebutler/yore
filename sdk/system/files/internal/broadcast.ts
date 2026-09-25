export type BroadcastVfsEvent = {
  path: string;
  kind?: string;
  id?: string;
  from?: string;
  to?: string;
  fromId?: string;
  toId?: string;
};

type Channel = {
  postMessage(value: BroadcastVfsEvent): void;
  addEventListener(type: "message", fn: (event: MessageEvent<unknown>) => void): void;
};

export function createVfsBroadcast(
  channel: Channel | null,
  receive: (event: BroadcastVfsEvent) => void,
) {
  channel?.addEventListener("message", ({ data }) => {
    if (!isBroadcastVfsEvent(data)) return;
    receive(data);
  });
  return (event: BroadcastVfsEvent) => channel?.postMessage(event);
}

function isBroadcastVfsEvent(value: unknown): value is BroadcastVfsEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Record<string, unknown>;
  if (typeof event.path !== "string") return false;
  return ["kind", "id", "from", "to", "fromId", "toId"].every(
    (key) => event[key] === undefined || typeof event[key] === "string",
  );
}
