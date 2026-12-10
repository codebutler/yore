// Optional worker-side transport for sdk/system/contacts.ts (#2703).
// When bound inside an app worker, contacts operations forward to main so
// main remains the single canonical address-book cache across Cards, Buzz, and Mail.

import type { AddressBookCard } from "./model.ts";

export interface ContactsWorkerTransport {
  load(): Promise<AddressBookCard[]>;
  save(cards: AddressBookCard[]): Promise<void>;
  upsert(card: Partial<AddressBookCard>): Promise<AddressBookCard>;
  remove(cardId: string): Promise<void>;
}

let transport: ContactsWorkerTransport | null = null;

export function setContactsWorkerTransport(next: ContactsWorkerTransport | null): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function contactsWorkerTransport(): ContactsWorkerTransport | null {
  return transport;
}
