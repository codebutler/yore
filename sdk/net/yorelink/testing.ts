/**
 * For tests of what people who share a document see: two shared documents
 * joined by hand, without a network.
 */

import { Y } from "../../../vendor/yjs/yjs.mjs";

export interface JoinedDocs {
  readonly docs: readonly [Y.Doc, Y.Doc];
  /** Brings each side what the other has sent until now, change by change. */
  deliver(): void;
  /** How many changes are on their way. */
  readonly waiting: number;
}

/** What one side sends waits for `deliver`, as it does on a network. So both
 *  can change the same thing before either has heard of the other. */
export function joinDocs(): JoinedDocs {
  const docs = [new Y.Doc(), new Y.Doc()] as const;
  const queue: (() => void)[] = [];
  const send = (from: Y.Doc, to: Y.Doc) => {
    from.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote") queue.push(() => Y.applyUpdate(to, update, "remote"));
    });
  };
  send(docs[0], docs[1]);
  send(docs[1], docs[0]);
  return {
    docs,
    deliver() {
      for (const change of queue.splice(0)) change();
    },
    get waiting() {
      return queue.length;
    },
  };
}
