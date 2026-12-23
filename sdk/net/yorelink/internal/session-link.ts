// The seam under a YoreLink Session (../../yorelink.ts): what the Session
// needs from the network, and the maker that builds one. The real link is
// joinSession (../doc.ts) over Trystero; sdk/wren/runtime/test-session.ts
// links several Y.Docs in memory instead, so a Session's shared values run
// for real in tests with only the transport faked.

import type { Y } from "../../../../vendor/yjs/yjs.mjs";
import type { Session } from "../../yorelink.ts";

/** Someone in a session, as the transport reports them. */
export interface LinkParticipant {
  readonly name: string;
  readonly role: string;
  readonly isSelf: boolean;
  /** The key they have proven to have. */
  readonly pubkey?: string;
  /** What to say of somebody who has not proven who they are. */
  readonly unproven?: string;
}

/** Where the transport is: joinSession's onStatusChange payload. */
export interface LinkStatus {
  /** "connecting" | "connected" | "disconnected". */
  readonly state: string;
  /** The verified host's screen name ("" until verified). */
  readonly hostName: string;
  /** Why the host that is there is not taken for the invite's ("" or absent: nothing to say). */
  readonly hostProblem?: string;
  /** The host's name for the session. */
  readonly hostDocName: string;
  readonly participants: readonly LinkParticipant[];
}

/** One session's connection to its peers. */
export interface SessionLink {
  readonly role: "host" | "peer";
  /** The invite that joins this session. */
  readonly invite: string;
  /** Its latest status. */
  status(): LinkStatus;
  /** Hears every status change after it is given. */
  onStatus(fn: (status: LinkStatus) => void): void;
  /** Leaves the session (once). */
  leave(): Promise<void>;
}

/** Builds a Session over a doc and its link (set by the Session class). */
export const sessionMaker: {
  make: ((doc: Y.Doc, link: SessionLink, name: string, signal?: AbortSignal) => Session) | null;
} = { make: null };
