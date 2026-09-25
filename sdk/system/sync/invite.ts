// Invite mint/parse for folder-sync. Thin wrap over collab invite crypto.

import {
  buildJoinUrl,
  parseJoinParams,
  randomSecret,
  roomIdForSecret,
} from "../../../js/yorelink/invite.ts";
import { SCHEME } from "./internal/protocol.ts";

export { randomSecret, roomIdForSecret, parseJoinParams };

export function buildSyncJoinUrl(secret: string, hostPubkey: string): string {
  return buildJoinUrl({ scheme: SCHEME, secret, hostPubkey });
}

export async function mintInvite(hostPubkey: string): Promise<{
  secret: string;
  roomId: string;
  url: string;
}> {
  const secret = randomSecret();
  const roomId = await roomIdForSecret(secret);
  const url = buildSyncJoinUrl(secret, hostPubkey);
  return { secret, roomId, url };
}
