// Which certificates the two ends of a WebRTC connection use, as fingerprints:
// what ties a proof of a key to this one connection. The fabric gives Trystero
// a class from watchedPeerConnection, so that every description a connection
// is ever given is seen here. A connection has one certificate at each end for
// all its life; one whose descriptions name others is worth nothing from then on.

import { bytesToHex } from "../std/hex.ts";

export interface ConnectionPrints {
  /** This end's certificate: every "<hash> <hex>" its description names, sorted. */
  readonly own: readonly string[];
  /** The other end's, which the connection itself has checked. */
  readonly theirs: readonly string[];
}

type End = "own" | "theirs";

interface Watched {
  own: string | null;
  theirs: string | null;
  changed: boolean;
  readonly onChanged: Set<() => void>;
}

const watched = new WeakMap<object, Watched>();
const classes = new WeakMap<typeof RTCPeerConnection, typeof RTCPeerConnection>();

const FINGERPRINT = /^a=fingerprint:([a-z0-9-]+)[ \t]+([0-9a-f]{2}(?::[0-9a-f]{2})+)[ \t]*$/gim;

/** Every certificate fingerprint a description names, in one normal form. */
export function descriptionPrints(sdp: string): string[] {
  const prints = new Set<string>();
  for (const [, hash, value] of sdp.matchAll(FINGERPRINT))
    prints.add(`${String(hash).toLowerCase()} ${String(value).replaceAll(":", "").toLowerCase()}`);
  return [...prints].sort();
}

function note(connection: object, end: End, sdp: string | null | undefined): void {
  const seen = watched.get(connection);
  // A rollback carries no description.
  if (!seen || !sdp) return;
  const prints = descriptionPrints(sdp).join(",");
  if (seen[end] === null) seen[end] = prints;
  else if (seen[end] !== prints && !seen.changed) {
    seen.changed = true;
    for (const fn of [...seen.onChanged]) fn();
  }
}

/** `Base`, with every connection made of it watched. */
export function watchedPeerConnection(Base: typeof RTCPeerConnection): typeof RTCPeerConnection {
  const known = classes.get(Base);
  if (known) return known;
  class WatchedPeerConnection extends Base {
    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      watched.set(this, { own: null, theirs: null, changed: false, onChanged: new Set() });
    }
    override setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
      // Before it takes effect: nothing is believed of a connection in between.
      note(this, "theirs", description.sdp);
      return super.setRemoteDescription(description);
    }
    override async setLocalDescription(
      description?: RTCLocalSessionDescriptionInit,
    ): Promise<void> {
      await super.setLocalDescription(description);
      note(this, "own", this.localDescription?.sdp);
    }
  }
  classes.set(Base, WatchedPeerConnection);
  return WatchedPeerConnection;
}

/** Whether `connection` was ever given another certificate for one of its ends. */
export function printsChanged(connection: unknown): boolean {
  return typeof connection !== "object" || !connection
    ? true
    : (watched.get(connection)?.changed ?? true);
}

/** `fn` runs once `connection` is given another certificate for one of its ends. */
export function onPrintsChanged(connection: unknown, fn: () => void): () => void {
  const seen = typeof connection === "object" && connection ? watched.get(connection) : undefined;
  seen?.onChanged.add(fn);
  return () => seen?.onChanged.delete(fn);
}

/** The certificate the connection was really shown, where the browser says. */
async function shownCertificate(connection: RTCPeerConnection): Promise<string | null> {
  const transport = connection.sctp?.transport as
    | { getRemoteCertificates?: () => ArrayBuffer[] }
    | undefined;
  const certificate = transport?.getRemoteCertificates?.()[0];
  if (!certificate) return null;
  return `sha-256 ${bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", certificate)))}`;
}

/**
 * Both ends' certificates of a connection messages come over, or null when they
 * are not certain: another one was named meanwhile, or the one the connection
 * was shown is not in the description. Browsers and libdatachannel refuse a
 * connection whose certificate does not match the description.
 */
export async function connectionPrints(connection: unknown): Promise<ConnectionPrints | null> {
  const seen = typeof connection === "object" && connection ? watched.get(connection) : undefined;
  if (!seen?.own || !seen.theirs || seen.changed) return null;
  const pc = connection as RTCPeerConnection;
  const own = descriptionPrints(pc.localDescription?.sdp ?? "");
  const theirs = descriptionPrints(pc.remoteDescription?.sdp ?? "");
  if (own.join(",") !== seen.own || theirs.join(",") !== seen.theirs) return null;
  const shown = await shownCertificate(pc);
  if (shown && !theirs.includes(shown)) return null;
  return printsChanged(pc) ? null : { own, theirs };
}
