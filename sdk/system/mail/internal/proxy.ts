// proxy.ts — Mail yore6/gateway proxy plugin (SMTP on 25/587, IMAP4rev1 on 143).
// Loaded lazily through YorePost's system proxy declaration
// (proxy-manifest.ts, vnet's system-proxies.ts), whether or not Mail runs.

import type { ProxyConn, ProxyModule } from "../../vnet/internal/proxy/types.ts";
import { splitPubkeyDnsLabels } from "../../vnet/internal/yore6-addr.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { programFor } from "./kinds.ts";
import type { MailProxyFacade, MailProxyPeer } from "./proxy-format.ts";
import { handleSmtpConnection } from "./proxy-smtp.ts";
import { handleImapConnection } from "./proxy-imap.ts";

export const SMTP_PORT = 25;
export const SUBMISSION_PORT = 587;
export const IMAP_PORT = 143;

const PUBKEY_RE = /^[0-9a-f]{64}$/i;

function dbg(...args: unknown[]): void {
  if (readLocalStorage("yore.vnet.yore6Debug") === "1") {
    console.log("[mail-proxy]", ...args);
  }
}

let facadeOverride: MailProxyFacade | null = null;

/** Test seam: inject a mock mail facade for headless bun tests. */
export function setMailProxyFacadeForTests(facade: MailProxyFacade | null): void {
  facadeOverride = facade;
}

async function loadFacade(): Promise<MailProxyFacade> {
  if (facadeOverride) return facadeOverride;
  const [mail, identity] = await Promise.all([
    import("../../mail.ts"),
    import("../../identity/internal/keys.ts"),
  ]);
  return {
    ownIdentity() {
      const me = identity.current();
      return me ? { pubkey: me.signingPubkey, screenName: me.screenName || "" } : null;
    },
    peers() {
      return mail.peers().map((p) => ({ pubkey: p.pubkey, screenName: p.screenName }));
    },
    // What asks here is no program of Yore's: it gets no app's letters.
    list(folder) {
      return mail.list(folder, { program: programFor({ app: "" }) });
    },
    markRead(id) {
      return mail.markRead(id);
    },
    saveDraft(draft) {
      return mail.saveDraft(draft);
    },
    send(letter) {
      return mail.send(letter);
    },
    connect() {
      return mail.connect();
    },
  };
}

let dnsNamesCache: { name: string; pubkey: string }[] = [];

function updateDnsCache(facade: MailProxyFacade): void {
  const peers: MailProxyPeer[] = [];
  const own = facade.ownIdentity();
  if (own) peers.push(own);
  peers.push(...facade.peers());

  const out: { name: string; pubkey: string }[] = [];
  const seen = new Set<string>();
  for (const p of peers) {
    const key = p.pubkey.toLowerCase();
    if (!PUBKEY_RE.test(key) || seen.has(key)) continue;
    seen.add(key);
    try {
      const { a, b } = splitPubkeyDnsLabels(key);
      const label = (p.screenName || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-");
      out.push({
        name: label ? `${label}-${a}.${b}` : `${a}.${b}.pk`,
        pubkey: key,
      });
    } catch {
      /* skip invalid pubkey */
    }
  }
  dnsNamesCache = out;
}

export async function handleConnection(conn: ProxyConn): Promise<void> {
  dbg("accept", conn.protocol, "port", conn.port, "dest", conn.destAddr || "(gateway)");
  const facade = await loadFacade();
  updateDnsCache(facade);

  if (conn.protocol === "smtp" || conn.port === SMTP_PORT || conn.port === SUBMISSION_PORT) {
    await handleSmtpConnection(conn, facade);
    return;
  }
  if (conn.protocol === "imap" || conn.port === IMAP_PORT) {
    await handleImapConnection(conn, facade);
    return;
  }

  await conn.socket.writable.close().catch(() => {});
}

export function listDnsNames(): { name: string; pubkey: string }[] {
  return dnsNamesCache;
}

const mod: ProxyModule = {
  handleConnection,
  listDnsNames,
};

export default mod;
