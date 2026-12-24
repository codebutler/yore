// Who may use a YoreNet service on this computer without being asked, and who
// is refused without being asked. One store per service (Remote Desktop,
// Remote Shell), persisted in localStorage and published as a bus property so
// Settings follows changes. Entries are keyed by the requester's identity
// pubkey, so a service must VERIFY that pubkey (a signed request) before it
// consults the policy. No write is accepted while a remote viewer is driving
// this desktop: a controller cannot trust or unblock themselves. (Where the
// services run beside the desktop, as in yore-netd, who serves the writes asks
// whether somebody has control.)

import { property, type BusProperty } from "../../bus.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { remoteDesktopInputActive } from "../../../platform/desktop-remote-input.ts";

/** A requester the person at this computer trusted, and what for. */
export interface TrustedPeer {
  readonly pubkey: string;
  readonly name: string;
  /** What the requester may do without asking (a service's own grant names). */
  readonly grants: readonly string[];
}

/** A requester the person at this computer blocked. */
export interface BlockedPeer {
  readonly pubkey: string;
  readonly name: string;
}

export interface PeerPolicyState {
  readonly trusted: readonly TrustedPeer[];
  readonly blocked: readonly BlockedPeer[];
}

/** What a service does with a request: answer it, refuse it, or ask. */
export type PeerDecision = "trusted" | "blocked" | "ask";

export interface PeerPolicy {
  readonly state: BusProperty<PeerPolicyState>;
  decide(pubkey: string, grant: string): PeerDecision;
  trust(pubkey: string, name: string, grant: string): boolean;
  block(pubkey: string, name: string): boolean;
  /** Forgets the requester's trust or block, so they are asked again. */
  forget(pubkey: string): boolean;
}

const PUBKEY = /^[0-9a-f]{64}$/;
const NAME_MAX = 64;

function cleanName(name: unknown): string {
  return typeof name === "string" ? name.slice(0, NAME_MAX) : "";
}

/** Reads a stored policy, keeping only well-formed entries. */
export function parsePeerPolicy(text: string | null): PeerPolicyState {
  try {
    const parsed: unknown = JSON.parse(text ?? "{}");
    if (!parsed || typeof parsed !== "object") return { trusted: [], blocked: [] };
    const { trusted, blocked } = parsed as { trusted?: unknown; blocked?: unknown };
    const entries = (value: unknown) =>
      (Array.isArray(value) ? value : []).filter(
        (item: unknown): item is Record<string, unknown> =>
          !!item &&
          typeof item === "object" &&
          typeof (item as { pubkey?: unknown }).pubkey === "string" &&
          PUBKEY.test((item as { pubkey: string }).pubkey),
      );
    return {
      trusted: entries(trusted).map((item) => ({
        pubkey: item.pubkey as string,
        name: cleanName(item.name),
        grants: (Array.isArray(item.grants) ? item.grants : []).filter(
          (grant: unknown): grant is string => typeof grant === "string",
        ),
      })),
      blocked: entries(blocked).map((item) => ({
        pubkey: item.pubkey as string,
        name: cleanName(item.name),
      })),
    };
  } catch {
    return { trusted: [], blocked: [] };
  }
}

/** The policy store for one service, persisted under `storageKey`. */
export function peerPolicy(storageKey: string): PeerPolicy {
  const state = property<PeerPolicyState>(
    storageKey,
    parsePeerPolicy(readLocalStorage(storageKey)),
  );
  const write = (next: PeerPolicyState) => {
    writeLocalStorage(storageKey, JSON.stringify(next));
    state.set(next);
  };
  const without = (pubkey: string): PeerPolicyState => ({
    trusted: state.get().trusted.filter((peer) => peer.pubkey !== pubkey),
    blocked: state.get().blocked.filter((peer) => peer.pubkey !== pubkey),
  });
  return {
    state,
    decide(pubkey, grant) {
      const { trusted, blocked } = state.get();
      if (blocked.some((peer) => peer.pubkey === pubkey)) return "blocked";
      const peer = trusted.find((entry) => entry.pubkey === pubkey);
      return peer?.grants.includes(grant) ? "trusted" : "ask";
    },
    trust(pubkey, name, grant) {
      if (remoteDesktopInputActive() || !PUBKEY.test(pubkey)) return false;
      const current = state.get().trusted.find((peer) => peer.pubkey === pubkey);
      const grants = current?.grants.includes(grant)
        ? current.grants
        : [...(current?.grants ?? []), grant];
      const rest = without(pubkey);
      write({
        trusted: [...rest.trusted, { pubkey, name: cleanName(name), grants }],
        blocked: rest.blocked,
      });
      return true;
    },
    block(pubkey, name) {
      if (remoteDesktopInputActive() || !PUBKEY.test(pubkey)) return false;
      const rest = without(pubkey);
      write({
        trusted: rest.trusted,
        blocked: [...rest.blocked, { pubkey, name: cleanName(name) }],
      });
      return true;
    },
    forget(pubkey) {
      if (remoteDesktopInputActive()) return false;
      write(without(pubkey));
      return true;
    },
  };
}
