// YorePost, the desktop's mail: a mailbox of folders in mail's data folder
// (`appDataFolder("mail")`) and a transport that delivers signed letters peer to peer over YoreNet.
// The Mail app is one program on it; Calendar sends its invites through it;
// a Wren program reaches the same service (`import "system/mail" for Mail`).
// The store, the wire protocol and the transport are under mail/internal/.
// Stored messages are flat envelopes carrying the transport's own fields
// (sig, attempts); programs see `MailItem`s of typed `MailEnvelope`s.

/**
 * The user's mailbox: read the folders, write drafts, and send signed letters to other desktops.
 *
 * A mail address is a public key (`Identity.me().pubkey`). A letter is
 * signed with the user's key and queued in the Outbox; it is delivered
 * when the recipient's desktop is on YoreNet, then moves to Sent. The
 * first time a program sends, the user is asked whether it may send mail
 * as them (Always, Once or Never).
 *
 * Apps send each other letters too: a calendar's invitation has a `kind`.
 * Every program sees who sent one, when, and what kind it is, but its text
 * is given only to an app that declares that kind (`bodyState`).
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * var inbox = Mail.list("Inbox")
 * System.print(inbox is List) //> true
 * ```
 *
 * @wren-service
 */

import { emit as busEmit, on as busOn } from "./bus.ts";
import {
  requireCurrent as currentIdentity,
  loadOrCreate as loadIdentity,
} from "./identity/internal/keys.ts";
import { YoreError } from "../std/errors.ts";
import type { Program } from "./program/internal/program.ts";
import type { SignedProof } from "./proof.ts";
import { checkProgramMay } from "./scripting/internal/permissions.ts";
import {
  signEnvelope,
  createMailProof,
  verifyMailProof,
  newMsgId as mintMsgId,
} from "./mail/internal/protocol.ts";
import {
  ensureAllFolders,
  listFolder,
  deleteMessage,
  letterPath,
  markRead as storeMarkRead,
  moveMessage,
  readEnvelope,
  seedDefaultsIfNeeded,
  updateEnvelope,
  writeMessage,
} from "./mail/internal/store.ts";
import {
  getKnownPeers,
  registerKnownPeer,
  retryAllPending,
  start as startTransport,
  TOPIC_OUTBOX,
  TOPIC_RECEIVED,
  TOPIC_ROSTER,
  TOPIC_SENT,
} from "./mail/internal/net.ts";
import { isMailSynced } from "./mail/internal/letter-seal.ts";
import { settleLetters } from "./mail/internal/older-letters.ts";
import {
  isForApps,
  isLocked,
  isMailPubkey,
  publicEnvelope,
  type MailFolder,
  type MailItem,
  type StoredEnvelope,
} from "./mail/internal/mail-model.ts";
import { mailWorkerTransport } from "./mail/internal/transport.ts";
import {
  draftKind,
  filedLetter,
  forgetDraftKind,
  forgetLetter,
  recordDraftKind,
  recordLetter,
} from "./mail/internal/ledger.ts";
import {
  checkLetterKind,
  draftDigest,
  type KindSources,
  type KindsOf,
  kindUser,
  mayUseKind,
  vouchedKind,
} from "./mail/internal/kinds.ts";
import { moveToTrash as vfsMoveToTrash } from "./files.ts";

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
export type { MailEnvelope, MailFolder, MailItem } from "./mail/internal/mail-model.ts";

/** A letter being written: what a draft holds and what `send` sends. */
export interface MailDraft {
  /** The recipient's public key (a draft may not have one yet). */
  readonly to?: string;
  /** The recipient's name, as the sender knows it. */
  readonly toName?: string;
  /** The subject line. */
  readonly subject?: string;
  /** The body text. */
  readonly body?: string;
  /** Its id; a new one when absent (a draft keeps its id through the send). */
  readonly msgId?: string;
  /** What it is, for the program that will read it (Calendar's "calendar-invite"). */
  readonly kind?: string;
}

/** How to send. */
export interface SendOptions {
  /** The draft this letter was written in: sending moves it to the Outbox instead of writing a copy. */
  readonly draftId?: string;
  /** The program asking. A Wren program's call supplies its own; the
   *  desktop's own code passes none and is not asked about. */
  readonly program?: Program;
}

/** How `saveDraft` is asked. */
export interface DraftOptions {
  /** The program asking: a kind on its draft must be one its app declares.
   *  A Wren program's call supplies its own; the desktop's own code passes none. */
  readonly program?: Program;
}

/** How the mailbox is read. */
export interface MailReadOptions {
  /** The program asking: the text of a letter between apps is given only to
   *  one whose app declares its kind. A Wren program's call supplies its own;
   *  the desktop's own code passes none. */
  readonly program?: Program;
}

/** A letter queued for delivery. */
export interface SentMail {
  /** Its id in the mailbox (now in the Outbox). */
  readonly id: string;
  /** The letter's own id. */
  readonly msgId: string;
}

/** A desktop this one knows a mail address for. */
export interface MailPeer {
  /** Its mail address (public key). */
  readonly pubkey: string;
  /** Its screen name when last seen. */
  readonly screenName: string;
  /** When it was last seen, in milliseconds since 1970. */
  readonly lastSeen: number;
}

/** What changed in the mailbox. */
export interface MailChange {
  /** `received`: a letter arrived in the Inbox. `sent`: one was delivered
   *  and moved to Sent. `outbox`: the Outbox changed. `peers`: a desktop
   *  came or went. */
  readonly kind: "received" | "sent" | "outbox" | "peers";
  /** The letter that arrived (`received` only). */
  readonly item: MailItem | null;
  /** The delivered letter's id (`sent` only). */
  readonly msgId: string | null;
}

/** How long a watch lasts. */
export interface MailWatchOptions {
  /** Cancels the watch when aborted (its program ended). */
  readonly signal?: AbortSignal;
  /** The program watching (see `MailReadOptions`). */
  readonly program?: Program;
}

/** Folders exist and the welcome letter is in, once per session. */
let readyP: Promise<void> | null = null;
function ready(): Promise<void> {
  return (readyP ||= (async () => {
    const me = await loadIdentity();
    await ensureAllFolders();
    await seedDefaultsIfNeeded({ pubkey: me.signingPubkey, screenName: me.screenName });
  })().catch((e: unknown) => {
    readyP = null;
    throw e;
  }));
}

// The sources a letter's kind is vouched from (kinds.ts `vouchedKind`).
const kindSources: KindSources = {
  filed: filedLetter,
  draft: draftKind,
  verify: verifyMailProof,
};

/** The kinds of letters each app declares. */
async function declaredKinds(): Promise<KindsOf> {
  const { APPS } = await import("./apps.ts");
  return (app) => APPS[app]?.mailKinds ?? [];
}

/** Whether `program` may have the text of a letter. What its file says it is
 *  decides, whether or not the service vouches for that. */
async function mayRead(program: Program | undefined, envelope: StoredEnvelope): Promise<boolean> {
  if (!program || !isForApps(envelope)) return true;
  return mayUseKind(program, envelope.kind || "", await declaredKinds());
}

/** Whether `program` may write another letter over the one it names. One that
 *  cannot be opened, or whose text it was not given, stays: the new letter gets
 *  a file of its own. */
async function mayReplace(id: string, program: Program | undefined): Promise<boolean> {
  const envelope = await readEnvelope(id);
  return !!envelope && !isLocked(envelope) && (await mayRead(program, envelope));
}

/** What a letter written over another says of what it is: only its own kind
 *  counts, for that and for whether its file is sealed. */
const kindOnly = (kind: string | undefined): Pick<StoredEnvelope, "kind" | "sealed"> => ({
  kind: kind || undefined,
  sealed: undefined,
});

async function item(id: string, envelope: StoredEnvelope, program?: Program): Promise<MailItem> {
  let letter = publicEnvelope(envelope);
  // (Nothing vouches for the kind of one that cannot be opened. It says it.)
  if (letter.bodyState === "sealed") return { id, envelope: letter };
  if (!(await mayRead(program, envelope))) letter = { ...letter, body: "", bodyState: "withheld" };
  if (letter.kind === null) return { id, envelope: letter };
  const kind = await vouchedKind(id, envelope, kindSources);
  return { id, envelope: kind === letter.kind ? letter : { ...letter, kind: null } };
}

/**
 * The messages in `folder`, newest first.
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * for (m in Mail.list("Inbox")) System.print("%(m.envelope.fromName): %(m.envelope.subject)")
 * ```
 */
export async function list(folder: MailFolder, options: MailReadOptions = {}): Promise<MailItem[]> {
  const remote = mailWorkerTransport();
  if (remote) return remote.list(folder, kindUser(options.program));
  await ready();
  return Promise.all(
    (await listFolder(folder)).map((m) => item(m.id, m.envelope, options.program)),
  );
}

/** The message with mailbox id `id`, or null when there is none. */
export async function read(id: string, options: MailReadOptions = {}): Promise<MailItem | null> {
  const remote = mailWorkerTransport();
  if (remote) return remote.read(id, kindUser(options.program));
  await ready();
  const envelope = await readEnvelope(id).catch(() => null);
  return envelope?.msgId ? await item(id, envelope, options.program) : null;
}

/** The signed proof stored with a letter, if it has one. Drafts and the
 *  welcome letter are unsigned. The inspector verifies this again on open.
 *  A proof has the letter's text in it, so a program that may not have the
 *  one (`bodyState` "withheld") is refused the other: `PERMISSION_DENIED`. */
export async function proofFor(
  id: string,
  options: MailReadOptions = {},
): Promise<SignedProof | null> {
  const remote = mailWorkerTransport();
  if (remote) return remote.proofFor(id, kindUser(options.program));
  await ready();
  const envelope = await readEnvelope(id).catch(() => null);
  if (envelope && !(await mayRead(options.program, envelope)))
    throw new YoreError(
      "Mail.proofFor: this letter is for the apps that declare its kind.",
      "PERMISSION_DENIED",
    );
  return envelope?.proof && (await verifyMailProof(envelope)) ? envelope.proof : null;
}

/** Marks the message `id` read (a message already read keeps its first time). */
export async function markRead(id: string): Promise<void> {
  const remote = mailWorkerTransport();
  if (remote) return remote.markRead(id);
  await storeMarkRead(id);
}

/**
 * Moves the message `id` to the Trash, where the user can still restore it.
 *
 * A message already gone is no error.
 */
export async function moveToTrash(id: string): Promise<void> {
  const remote = mailWorkerTransport();
  if (remote) return remote.moveToTrash(id);
  const path = await letterPath(id);
  if (path) await vfsMoveToTrash(path);
  forgetDraftKind(id);
}

/**
 * Deletes the message `id` for good (a draft thrown away).
 *
 * A message already gone is no error.
 */
export async function remove(id: string): Promise<void> {
  const remote = mailWorkerTransport();
  if (remote) return remote.remove(id);
  await deleteMessage(id);
  forgetLetter(id);
  forgetDraftKind(id);
}

/**
 * Saves `draft` in Drafts and returns its mailbox id: a new draft, or the one `id` names updated.
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * var id = Mail.saveDraft({"subject": "Lunch?", "body": "Noon at the usual place."})
 * System.print(Mail.read(id).envelope.subject) //> Lunch?
 * ```
 */
export async function saveDraft(
  draft: MailDraft,
  id?: string,
  options: DraftOptions = {},
): Promise<string> {
  const remote = mailWorkerTransport();
  if (remote && !options.program) return remote.saveDraft(draft, id);
  if (draft.kind && options.program)
    checkLetterKind(options.program, draft.kind, await declaredKinds());
  await ready();
  const me = currentIdentity();
  const envelope: StoredEnvelope = {
    v: 1,
    msgId: draft.msgId || mintMsgId(),
    from: me.signingPubkey,
    fromName: me.screenName || "",
    to: draft.to || "",
    toName: draft.toName || "",
    subject: draft.subject || "",
    body: draft.body || "",
    sentAt: Date.now(),
    ...kindOnly(draft.kind),
  };
  const saved =
    id && (await mayReplace(id, options.program)) && (await updateEnvelope(id, envelope))
      ? id
      : (await writeMessage("Drafts", envelope)).id;
  recordDraftKind(saved, draft.kind || null, draft.kind ? await draftDigest(envelope) : "");
  return saved;
}

/**
 * Signs `letter` as the user and queues it in the Outbox; it is delivered when the recipient is on YoreNet.
 *
 * Brings the mail transport online if it is not (YoreNet connects first).
 * Returns once the letter is queued, not when it arrives: `watch` hears
 * `sent` when it does. A program is asked once whether it may send mail
 * as the user; a refusal is a `PERMISSION_DENIED` error.
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * import "system/identity" for Identity
 * var sent = Mail.send({"to": Identity.me().pubkey, "subject": "Note to self", "body": "Buy milk."})
 * System.print(sent.msgId.count) //> 36
 * ```
 */
export async function send(letter: MailDraft, options: SendOptions = {}): Promise<SentMail> {
  const remote = mailWorkerTransport();
  if (remote && !options.program) return remote.send(letter, options);
  const to = (letter.to || "").trim();
  if (!isMailPubkey(to)) throw new Error("Mail.send: `to` must be a 64-digit hex public key.");
  const msgId = letter.msgId || mintMsgId();
  if (msgId.length > 128) throw new Error("Mail.send: `msgId` must be at most 128 characters.");
  await checkProgramMay(options.program, "mail");
  if (letter.kind && options.program)
    checkLetterKind(options.program, letter.kind, await declaredKinds());
  await ready();
  const me = currentIdentity();
  const envelope: StoredEnvelope = {
    v: 2,
    msgId,
    from: me.signingPubkey,
    fromName: me.screenName || "",
    to,
    toName: letter.toName || "",
    subject: letter.subject || "",
    body: letter.body || "",
    sentAt: Date.now(),
    attempts: 0,
    lastAttemptAt: 0,
    ...kindOnly(letter.kind),
  };
  envelope.sig = await signEnvelope(envelope, me.signingPrivateKey);
  envelope.proof = await createMailProof(envelope, me.signingPrivateKey);
  let id: string;
  if (
    options.draftId &&
    (await mayReplace(options.draftId, options.program)) &&
    (await updateEnvelope(options.draftId, envelope))
  ) {
    await moveMessage(options.draftId, "Outbox");
    id = options.draftId;
    forgetDraftKind(id);
  } else {
    id = (await writeMessage("Outbox", envelope)).id;
  }
  // Filed by the service as the user's own: its card may be drawn.
  recordLetter(id, "sent", envelope.proof.signature);
  busEmit(TOPIC_OUTBOX);
  void connect()
    .then(() => retryAllPending())
    .catch((e: unknown) => {
      console.error("[mail] deliver after send:", e);
    });
  return { id, msgId };
}

/**
 * Brings the mail transport online: letters to this desktop arrive, and the Outbox is delivered.
 *
 * YoreNet connects first when it is not online. `send` does this itself;
 * a program that only reads calls it to receive.
 */
export async function connect(): Promise<void> {
  const remote = mailWorkerTransport();
  if (remote) return remote.connect();
  await ready();
  settle();
  await startTransport();
}

/** Whether mail's folder was synced when its letters were last looked through. */
let settledFor: boolean | null = null;
let settling = Promise.resolve();

/** Has the letters that lie there otherwise than they are to written anew: once
 *  per session, and when mail's folder is synced or no more (older-letters.ts). */
function settle(): void {
  settling = settling
    .then(async () => {
      const isSynced = await isMailSynced();
      if (isSynced === settledFor) return;
      await settleLetters();
      settledFor = isSynced;
    })
    .catch((e: unknown) => {
      console.error("[mail] older letters were left as they are:", e);
    });
}

/** The desktops this one knows a mail address for, from YoreNet and from letters seen. */
export function peers(): MailPeer[] {
  const remote = mailWorkerTransport();
  if (remote) return remote.peers();
  return getKnownPeers().map((p) => ({
    pubkey: p.pubkey,
    screenName: p.screenName || "",
    lastSeen: p.lastSeen || 0,
  }));
}

/**
 * Remembers `pubkey` as a mail address (by `screenName`), so it is offered as a recipient; answers its entry.
 *
 * An address already known keeps its entry unchanged: renaming a contact is
 * the address book's job, not a letter's or a program's.
 */
export function addPeer(pubkey: string, screenName = ""): MailPeer {
  const remote = mailWorkerTransport();
  if (remote) return remote.addPeer(pubkey, screenName);
  const known = peers().find((p) => p.pubkey === pubkey);
  if (known) return known;
  registerKnownPeer(pubkey, screenName);
  return peers().find((p) => p.pubkey === pubkey) ?? { pubkey, screenName, lastSeen: 0 };
}

/**
 * A new letter id (a random UUID).
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * System.print(Mail.newMsgId().count) //> 36
 * ```
 */
export function newMsgId(): string {
  return mintMsgId();
}

let makeWatch: (fn: (change: MailChange) => void, options: MailWatchOptions) => MailWatch;

/**
 * A watch on the mailbox that `watch` made: `cancel` stops it.
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * var w = Mail.watch {|c| System.print(c.kind) }
 * w.cancel()
 * System.print(w.active) //> false
 * ```
 */
export class MailWatch {
  readonly #offs: (() => unknown)[];
  #active = true;

  static {
    makeWatch = (fn, options) => new MailWatch(fn, options);
  }

  private constructor(fn: (change: MailChange) => void, { signal, program }: MailWatchOptions) {
    const tell = (change: MailChange) => {
      if (this.#active) fn(change);
    };
    this.#offs = [
      busOn(TOPIC_RECEIVED, (p: { id?: string; envelope?: StoredEnvelope } | null | undefined) => {
        const id = p?.id;
        const envelope = p?.envelope;
        if (!id || !envelope) {
          tell({ kind: "received", item: null, msgId: null });
          return;
        }
        void item(id, envelope, program).then(
          (letter) => {
            tell({ kind: "received", item: letter, msgId: null });
          },
          (e: unknown) => {
            console.error("[mail] reading an arrived letter:", e);
          },
        );
      }),
      busOn(TOPIC_SENT, (p: { msgId?: string } | null | undefined) => {
        tell({ kind: "sent", item: null, msgId: p?.msgId ?? null });
      }),
      busOn(TOPIC_OUTBOX, () => {
        tell({ kind: "outbox", item: null, msgId: null });
      }),
      busOn(TOPIC_ROSTER, () => {
        tell({ kind: "peers", item: null, msgId: null });
      }),
    ];
    if (signal?.aborted) this.cancel();
    else
      signal?.addEventListener(
        "abort",
        () => {
          this.cancel();
        },
        { once: true },
      );
  }

  /** Whether it still watches. */
  get active(): boolean {
    return this.#active;
  }

  /** Stops watching. */
  cancel(): void {
    if (!this.#active) return;
    this.#active = false;
    for (const off of this.#offs) off();
  }
}

/**
 * Calls `fn` with each change to the mailbox: a letter received, one delivered, the Outbox, the known desktops.
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * Mail.watch {|c|
 *   if (c.kind == "received") System.print("New mail: " + c.item.envelope.subject)
 * }
 * ```
 *
 * @wren-callback fn cancel
 */
export function watch(fn: (change: MailChange) => void, options: MailWatchOptions = {}): MailWatch {
  return makeWatch(fn, options);
}
