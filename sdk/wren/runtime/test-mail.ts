import { defined } from "../invariants.ts";
// An in-memory mailbox for tests: Mail.list / read / saveDraft / send with no
// VFS and no transport. A letter sent to the mailbox's own address arrives in
// its Inbox on a microtask (the real loopback delivers too), and every watch
// hears it, as the real Mail.watch hears TOPIC_RECEIVED. Not imported by app
// code.

import { implement, stub } from "../bindings/define.ts";
import { Mail } from "../generated/system/mail/Mail.ts";
import { MailWatch } from "../generated/system/mail/MailWatch.ts";
import { bindings as mailBindings } from "../generated/system/mail/host.ts";
import type { MailChange, MailEnvelope, MailItem } from "../../system/mail.ts";

type Fields = { -readonly [K in keyof MailEnvelope]?: MailEnvelope[K] };
type ChangeFire = (change: MailChange) => void;
/** A draft as a script passes it: any field may be null. */
type ScriptDraft = {
  readonly [K in "to" | "toName" | "subject" | "body" | "msgId" | "kind"]?: string | null;
};

/** The fields a script's draft sets (its nulls are unset). */
function draftFields(d: ScriptDraft): Fields {
  const out: Fields = {};
  for (const k of ["to", "toName", "subject", "body", "msgId", "kind"] as const) {
    const v = d[k];
    if (v != null) out[k] = v;
  }
  return out;
}

/** One mailbox, for the user `me` (a 64-hex public key). */
export interface TestMailbox {
  /** The Mail binding over it. */
  readonly binding: ReturnType<typeof stub<typeof Mail>>;
  /** Every message, by folder. */
  readonly folders: Map<string, MailItem[]>;
  /** Puts a letter in the Inbox as if it arrived, and tells every watch. */
  receive(fields: Fields): MailItem;
  /** Empties every folder and drops every watch (between tests). */
  reset(): void;
}

export function createTestMailbox(me: { pubkey: string; screenName: string }): TestMailbox {
  let seq = 0;
  const folders = new Map<string, MailItem[]>(
    ["Inbox", "Outbox", "Sent", "Drafts"].map((f) => [f, []]),
  );
  const watches = new Set<ChangeFire>();
  /** The addresses a program remembered (Mail.addPeer), after the user's own. */
  const known: { pubkey: string; screenName: string; lastSeen: number }[] = [];
  const letter = (fields: Fields): MailItem => {
    seq += 1;
    return {
      id: `m${String(seq)}`,
      envelope: {
        msgId: "00000000-0000-4000-8000-" + String(seq).padStart(12, "0"),
        from: "",
        fromName: "",
        to: me.pubkey,
        toName: me.screenName,
        subject: "",
        body: "",
        bodyState: "open",
        sentAt: seq,
        readAt: null,
        kind: null,
        attempts: 0,
        ...fields,
      },
    };
  };
  const find = (id: string) => {
    for (const [folder, items] of folders) {
      const at = items.findIndex((m) => m.id === id);
      if (at >= 0) return { folder, items, at };
    }
    return null;
  };
  const tell = (
    kind: MailChange["kind"],
    item: MailItem | null = null,
    msgId: string | null = null,
  ) => {
    for (const fire of watches) fire({ kind, item, msgId });
  };
  const receive = (fields: Fields): MailItem => {
    const m = letter(fields);
    defined(folders.get("Inbox"), 'folders.get("Inbox") must exist').unshift(m);
    tell("received", m);
    return m;
  };

  // The pure helpers (shortPub, replySubject, …) are the real ones.
  const real = defined(
    mailBindings.find((b) => b.desc === Mail),
    "mailBindings.find((b) => b.desc === Mail) must exist",
  ).impl as ReturnType<typeof stub<typeof Mail>>["impl"];
  const binding = stub(Mail, {
    ...real,
    list: ({ folder }) => [...(folders.get(folder) ?? [])],
    read: ({ id }) => {
      const hit = find(id);
      return hit ? defined(hit.items[hit.at], "required hit.items[hit.at]") : null;
    },
    // Test letters are unsigned, as drafts are: no proof to inspect.
    proofFor: () => null,
    markRead: ({ id }) => {
      const hit = find(id);
      const m = hit?.items[hit.at];
      if (hit && m && m.envelope.readAt == null)
        hit.items[hit.at] = { ...m, envelope: { ...m.envelope, readAt: 1 } };
    },
    moveToTrash: ({ id }) => {
      const hit = find(id);
      if (hit) hit.items.splice(hit.at, 1);
    },
    remove: ({ id }) => {
      const hit = find(id);
      if (hit) hit.items.splice(hit.at, 1);
    },
    saveDraft: ({ draft, id }) => {
      const hit = id ? find(id) : null;
      if (hit) {
        const m = defined(hit.items[hit.at], "required hit.items[hit.at]");
        hit.items[hit.at] = { ...m, envelope: { ...m.envelope, ...draftFields(draft) } };
        return m.id;
      }
      const m = letter({ from: me.pubkey, fromName: me.screenName, ...draftFields(draft) });
      defined(folders.get("Drafts"), 'folders.get("Drafts") must exist').unshift(m);
      return m.id;
    },
    send: ({ letter: l, options }) => {
      const draft = options?.draftId ? find(options.draftId) : null;
      if (draft) draft.items.splice(draft.at, 1);
      const m = letter({ from: me.pubkey, fromName: me.screenName, ...draftFields(l) });
      defined(folders.get("Sent"), 'folders.get("Sent") must exist').unshift(m);
      tell("outbox");
      // To this mailbox's own address: it arrives here, as the loopback does.
      if (l.to === me.pubkey)
        queueMicrotask(() => {
          receive({ ...m.envelope });
          tell("sent", null, m.envelope.msgId);
        });
      return { id: m.id, msgId: m.envelope.msgId };
    },
    connect: () => {},
    peers: () => [{ pubkey: me.pubkey, screenName: me.screenName, lastSeen: 0 }, ...known],
    addPeer: ({ pubkey, screenName }) => {
      // As the real one: an address already known keeps its entry.
      const hit = pubkey === me.pubkey ? null : known.find((p) => p.pubkey === pubkey);
      if (pubkey === me.pubkey) return { pubkey, screenName: me.screenName, lastSeen: 0 };
      if (hit) return { ...hit };
      const entry = { pubkey, screenName: screenName ?? "", lastSeen: 0 };
      known.push(entry);
      return { ...entry };
    },
    watch: ({ fn }) => {
      let active = true;
      const fire: ChangeFire = (change) => {
        fn({ change });
      };
      watches.add(fire);
      return implement(MailWatch, {
        props: { active: { get: () => active } },
        methods: {
          cancel: () => {
            active = false;
            watches.delete(fire);
          },
        },
      });
    },
  });
  const reset = () => {
    seq = 0;
    known.length = 0;
    for (const items of folders.values()) items.length = 0;
    watches.clear();
  };
  return { binding, folders, receive, reset };
}
