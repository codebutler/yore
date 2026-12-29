// Who has used this computer's request-at-a-time sharing services lately.
// File Sharing and the Web Site answer one request at a time and keep no
// connection, so "a neighbor is connected" means "asked for something in
// the last RECENT_MS". Each host notes every request a real peer makes
// (never the loopback, which is this computer browsing itself); the Sharing
// tray icon reads the list and hears each request through the bus topic.

import { emit } from "../../bus.ts";
import { now } from "../../../std/time.ts";

/** A request-at-a-time sharing service. */
export type RequestService = "files" | "web";

/** A neighbor who used a sharing service recently. */
export interface RecentClient {
  readonly service: RequestService;
  /** Their transport peer id. */
  readonly peer: string;
  /** Their computer's name, when the host's roster knows it (self-chosen). */
  readonly name: string;
  /** Their identity pubkey from the roster's signed hello, or "". */
  readonly key: string;
  /** When their last request arrived (epoch ms). */
  readonly at: number;
}

/** How long after a request its neighbor still counts as connected. */
export const RECENT_MS = 30_000;

/** Emitted with a `RecentClient` on every noted request. */
export const TOPIC_SHARING_REQUEST = "yore.sharing.request";

const recent = new Map<string, RecentClient>();

/** Notes a request a neighbor made to a sharing service. */
export function noteSharingRequest(
  service: RequestService,
  peer: string,
  name: string,
  key: string,
): void {
  const client: RecentClient = { service, peer, name, key, at: now() };
  recent.set(`${service}\0${peer}`, client);
  emit(TOPIC_SHARING_REQUEST, client);
}

/** Takes over what another process, which serves this computer's neighbors,
 *  has noted. */
export function hearSharingClients(clients: readonly RecentClient[]): void {
  for (const client of [...clients].sort((a, b) => a.at - b.at)) {
    const key = `${client.service}\0${client.peer}`;
    if ((recent.get(key)?.at ?? 0) >= client.at) continue;
    recent.set(key, client);
    emit(TOPIC_SHARING_REQUEST, client);
  }
}

/** The neighbors who used a sharing service in the last RECENT_MS, newest first. */
export function recentSharingClients(at = now()): RecentClient[] {
  for (const [key, client] of recent) if (at - client.at >= RECENT_MS) recent.delete(key);
  return [...recent.values()].sort((a, b) => b.at - a.at);
}

/** Forgets every noted request (a service turned off, or a test). */
export function clearSharingClients(service?: RequestService): void {
  for (const [key, client] of recent)
    if (!service || client.service === service) recent.delete(key);
}
