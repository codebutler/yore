// service.ts — headless Buzz lobby lifecycle shared by the windowed app and
// the IRC/OSCAR guest proxy. Refcounted: the lobby stays up while any holder
// (app sign-on and/or proxy sessions) still needs it.

import { joinLobby, signOff as netSignOff, getLobby, getLobbyActions } from "../../js/buzz/net.ts";
import type { LobbyRoom } from "../../js/buzz/net.ts";
import {
  start as startPresence,
  stop as stopPresence,
  announceGoodbye,
  findPeerByPubkey,
  getRoster,
} from "./presence.ts";
import { log, warn } from "../../js/buzz/debug.ts";

let refs = 0;
let starting: Promise<void> | null = null;
let appHeld = false;

export type BuzzServiceRole = "app" | "proxy";

/** True when the headless lobby is joined. */
export function isBuzzServiceUp(): boolean {
  return getLobby() != null && refs > 0;
}

export function buzzServiceRefCount(): number {
  return refs;
}

/** Resolve a pubkey to a Trystero peerId (or null). Lobby roster only. */
export function resolvePeer(pubkey: string): string | null {
  return findPeerByPubkey(pubkey);
}

export function listOnlineRoster() {
  return getRoster();
}

/**
 * Ensure the Buzz lobby + presence are running. Idempotent / refcounted.
 * Safe to call from the proxy without opening the Buzz window.
 */
export async function ensureBuzzService(role: BuzzServiceRole = "proxy"): Promise<void> {
  if (role === "app") appHeld = true;
  refs += 1;
  if (getLobby()) {
    log("service: reuse lobby (refs=" + refs + ", role=" + role + ")");
    return;
  }
  if (starting) {
    await starting;
    return;
  }
  starting = (async () => {
    log("service: joining lobby (role=" + role + ")");
    await joinLobby({
      ensureNetwork: true,
      onActionsReady(room: LobbyRoom) {
        startPresence(room);
        log("service: presence started; actions ready");
      },
    });
  })();
  try {
    await starting;
  } catch (e) {
    refs = Math.max(0, refs - 1);
    if (role === "app") appHeld = false;
    starting = null;
    throw e;
  }
  starting = null;
}

/**
 * Drop one service ref. Tears down lobby/presence only when refs hit zero.
 * App sign-off should call this instead of netSignOff/stopPresence directly.
 */
export async function releaseBuzzService(role: BuzzServiceRole = "proxy"): Promise<void> {
  if (role === "app") appHeld = false;
  refs = Math.max(0, refs - 1);
  log("service: release (refs=" + refs + ", role=" + role + ", appHeld=" + appHeld + ")");
  if (refs > 0) return;
  try {
    await announceGoodbye();
  } catch (e) {
    warn("service: goodbye failed", String(e));
  }
  try {
    netSignOff();
  } catch {}
  try {
    stopPresence();
  } catch {}
}

/** Test helper — force idle state. */
export function resetBuzzServiceForTests(): void {
  refs = 0;
  starting = null;
  appHeld = false;
  try {
    netSignOff();
  } catch {}
  try {
    stopPresence();
  } catch {}
}

export { getLobby, getLobbyActions };
