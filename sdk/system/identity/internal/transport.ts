// Remote Identity transport installed inside an isolated app worker realm (#2703).
// On the main thread this stays null and identity.ts reads/signs with the local
// key store; inside a worker it forwards public-identity and signing operations
// to main (private keys never enter a worker).

import type { PublicIdentity } from "../../identity.ts";
import type { ContactCard } from "./contact-card.ts";
import type { SystemSignatureField, SystemSignatureTag } from "./system-signature.ts";

export interface IdentityWorkerTransport {
  publicIdentity(): Promise<PublicIdentity>;
  currentIdentity(): PublicIdentity | null;
  setScreenName(name: string): Promise<void>;
  setProfile(text: string): Promise<void>;
  setCard(card: ContactCard): Promise<void>;
  sign(message: Uint8Array): Promise<string>;
  signSystem(
    signer: string,
    tag: SystemSignatureTag,
    fields: readonly SystemSignatureField[],
  ): Promise<string>;
}

let transport: IdentityWorkerTransport | null = null;

/** Install the remote identity transport for an app worker realm. */
export function setIdentityWorkerTransport(next: IdentityWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

/** The active remote identity transport, or null on the main thread. */
export function identityWorkerTransport(): IdentityWorkerTransport | null {
  return transport;
}
