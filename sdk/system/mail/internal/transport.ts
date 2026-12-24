// Remote Mail transport installed inside an isolated app worker realm (#2703).
// On the main thread this stays null and mail.ts talks to the local mailbox
// store and YoreNet mail transport directly; inside a worker it forwards mail
// operations to main over the worker RPC channel.

import type { SignedProof } from "../../proof.ts";
import type { KindUser } from "./kinds.ts";
import type {
  MailDraft,
  MailFolder,
  MailItem,
  MailPeer,
  SendOptions,
  SentMail,
} from "../../mail.ts";

export interface MailWorkerTransport {
  /** `reader`: whose question it is (kinds.ts `kindUser`). */
  list(folder: MailFolder, reader: KindUser | null): Promise<MailItem[]>;
  read(id: string, reader: KindUser | null): Promise<MailItem | null>;
  proofFor(id: string, reader: KindUser | null): Promise<SignedProof | null>;
  markRead(id: string): Promise<void>;
  moveToTrash(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  saveDraft(draft: MailDraft, id?: string): Promise<string>;
  send(letter: MailDraft, options?: SendOptions): Promise<SentMail>;
  connect(): Promise<void>;
  peers(): MailPeer[];
  addPeer(pubkey: string, screenName?: string): MailPeer;
}

let transport: MailWorkerTransport | null = null;

/** Install the remote mail transport for an app worker realm. */
export function setMailWorkerTransport(next: MailWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

/** The active remote mail transport, or null on the main thread. */
export function mailWorkerTransport(): MailWorkerTransport | null {
  return transport;
}
