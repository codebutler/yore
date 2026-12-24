import { afterEach, describe, expect, test } from "bun:test";
import { IDENTITY_YORE, toIpv6 } from "../../vnet/internal/yore6-addr.ts";
import type { ProxyConn } from "../../vnet/internal/proxy/types.ts";
import type { MailFolder, MailItem } from "./mail-model.ts";
import {
  handleConnection,
  IMAP_PORT,
  listDnsNames,
  setMailProxyFacadeForTests,
  SMTP_PORT,
  SUBMISSION_PORT,
} from "./proxy.ts";
import {
  formatRfc5322,
  MAX_SMTP_DATA_BYTES,
  parseMailAddress,
  parseRfc5322,
  type MailProxyFacade,
} from "./proxy-format.ts";
import { parseSequenceSet } from "./proxy-imap.ts";

const KEY_SELF = "1111111111111111111111111111111111111111111111111111111111111111";
const KEY_ALICE = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";
const KEY_BOB = "b2c3d4e5f6789012345678abcdef0123fedcba9876543210abcdef0123456789";

const enc = new TextEncoder();
const dec = new TextDecoder();

function makeMemoryMailFacade(initial: Partial<Record<MailFolder, MailItem[]>> = {}) {
  const folders: Record<MailFolder, MailItem[]> = {
    Inbox: [...(initial.Inbox ?? [])],
    Outbox: [...(initial.Outbox ?? [])],
    Sent: [...(initial.Sent ?? [])],
    Drafts: [...(initial.Drafts ?? [])],
  };
  const sentLetters: { to: string; toName?: string; subject?: string; body?: string }[] = [];
  const markedRead: string[] = [];
  const savedDrafts: { to?: string; toName?: string; subject?: string; body?: string }[] = [];
  let seq = 1;

  const facade: MailProxyFacade = {
    ownIdentity: () => ({ pubkey: KEY_SELF, screenName: "Me" }),
    peers: () => [
      { pubkey: KEY_ALICE, screenName: "Alice" },
      { pubkey: KEY_BOB, screenName: "Bob" },
    ],
    list(folder) {
      return Promise.resolve([...folders[folder]]);
    },
    markRead(id) {
      markedRead.push(id);
      for (const f of Object.keys(folders) as MailFolder[]) {
        folders[f] = folders[f].map((item) =>
          item.id === id ? { ...item, envelope: { ...item.envelope, readAt: Date.now() } } : item,
        );
      }
      return Promise.resolve();
    },
    saveDraft(draft) {
      savedDrafts.push(draft);
      const id = `draft-${String(seq++)}`;
      folders.Drafts.push({
        id,
        envelope: {
          msgId: id,
          from: KEY_SELF,
          fromName: "Me",
          to: draft.to ?? "",
          toName: draft.toName ?? "",
          subject: draft.subject ?? "",
          body: draft.body ?? "",
          bodyState: "open",
          sentAt: Date.now(),
          readAt: null,
          kind: null,
          attempts: 0,
        },
      });
      return Promise.resolve(id);
    },
    send(letter) {
      sentLetters.push(letter);
      const id = `out-${String(seq++)}`;
      const msgId = `msg-${String(seq)}`;
      return Promise.resolve({ id, msgId });
    },
  };

  return { facade, sentLetters, markedRead, savedDrafts };
}

function makeTextClient(opts: { port: number; protocol: string; destAddr: string }) {
  let c2sCtrl!: ReadableStreamDefaultController<Uint8Array>;
  const c2s = new ReadableStream<Uint8Array>({
    start(ctrl) {
      c2sCtrl = ctrl;
    },
  });

  let received = "";
  const waiters: Array<() => void> = [];
  const notify = () => {
    for (const w of waiters.splice(0)) w();
  };

  const s2c = new WritableStream<Uint8Array>({
    write(chunk) {
      received += dec.decode(chunk, { stream: true });
      notify();
    },
    close() {
      notify();
    },
  });

  const conn: ProxyConn = {
    peerKey: "",
    port: opts.port,
    protocol: opts.protocol,
    destAddr: opts.destAddr,
    ownSide: true,
    socket: {
      readable: c2s,
      writable: s2c,
      local: { address: opts.destAddr, port: opts.port },
      remote: { address: "10.0.2.15", port: 52000 },
    },
  };

  const done = handleConnection(conn);

  function send(text: string) {
    c2sCtrl.enqueue(enc.encode(text));
  }

  async function waitFor(predicate: (buf: string) => boolean, timeoutMs = 1500): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate(received)) {
      const rem = deadline - Date.now();
      if (rem <= 0) throw new Error(`Timed out waiting for response. Got:\n${received}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(rem, 50));
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return received;
  }

  function take(): string {
    const out = received;
    received = "";
    return out;
  }

  async function close() {
    try {
      c2sCtrl.close();
    } catch {
      /* ignore */
    }
    await done;
  }

  return { conn, send, waitFor, take, close, done };
}

afterEach(() => {
  setMailProxyFacadeForTests(null);
});

describe("mail proxy helpers (M8.2)", () => {
  test("parseMailAddress extracts pubkey from bare, name-key, and angle-bracket forms", () => {
    expect(parseMailAddress(`<${KEY_ALICE}@mail.internal>`)?.pubkey).toBe(KEY_ALICE);
    const named = parseMailAddress(`Alice <alice-${KEY_ALICE}@mail.internal>`);
    expect(named?.pubkey).toBe(KEY_ALICE);
    expect(named?.displayName).toBe("Alice");
    const byName = parseMailAddress("alice@mail.internal");
    expect(byName?.pubkey).toBeNull();
    expect(byName?.localPart).toBe("alice");
  });

  test("parseRfc5322 unfolds folded headers and separates body", () => {
    const parsed = parseRfc5322(
      "From: me@mail.internal\r\nSubject: Hello\r\n world\r\n\r\nLine 1\r\nLine 2",
    );
    expect(parsed.subject).toBe("Hello world");
    expect(parsed.body).toBe("Line 1\nLine 2");
  });

  test("parseSequenceSet handles singletons, ranges, commas, and *", () => {
    expect([...parseSequenceSet("1,3:5,*", 6)].sort((a, b) => a - b)).toEqual([1, 3, 4, 5, 6]);
    expect([...parseSequenceSet("2:*", 4)].sort((a, b) => a - b)).toEqual([2, 3, 4]);
  });
});

describe("mail proxy SMTP (ports 25 & 587)", () => {
  test("sends mail over SMTP port 25 with dot-unstuffing and multi-recipient", async () => {
    const { facade, sentLetters } = makeMemoryMailFacade();
    setMailProxyFacadeForTests(facade);

    const client = makeTextClient({ port: SMTP_PORT, protocol: "smtp", destAddr: "10.0.2.1" });
    await client.waitFor((s) => s.includes("220 mail.internal"));
    client.take();

    client.send("EHLO guest.local\r\n");
    const ehlo = await client.waitFor((s) => s.includes("250 AUTH PLAIN LOGIN\r\n"));
    expect(ehlo).toContain("250-SIZE");
    client.take();

    client.send("MAIL FROM:<me@mail.internal>\r\n");
    expect(await client.waitFor((s) => s.includes("250 2.1.0"))).toContain("250 2.1.0");
    client.take();

    client.send(`RCPT TO:<${KEY_ALICE}@mail.internal>\r\n`);
    expect(await client.waitFor((s) => s.includes("250 2.1.5"))).toContain("250 2.1.5");
    client.take();

    client.send("RCPT TO:<bob@mail.internal>\r\n");
    expect(await client.waitFor((s) => s.includes("250 2.1.5"))).toContain("250 2.1.5");
    client.take();

    client.send("DATA\r\n");
    expect(await client.waitFor((s) => s.includes("354 "))).toContain("354 ");
    client.take();

    client.send("Subject: Party\r\n\r\nHello!\r\n..Leading dot line\r\n.\r\n");
    expect(await client.waitFor((s) => s.includes("250 2.0.0 OK queued"))).toContain("queued");
    client.take();

    expect(sentLetters).toEqual([
      { to: KEY_ALICE, toName: "Alice", subject: "Party", body: "Hello!\n.Leading dot line" },
      { to: KEY_BOB, toName: "Bob", subject: "Party", body: "Hello!\n.Leading dot line" },
    ]);

    client.send("QUIT\r\n");
    expect(await client.waitFor((s) => s.includes("221 "))).toContain("221 ");
    await client.close();
    expect(listDnsNames().some((n) => n.pubkey === KEY_ALICE)).toBe(true);
  });

  test("port 587 accepts AUTH LOGIN and verifies yore6 destination pubkey", async () => {
    const { facade, sentLetters } = makeMemoryMailFacade();
    setMailProxyFacadeForTests(facade);

    const destAlice = toIpv6(IDENTITY_YORE, KEY_ALICE);
    const client = makeTextClient({
      port: SUBMISSION_PORT,
      protocol: "smtp",
      destAddr: destAlice,
    });
    await client.waitFor((s) => s.includes("220 "));
    client.take();

    client.send("AUTH LOGIN\r\n");
    await client.waitFor((s) => s.includes("334 VXNlcm5hbWU6"));
    client.take();
    client.send(`${btoa("me")}\r\n`);
    await client.waitFor((s) => s.includes("334 UGFzc3dvcmQ6"));
    client.take();
    client.send(`${btoa("pass")}\r\n`);
    expect(await client.waitFor((s) => s.includes("235 "))).toContain("235 ");
    client.take();

    client.send("MAIL FROM:<me@mail.internal>\r\n");
    await client.waitFor((s) => s.includes("250 "));
    client.take();

    // Bob's pubkey mismatches Alice's yore6 destination -> 550 5.7.1.
    client.send(`RCPT TO:<${KEY_BOB}@mail.internal>\r\n`);
    expect(await client.waitFor((s) => s.includes("550 5.7.1"))).toContain("550 5.7.1");
    client.take();

    // Alice's pubkey matches destAlice -> 250.
    client.send(`RCPT TO:<alice-${KEY_ALICE}@mail.internal>\r\n`);
    expect(await client.waitFor((s) => s.includes("250 2.1.5"))).toContain("250 2.1.5");
    client.take();

    client.send("DATA\r\n");
    await client.waitFor((s) => s.includes("354 "));
    client.take();
    client.send("Subject: Direct\r\n\r\nHi Alice\r\n.\r\n");
    await client.waitFor((s) => s.includes("250 2.0.0 OK queued"));
    expect(sentLetters).toHaveLength(1);
    expect(sentLetters[0]?.to).toBe(KEY_ALICE);

    client.send("QUIT\r\n");
    await client.close();
  });

  test("rejects oversized DATA with 552 without calling facade.send", async () => {
    const { facade, sentLetters } = makeMemoryMailFacade();
    setMailProxyFacadeForTests(facade);

    const client = makeTextClient({ port: SMTP_PORT, protocol: "smtp", destAddr: "10.0.2.1" });
    await client.waitFor((s) => s.includes("220 "));
    client.take();
    client.send("MAIL FROM:<me@mail.internal>\r\n");
    await client.waitFor((s) => s.includes("250 "));
    client.take();
    client.send(`RCPT TO:<${KEY_ALICE}@mail.internal>\r\n`);
    await client.waitFor((s) => s.includes("250 "));
    client.take();
    client.send("DATA\r\n");
    await client.waitFor((s) => s.includes("354 "));
    client.take();

    const chunk = "A".repeat(64 * 1024) + "\r\n";
    for (let i = 0; i < Math.ceil(MAX_SMTP_DATA_BYTES / chunk.length) + 2; i++) {
      client.send(chunk);
    }
    client.send(".\r\n");
    expect(await client.waitFor((s) => s.includes("552 5.3.4"))).toContain("552 5.3.4");
    expect(sentLetters).toHaveLength(0);

    client.send("QUIT\r\n");
    await client.close();
  });
});

describe("mail proxy IMAP4rev1 (port 143)", () => {
  const sampleItem: MailItem = {
    id: "inbox-1",
    envelope: {
      msgId: "uuid-1",
      from: KEY_ALICE,
      fromName: "Alice",
      to: KEY_SELF,
      toName: "Me",
      subject: "Welcome aboard",
      body: "Hello from YorePost!",
      bodyState: "open",
      sentAt: Date.UTC(2026, 6, 24, 12, 0, 0),
      readAt: null,
      kind: null,
      attempts: 0,
    },
  };

  test("supports LOGIN, LIST, SELECT, SEARCH, FETCH, PEEK, STORE, APPEND, LOGOUT", async () => {
    const { facade, markedRead, savedDrafts } = makeMemoryMailFacade({ Inbox: [sampleItem] });
    setMailProxyFacadeForTests(facade);

    const client = makeTextClient({ port: IMAP_PORT, protocol: "imap", destAddr: "10.0.2.1" });
    await client.waitFor((s) => s.includes("* OK [CAPABILITY IMAP4rev1"));
    client.take();

    client.send('A1 LOGIN "me" "secret"\r\n');
    expect(await client.waitFor((s) => s.includes("A1 OK LOGIN"))).toContain("A1 OK LOGIN");
    client.take();

    client.send('A2 LIST "" "*"\r\n');
    const listed = await client.waitFor((s) => s.includes("A2 OK LIST"));
    expect(listed).toContain('"INBOX"');
    expect(listed).toContain('"Sent"');
    expect(listed).toContain('"Outbox"');
    expect(listed).toContain('"Drafts"');
    client.take();

    client.send("A3 SELECT INBOX\r\n");
    const sel = await client.waitFor((s) => s.includes("A3 OK [READ-WRITE] SELECT"));
    expect(sel).toContain("* 1 EXISTS");
    client.take();

    client.send("A4 SEARCH UNSEEN\r\n");
    const search = await client.waitFor((s) => s.includes("A4 OK SEARCH"));
    expect(search).toContain("* SEARCH 1");
    client.take();

    // BODY.PEEK[] must NOT mark message read.
    client.send("A5 FETCH 1 (UID FLAGS BODY.PEEK[HEADER.FIELDS (Subject From)])\r\n");
    const peeked = await client.waitFor((s) => s.includes("A5 OK FETCH"));
    expect(peeked).toContain("Subject: Welcome aboard");
    expect(markedRead).toEqual([]);
    client.take();

    // Non-PEEK BODY[] returns full RFC 5322 message and marks read.
    client.send("A6 FETCH 1 (BODY[])\r\n");
    const fetched = await client.waitFor((s) => s.includes("A6 OK FETCH"));
    expect(fetched).toContain("Hello from YorePost!");
    expect(fetched).toContain(formatRfc5322(sampleItem));
    expect(markedRead).toEqual(["inbox-1"]);
    client.take();

    // APPEND into Drafts saves a draft via facade.saveDraft.
    const draftBody = `To: <${KEY_BOB}@mail.internal>\r\nSubject: Draft note\r\n\r\nLater!`;
    const draftLen = enc.encode(draftBody).byteLength;
    client.send(`A7 APPEND Drafts {${String(draftLen)}}\r\n`);
    await client.waitFor((s) => s.includes("+ Ready"));
    client.take();
    client.send(`${draftBody}\r\n`);
    expect(await client.waitFor((s) => s.includes("A7 OK APPEND"))).toContain("A7 OK APPEND");
    expect(savedDrafts).toEqual([
      { to: KEY_BOB, toName: "", subject: "Draft note", body: "Later!" },
    ]);
    client.take();

    client.send("A8 LOGOUT\r\n");
    expect(await client.waitFor((s) => s.includes("A8 OK LOGOUT"))).toContain("* BYE");
    await client.close();
  });

  test("rejects IMAP connections addressed to a foreign peer's yore6 address", async () => {
    const { facade } = makeMemoryMailFacade({ Inbox: [sampleItem] });
    setMailProxyFacadeForTests(facade);

    const client = makeTextClient({
      port: IMAP_PORT,
      protocol: "imap",
      destAddr: toIpv6(IDENTITY_YORE, KEY_ALICE),
    });
    const out = await client.waitFor((s) => s.includes("* BYE"));
    expect(out).toContain("Remote mailbox access not permitted");
    await client.done;
  });
});
