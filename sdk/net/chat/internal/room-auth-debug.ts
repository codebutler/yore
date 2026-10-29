import { readLocalStorage } from "../../../platform/storage.ts";

/** Secret-free rejection and authority traces, enabled at runtime. */
export function roomAuthDebug(
  event: string,
  detail: Record<string, string | number | boolean | null>,
): void {
  if (readLocalStorage("yore.chat.roomAuthDebug") !== "1") return;
  console.info("[chat-room-auth]", event, detail);
}

export function shortPub(pubkey: string | null | undefined): string {
  return pubkey ? pubkey.slice(0, 8) : "";
}
