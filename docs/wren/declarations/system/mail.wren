// import "system/mail" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record MailDraft {
  to as String or Null
  toName as String or Null
  subject as String or Null
  body as String or Null
  msgId as String or Null
  kind as String or Null
}

record SendOptions {
  draftId as String or Null
}

// The user's mailbox: read the folders, write drafts, and send signed letters
// to other desktops.
class Mail {
  // The messages in `folder`, newest first.
  static list(folder as "Inbox" or "Outbox" or "Sent" or "Drafts") as List(of MailItem)

  // The message with mailbox id `id`, or null when there is none.
  static read(id as String) as MailItem or Null

  // The signed proof stored with a letter, if it has one. Drafts and the
  // welcome letter are unsigned. The inspector verifies this again on open. A
  // proof has the letter's text in it, so a program that may not have the one
  // (`bodyState` "withheld") is refused the other: `PERMISSION_DENIED`.
  static proofFor(id as String) as SignedProof or Null

  // Marks the message `id` read (a message already read keeps its first
  // time).
  static markRead(id as String)

  // Moves the message `id` to the Trash, where the user can still restore it.
  static moveToTrash(id as String)

  // Deletes the message `id` for good (a draft thrown away).
  static remove(id as String)

  // Saves `draft` in Drafts and returns its mailbox id: a new draft, or the
  // one `id` names updated.
  static saveDraft(draft as MailDraft) as String

  // Saves `draft` in Drafts and returns its mailbox id: a new draft, or the
  // one `id` names updated.
  static saveDraft(draft as MailDraft, id as String) as String

  // Signs `letter` as the user and queues it in the Outbox; it is delivered
  // when the recipient is on YoreNet.
  static send(letter as MailDraft) as SentMail

  // Signs `letter` as the user and queues it in the Outbox; it is delivered
  // when the recipient is on YoreNet.
  static send(letter as MailDraft, options as SendOptions) as SentMail

  // Brings the mail transport online: letters to this desktop arrive, and the
  // Outbox is delivered.
  static connect()

  // The desktops this one knows a mail address for, from YoreNet and from
  // letters seen.
  static peers() as List(of MailPeer)

  // Remembers `pubkey` as a mail address (by `screenName`), so it is offered
  // as a recipient; answers its entry.
  static addPeer(pubkey as String) as MailPeer

  // Remembers `pubkey` as a mail address (by `screenName`), so it is offered
  // as a recipient; answers its entry.
  static addPeer(pubkey as String, screenName as String) as MailPeer

  // A new letter id (a random UUID).
  static newMsgId() as String

  // Calls `fn` with each change to the mailbox: a letter received, one
  // delivered, the Outbox, the known desktops.
  static watch(fn as Fn(MailChange)) as MailWatch

  // A forward's body: a "Forwarded message" header, then ordinary letter text
  // if present.
  static forwardBody(env as MailEnvelope, whenText as String) as String

  // A forward's subject: "Fwd: " before it, once.
  static forwardSubject() as String

  // A forward's subject: "Fwd: " before it, once.
  static forwardSubject(subject as String) as String

  // A message list's leading column: the sender in the Inbox, "To:
  // <recipient>" in any other folder.
  static fromText(item as MailItem, folder as "Inbox" or "Outbox" or "Sent" or "Drafts") as String

  // Whether `s` is a mail address: a public key of 64 lowercase hex digits.
  static isMailPubkey() as Bool

  // Whether `s` is a mail address: a public key of 64 lowercase hex digits.
  static isMailPubkey(s as String) as Bool

  // How long ago `ts` was, as a list shows it: "just now", "5m ago", "3h
  // ago", "2d ago", then the date ("" for 0).
  static relTime(ts as Num, nowMs as Num) as String

  // A reply's body: attribution and quoted text for an ordinary letter;
  // custom-kind payloads are omitted.
  static replyBody(env as MailEnvelope, whenText as String) as String

  // A reply's subject: "Re: " before it, once.
  static replySubject() as String

  // A reply's subject: "Re: " before it, once.
  static replySubject(subject as String) as String

  // A public key shortened for a list: its first 12 hex digits and an
  // ellipsis.
  static shortPub() as String

  // A public key shortened for a list: its first 12 hex digits and an
  // ellipsis.
  static shortPub(p as String) as String
}

// A message in a mailbox folder.
class MailItem {
  // Its id in the mailbox (the file's id in mail's data folder).
  id as String

  // The letter.
  envelope as MailEnvelope
}

// A letter queued for delivery.
class SentMail {
  // Its id in the mailbox (now in the Outbox).
  id as String

  // The letter's own id.
  msgId as String
}

// A desktop this one knows a mail address for.
class MailPeer {
  // Its mail address (public key).
  pubkey as String

  // Its screen name when last seen.
  screenName as String

  // When it was last seen, in milliseconds since 1970.
  lastSeen as Num
}

// What changed in the mailbox.
class MailChange {
  // `received`: a letter arrived in the Inbox. `sent`: one was delivered and
  // moved to Sent. `outbox`: the Outbox changed. `peers`: a desktop came or
  // went.
  kind as "received" or "sent" or "outbox" or "peers"

  // The letter that arrived (`received` only).
  item as MailItem or Null

  // The delivered letter's id (`sent` only).
  msgId as String or Null
}

// A watch on the mailbox that `watch` made: `cancel` stops it.
class MailWatch {
  // Whether it still watches.
  active as Bool // read-only

  // Stops watching.
  cancel()
}

// A letter: who sent it to whom, its subject and body, and when.
class MailEnvelope {
  // Its id, the same on every copy (sender's Outbox, recipient's Inbox).
  msgId as String

  // The sender's public key ("" for the desktop's own welcome letter).
  from as String

  // The sender's screen name when it was sent.
  fromName as String

  // The recipient's public key.
  to as String

  // The recipient's name, as the sender knew it.
  toName as String

  // The subject line.
  subject as String

  // The body text; empty unless `bodyState` is "open".
  body as String

  // Whether `body` is the letter's text: "open"; "withheld" for a letter
  // between apps (it has a `kind`), whose text only an app that declares the
  // kind is given; "sealed" when it was sealed with another identity and
  // cannot be opened here.
  bodyState as "open" or "withheld" or "sealed"

  // When it was sent (a draft: when it was last saved), in milliseconds since
  // 1970.
  sentAt as Num

  // When it was first read here, or null while unread.
  readAt as Num or Null

  // What it is for a program that sent it (Calendar's "calendar-invite"), or
  // null for a letter.
  kind as String or Null

  // How many times delivery has been tried (an Outbox letter; 0 elsewhere).
  attempts as Int
}
