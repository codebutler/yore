// Shared send pipeline for Mail. Originally lived inside compose.js#send,
// which was UI-coupled (read fields from DOM, juggled draft-window
// state). Extracted here so other apps (currently Calendar's invite/RSVP
// flow) can hand off "deliver this envelope" without dragging in a
// compose window.
//
// sendEnvelope({to, subject, body, kind?, extras?}) returns the stored
// outbox entry id. The envelope is built, signed, written to Outbox,
// and a retry kick fires so the net layer attempts delivery as soon as
// the recipient is reachable.
//
// `kind` is a routing tag preserved on the envelope (e.g.
// 'calendar-invite'). Mail's storage and p2p layer pass unknown fields
// through untouched (see protocol.js#SIGNED_FIELDS); kind itself is
// NOT signed, so any integrity-sensitive payload must go in `body`
// (which is signed).

import { emit as busEmit } from "./bus.ts";
import {
  requireCurrent as currentIdentity,
  loadOrCreate as loadIdentity,
} from "./identity/internal/keys.ts";
import { signEnvelope, newMsgId } from "./mail/internal/protocol.ts";
import { writeMessage } from "./mail/internal/store.ts";
import { retryAllPending, TOPIC_OUTBOX } from "./mail/internal/net.ts";

// sendEnvelope({ to, subject, body, kind?, extras? })
// → { id, msgId } once queued. Does NOT wait for delivery.
/** @param {{ to: string, subject?: string, body?: string, kind?: string, extras?: object }} envelope */
export async function sendEnvelope({
  to,
  subject = "",
  body = "",
  kind,
  extras,
}: {
  to: string;
  subject?: string;
  body?: string;
  kind?: string;
  extras?: object;
}) {
  if (typeof to !== "string" || !/^[0-9a-f]{64}$/i.test(to)) {
    throw new Error("sendEnvelope: `to` must be a 64-char hex pubkey");
  }
  await loadIdentity();
  const me = currentIdentity();
  const envelope: {
    v: number;
    msgId: string;
    from: string;
    fromName: string;
    to: string;
    toName: string;
    subject: string;
    body: string;
    sentAt: number;
    attempts: number;
    lastAttemptAt: number;
    kind?: string;
    sig?: string;
    [key: string]: unknown;
  } = {
    v: 1,
    msgId: newMsgId(),
    from: me.signingPubkey,
    fromName: me.screenName || "",
    to,
    toName: "",
    subject: String(subject || ""),
    body: String(body || ""),
    sentAt: Date.now(),
    attempts: 0,
    lastAttemptAt: 0,
  };
  if (kind) envelope.kind = kind;
  if (extras && typeof extras === "object") Object.assign(envelope, extras);
  envelope.sig = await signEnvelope(envelope, me.signingPrivateKey);
  const { id } = await writeMessage("Outbox", envelope);
  busEmit(TOPIC_OUTBOX);
  retryAllPending().catch((e) => console.error("[mail] retry from sendEnvelope:", e));
  return { id, msgId: envelope.msgId };
}

// Also for programs, from the implementation:
export {
  TOPIC_OUTBOX,
  TOPIC_RECEIVED,
  TOPIC_ROSTER,
  TOPIC_SENT,
  getKnownPeers,
  registerKnownPeer,
  retryAllPending,
  start,
} from "./mail/internal/net.ts";
export { newMsgId, signEnvelope, signEnvelopeAsMe } from "./mail/internal/protocol.ts";
export type { SignedMailEnvelope } from "./mail/internal/protocol.ts";
export {
  ensureAllFolders,
  listFolder,
  markRead,
  readEnvelope,
  seedDefaultsIfNeeded,
  updateEnvelope,
  writeMessage,
} from "./mail/internal/store.ts";
export {
  forwardBody,
  forwardSubject,
  fromText,
  isMailPubkey,
  relTime,
  replyBody,
  replySubject,
  shortPub,
} from "./mail/internal/mail-model.ts";
export type { MailEnvelope, MailItem } from "./mail/internal/mail-model.ts";
