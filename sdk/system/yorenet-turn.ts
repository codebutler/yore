// Local YoreNet TURN preference. A user-supplied relay applies to new rooms;
// existing WebRTC peer connections keep the ICE configuration they started with.
import { systemPreference } from "../platform/system-preferences.ts";
import { readLocalStorage, removeLocalStorage, writeLocalStorage } from "../platform/storage.ts";

const KEY = systemPreference("yore.yorenet.turnServer");

export interface TurnServer {
  urls: string;
  username: string;
  credential: string;
}

export function validateTurnServer(value: TurnServer): string | null {
  if (
    value.urls.length > 255 ||
    !/^turns?:[^\s/?#@]+(?:(?:\?transport=)(?:udp|tcp))?$/i.test(value.urls)
  )
    return "Enter a TURN URL such as turns:relay.example.com:443?transport=tcp.";
  if (value.username.length > 256 || value.credential.length > 256)
    return "TURN username and password must each be at most 256 characters.";
  if (!value.username || !value.credential) return "Enter the TURN username and password.";
  return null;
}

export function getTurnServer(): TurnServer | null {
  const stored = readLocalStorage(KEY);
  if (!stored) return null;
  try {
    const value: unknown = JSON.parse(stored);
    if (!value || typeof value !== "object") return null;
    const server = value as Record<string, unknown>;
    if (
      typeof server.urls !== "string" ||
      typeof server.username !== "string" ||
      typeof server.credential !== "string"
    )
      return null;
    const result = {
      urls: server.urls,
      username: server.username,
      credential: server.credential,
    };
    return validateTurnServer(result) ? null : result;
  } catch {
    return null;
  }
}

export function setTurnServer(value: TurnServer): string | null {
  const server = { ...value, urls: value.urls.trim(), username: value.username.trim() };
  const error = validateTurnServer(server);
  if (error) return error;
  if (!writeLocalStorage(KEY, JSON.stringify(server))) return "Could not save the TURN server.";
  return null;
}

export function clearTurnServer(): void {
  removeLocalStorage(KEY);
}
