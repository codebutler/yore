import { DEFAULT_HEARTBEAT_MS } from "../../../system/presence/internal/protocol.ts";

export const MAX_SKEW_MS = 5 * 60_000;
export const ROOM_PRESENCE_MAX_AGE_MS = 2 * DEFAULT_HEARTBEAT_MS;
