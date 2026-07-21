// net-backend.ts — the main-thread NetBackend for the WASI net bridge. Turns
// the abstract connect/resolve the net-bridge socket table needs into live
// action over the vnet WISP uplink: it lazily builds a WispClient from the SAME
// provider the Internet control panel configures (js/vnet/wan/), opens a TCP
// stream per socket, and resolves names via DNS-over-TCP-over-Wisp (universal —
// works on TCP-only relays like Anura, where UDP DNS wouldn't).
//
// Shared per terminal session: the WebSocket opens on the FIRST connect/resolve
// (so a tab that never runs a net command costs nothing) and stays up for reuse
// across curl/wget invocations; `dispose()` tears it down on session kill.
//
// First use with the uplink turned OFF fires the same "Connect to the
// Internet?" consent prompt the vnet DNS handler uses (js/vnet/wan/consent.ts) —
// dynamically imported so this module stays headless-importable (bun test /
// no-DOM). If consent is declined the connect rejects, surfacing to the guest
// as a connection failure.

import { WispClient, WISP_CLOSE, type WispStream } from "../../vnet/wan/wisp-client.ts";
import { getProvider, DEFAULT_PROVIDER_ID } from "../../vnet/wan/providers.ts";
import { loadWanPrefs } from "../../vnet/wan/config.ts";
import { encodeQuery, parseFirstA } from "../../vnet/wan/dns.ts";
import type { NetBackend, SockStream } from "./net-bridge.ts";

/** Public resolver used for DNS-over-Wisp (A records). Cloudflare; reachable
 *  over TCP:53 through any Wisp relay. */
const DNS_RESOLVER = "1.1.1.1";
const DNS_PORT = 53;
const RESOLVE_TIMEOUT_MS = 6000;

export interface NetProvider {
  backend: NetBackend;
  /** Close the shared WebSocket (session teardown). */
  dispose(): void;
}

/**
 * Build the shared WISP-backed NetProvider for a terminal session. `promptConsent`
 * defaults to the real consent dialog (dynamically imported); tests inject a stub.
 */
export function createWispNetProvider(
  promptConsent: (name?: string) => Promise<boolean> = defaultPromptConsent,
): NetProvider {
  let client: WispClient | null = null;
  let clientReady: Promise<WispClient> | null = null;

  /** Lazily resolve the provider + open the WebSocket, once. A disabled uplink
   *  first asks for consent; a decline rejects so the guest sees a failure. */
  function getClient(): Promise<WispClient> {
    return (clientReady ??= (async () => {
      const prefs = loadWanPrefs();
      if (!prefs.enabled) {
        const ok = await promptConsent();
        if (!ok) {
          clientReady = null; // let a later attempt re-prompt after the pref flips
          throw new Error("internet access declined");
        }
      }
      const fresh = loadWanPrefs();
      const provider = getProvider(fresh.provider) ?? getProvider(DEFAULT_PROVIDER_ID)!;
      const resolved = await provider.resolve(fresh.credentials);
      client = new WispClient({
        url: resolved.url,
        wispVersion: resolved.wispVersion,
        auth: resolved.auth,
      });
      return client;
    })());
  }

  /** One DNS-over-TCP query over a fresh Wisp stream → first A record, or null. */
  function resolveOverWisp(c: WispClient, host: string): Promise<string | null> {
    return new Promise((resolve) => {
      const stream = c.open("tcp", DNS_RESOLVER, DNS_PORT);
      const chunks: Uint8Array[] = [];
      let total = 0;
      let expected = -1;
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (ip: string | null) => {
        if (done) return;
        done = true;
        if (timer !== null) clearTimeout(timer);
        stream.close();
        resolve(ip);
      };
      const joined = (): Uint8Array => {
        if (chunks.length === 1) return chunks[0];
        const out = new Uint8Array(total);
        let i = 0;
        for (const ch of chunks) {
          out.set(ch, i);
          i += ch.length;
        }
        return out;
      };
      stream.onData = (data) => {
        chunks.push(data);
        total += data.length;
        if (expected < 0 && total >= 2) {
          const b = joined();
          expected = (b[0] << 8) | b[1];
        }
        if (expected >= 0 && total >= expected + 2) {
          finish(parseFirstA(joined().subarray(2, 2 + expected))?.ip ?? null);
        }
      };
      stream.onClose = () => finish(null);
      timer = setTimeout(() => finish(null), RESOLVE_TIMEOUT_MS);
      // DNS-over-TCP: 2-byte big-endian length prefix on the query.
      const query = encodeQuery(host);
      const framed = new Uint8Array(2 + query.length);
      framed[0] = (query.length >> 8) & 0xff;
      framed[1] = query.length & 0xff;
      framed.set(query, 2);
      stream.send(framed);
    });
  }

  const backend: NetBackend = {
    async connect(host, port) {
      const c = await getClient();
      const stream: WispStream = c.open("tcp", host, port);
      const s: SockStream = {
        send: (b) => stream.send(b),
        close: () => stream.close(),
        onData: null,
        onClose: null,
      };
      stream.onData = (b) => s.onData?.(b);
      // A non-voluntary Wisp close is a network reset → the guest's recv should
      // see ECONNRESET, not a clean EOF.
      stream.onClose = (reason) => s.onClose?.(reason !== WISP_CLOSE.VOLUNTARY);
      return s;
    },
    async resolve(host) {
      const c = await getClient();
      return resolveOverWisp(c, host);
    },
  };

  return {
    backend,
    dispose() {
      client?.destroy();
      client = null;
      clientReady = null;
    },
  };
}

/** Process-wide shared provider — one WebSocket across every terminal tab,
 *  opened lazily on the first net command. The uplink is a desktop-global
 *  singleton (like the vnet stack itself), so tabs don't each hold a socket and
 *  closing one tab doesn't drop another's transfer. */
let shared: NetProvider | null = null;
export function getSharedNetProvider(): NetProvider {
  return (shared ??= createWispNetProvider());
}

/** The real consent prompt, dynamically imported so this module stays DOM-free
 *  at load (bun test / no-DOM gates). */
async function defaultPromptConsent(name?: string): Promise<boolean> {
  const { promptUplinkConsent, uplinkConsentDecided } = await import("../../vnet/wan/consent.ts");
  // If already decided-and-declined, promptUplinkConsent returns false without
  // showing anything; if enabled, the guard above never calls us.
  if (uplinkConsentDecided()) return loadWanPrefs().enabled;
  return promptUplinkConsent(name);
}
