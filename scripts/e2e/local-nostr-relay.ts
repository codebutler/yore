#!/usr/bin/env bun
import type { ServerWebSocket } from "bun";
import { required as requirePresent } from "../../sdk/std/testing/required.ts";
/** Disposable loopback Nostr relay for real YoreNet peer tests. It implements
 * only EVENT/REQ/CLOSE/EOSE/OK, with bounded in-memory replay. It is not a
 * public relay and deliberately has no persistence or account policy. */

type EventValue = {
  id: string;
  kind: number;
  created_at: number;
  tags: string[][];
};
type Filter = {
  kinds?: number[];
  since?: number;
  "#x"?: string[];
};
type Client = { subscriptions: Map<string, Filter[]> };

const port = Number(process.argv[2] ?? 8765);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
  throw new Error("Usage: bun scripts/e2e/local-nostr-relay.ts [port]");

const clients = new Set<ServerWebSocket<Client>>();
const events = new Map<string, EventValue>();
let paused = false;

function matches(event: EventValue, filter: Filter): boolean {
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.since !== undefined && event.created_at < filter.since) return false;
  const tags = filter["#x"];
  if (
    tags &&
    !event.tags.some(
      ([name, value]) => name === "x" && typeof value === "string" && tags.includes(value),
    )
  )
    return false;
  return true;
}

function send(socket: ServerWebSocket<Client>, value: unknown[]): void {
  socket.send(JSON.stringify(value));
}

function handle(socket: ServerWebSocket<Client>, raw: string): void {
  let message: unknown;
  try {
    message = JSON.parse(raw) as unknown;
  } catch {
    return;
  }
  if (!isUnknownArray(message) || typeof message[0] !== "string") return;
  if (message[0] === "CLOSE" && typeof message[1] === "string") {
    socket.data.subscriptions.delete(message[1]);
    return;
  }
  if (message[0] === "REQ" && typeof message[1] === "string") {
    const id = message[1];
    const filters = message.slice(2).filter(isFilter);
    if (!filters.length || filters.length > 8 || socket.data.subscriptions.size > 128) return;
    socket.data.subscriptions.set(id, filters);
    for (const event of events.values())
      if (filters.some((filter) => matches(event, filter))) send(socket, ["EVENT", id, event]);
    send(socket, ["EOSE", id]);
    return;
  }
  if (message[0] !== "EVENT") return;
  const event = message[1];
  if (!isEvent(event)) return;
  const accepted = event;
  if (!events.has(accepted.id)) events.set(accepted.id, accepted);
  if (events.size > 2048)
    events.delete(requirePresent(events.keys().next().value, "events.keys().next().value"));
  send(socket, ["OK", accepted.id, true, ""]);
  for (const client of clients)
    for (const [id, filters] of client.data.subscriptions)
      if (filters.some((filter) => matches(accepted, filter)))
        send(client, ["EVENT", id, accepted]);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isFilter(value: unknown): value is Filter {
  if (!isRecord(value)) return false;
  return (
    (value.kinds === undefined ||
      (isUnknownArray(value.kinds) && value.kinds.every((item) => typeof item === "number"))) &&
    (value.since === undefined || typeof value.since === "number") &&
    (value["#x"] === undefined ||
      (isUnknownArray(value["#x"]) && value["#x"].every((item) => typeof item === "string")))
  );
}
function isEvent(value: unknown): value is EventValue {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.kind === "number" &&
    Number.isSafeInteger(value.kind) &&
    typeof value.created_at === "number" &&
    Number.isSafeInteger(value.created_at) &&
    isUnknownArray(value.tags) &&
    value.tags.every((tag) => isUnknownArray(tag) && tag.every((item) => typeof item === "string"))
  );
}

const server = Bun.serve<Client>({
  hostname: "127.0.0.1",
  port,
  fetch(request, server) {
    const path = new URL(request.url).pathname;
    if (path === "/_test/status")
      return Response.json({ paused, clients: clients.size, events: events.size });
    if (request.method === "POST" && path === "/_test/pause") {
      paused = true;
      for (const socket of clients) socket.close(1012, "Test signaling outage");
      return new Response("paused");
    }
    if (request.method === "POST" && path === "/_test/resume") {
      paused = false;
      return new Response("resumed");
    }
    if (paused) return new Response("Signaling paused", { status: 503 });
    if (server.upgrade(request, { data: { subscriptions: new Map() } })) return;
    return new Response("WebSocket only", { status: 426 });
  },
  websocket: {
    open(socket) {
      clients.add(socket);
    },
    message(socket, message) {
      if (typeof message === "string") handle(socket, message);
    },
    close(socket) {
      clients.delete(socket);
    },
  },
});

console.log(`Local YoreNet test relay: ${server.url}`);
