// providers.ts — the Wisp gateway provider registry. A provider resolves (async,
// possibly via a login/token exchange) to a concrete endpoint + protocol version
// + optional credentials, which enableWan feeds to the WispClient. Built-ins are
// the two anonymous v1 demo relays plus Puter (a token-authed relay). Leaf module
// — no DOM, no widget imports (only `fetch`) — so the settings store and bun
// tests import it headless. resolve() runs at every enable() (not cached), so a
// short-lived relay token is re-minted each time the uplink comes up.

import { promiseFrom } from "../../../../std/promise.ts";
export interface ProviderCredentials {
  /** For token-authed providers (Puter) the token goes here; `username` is unused. */
  username: string;
  password: string;
}

/** The concrete connection details a provider resolves to. */
export interface ResolvedProvider {
  /** The Wisp WebSocket endpoint (wss://…). */
  url: string;
  /** Protocol version to negotiate (2 → the INFO/PROTOEXT handshake). */
  wispVersion: 1 | 2;
  /** Credentials for the v2 password-auth extension, if the gateway needs them. */
  auth?: { username: string; password: string };
}

/** The user-entered endpoint behind the `custom` provider (WanPrefs.custom). */
export interface CustomEndpoint {
  /** Raw as typed — validated/normalized by validateWispUrl at resolve time. */
  url: string;
  wispVersion: 1 | 2;
}

/** Everything resolve() needs beyond credentials. Only `custom` uses it today. */
export interface ResolveContext {
  custom?: CustomEndpoint;
}

export interface WanProvider {
  id: string;
  label: string;
  /** UDP-capable relay? Off ⇒ QUIC/UDP guest apps won't work (TCP-only).
   *  "unknown" for a relay we don't operate and can't characterise (custom). */
  udp: boolean | "unknown";
  /** Needs a credential/token before resolve() can succeed. */
  requiresAuth: boolean;
  /** Label for the credential the panel prompts for (auth providers only). */
  credentialLabel?: string;
  /** A short human note for the panel (capability caveats, where to get a token). */
  note?: string;
  /** The panel must collect a relay URL + protocol version for this provider. */
  needsEndpoint?: boolean;
  /**
   * Produce a concrete endpoint. May perform a network exchange (auth providers);
   * `creds` are the user-entered credentials for those. Demos ignore them.
   * Rejects (with a human-readable message) on a failed login / bad token.
   */
  resolve(creds?: ProviderCredentials, ctx?: ResolveContext): Promise<ResolvedProvider>;
}

// The two public demo relays proven end-to-end in Phase 1. Anonymous, Wisp v1.
// (Mercury is v2-capable too, but we keep the demos on the proven v1 path; v2 is
// exercised by unit tests + the e2e script's --v2 mode and by the Puter path.)
const DEMO_MERCURY: WanProvider = {
  id: "demo-mercury",
  label: "Mercury (demo)",
  udp: true,
  requiresAuth: false,
  resolve: () => promiseFrom(() => ({ url: "wss://wisp.mercurywork.shop/", wispVersion: 1 })),
};

const DEMO_ANURA: WanProvider = {
  id: "demo-anura",
  label: "Anura (demo)",
  udp: false,
  requiresAuth: false,
  // The TCP-only caveat is surfaced structurally via udpCapability() (the `udp`
  // flag), so `note` is left for provider-specific instructions only.
  resolve: () => promiseFrom(() => ({ url: "wss://anura.pro/", wispVersion: 1 })),
};

/** Puter's REST base — `/wisp/relay-token/create` mints a short-lived relay JWT. */
export const PUTER_API_ORIGIN = "https://api.puter.com";

/**
 * Exchange a Puter API token for a live Wisp endpoint. Puter signs a ~1-day relay
 * JWT and returns the relay host; the v1 "token-in-path" URL (`${server}/${jwt}/`)
 * needs no in-band auth, so it rides the proven v1 client. `fetchImpl` is injected
 * in tests. (Exported so it's unit-testable without a live account.)
 *
 * The token is created by the user at puter.com/dashboard#account — we never see
 * or store their password, and it sidesteps the login endpoint's 2FA flow.
 */
export async function resolvePuter(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ResolvedProvider> {
  if (!token) throw new Error("A Puter API token is required (create one at puter.com dashboard).");
  let res: Response;
  try {
    res = await fetchImpl(`${PUTER_API_ORIGIN}/wisp/relay-token/create`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
    });
  } catch (err) {
    throw new Error(`Couldn't reach Puter: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    throw new Error(
      res.status === 401 || res.status === 403
        ? "Puter rejected the token — check it's valid and not revoked."
        : `Puter relay-token request failed (HTTP ${String(res.status)}).`,
    );
  }
  const body = (await res.json()) as { token?: string; server?: string };
  if (!body.token || !body.server)
    throw new Error("Puter returned an unexpected relay-token response.");
  // `${server}/${jwt}/` — normalize the relay host's trailing slash so we don't
  // emit a double slash before the token segment.
  const host = body.server.replace(/\/+$/, "");
  return { url: `${host}/${body.token}/`, wispVersion: 1 };
}

const PUTER: WanProvider = {
  id: "puter",
  label: "Puter",
  udp: true,
  requiresAuth: true,
  credentialLabel: "Puter API token",
  note: "Create a token at puter.com dashboard → Account → API Tokens.",
  resolve: async (creds) => resolvePuter(creds?.password ?? ""),
};

export const CUSTOM_PROVIDER_ID = "custom";

/**
 * Validate + normalize a user-entered Wisp endpoint. Pure (no network), so the
 * panel can vet the field before the uplink is cycled and bun tests can cover
 * the shapes people actually paste.
 *
 * Accepts ws:// and wss://, and upgrades an http(s):// paste to the matching
 * WebSocket scheme (a self-hoster reads their gateway's URL out of a browser
 * far more often than out of a WebSocket client). `new URL` supplies the
 * trailing slash a bare host would otherwise be missing.
 */
export function validateWispUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const text = (raw || "").trim();
  if (!text)
    return { ok: false, error: "Enter the WebSocket URL of your Wisp relay (ws:// or wss://)." };
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, error: `"${text}" isn't a valid URL — try wss://relay.example.com/.` };
  }
  if (parsed.protocol === "http:") parsed.protocol = "ws:";
  else if (parsed.protocol === "https:") parsed.protocol = "wss:";
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return {
      ok: false,
      error: `A Wisp relay URL must start with ws:// or wss:// (got "${parsed.protocol}//").`,
    };
  }
  return { ok: true, url: parsed.href };
}

/**
 * Your own Wisp gateway. The registry used to offer only the two public demo
 * relays plus Puter, so anyone self-hosting — the natural thing to do if you
 * care about privacy, reliability, or not depending on a stranger's demo box —
 * had nowhere to put their URL (pc#799; the legacy `{ enabled, url }` prefs
 * migration in ./config.ts is the fossil of when you could).
 *
 * The endpoint lives in prefs, not here, because it's user data: it arrives via
 * ResolveContext.custom, which sdk/system/vnet.ts reads from WanPrefs.
 */
const CUSTOM: WanProvider = {
  id: CUSTOM_PROVIDER_ID,
  label: "Custom relay",
  // We don't operate it and can't probe it, so neither "UDP works" nor "TCP
  // only" would be honest — udpCapability() renders this as an explicit unknown.
  udp: "unknown",
  requiresAuth: false,
  needsEndpoint: true,
  note: "Any Wisp gateway you can reach — e.g. your own wisp-server. Pick v2 only if your relay negotiates the INFO/PROTOEXT handshake.",
  resolve: (_creds, ctx) => {
    return promiseFrom(() => {
      const checked = validateWispUrl(ctx?.custom?.url ?? "");
      if (!checked.ok) throw new Error(checked.error);
      return { url: checked.url, wispVersion: ctx?.custom?.wispVersion === 2 ? 2 : 1 };
    });
  },
};

/** All selectable providers, in display order. */
export const WAN_PROVIDERS: WanProvider[] = [DEMO_MERCURY, DEMO_ANURA, PUTER, CUSTOM];

export const DEFAULT_PROVIDER_ID = DEMO_MERCURY.id;

export function getProvider(id: string): WanProvider | undefined {
  return WAN_PROVIDERS.find((p) => p.id === id);
}

/** A scannable UDP-capability line for the panel, derived from the `udp` flag.
 *  A TCP-only relay silently drops guest UDP (the datagram just times out — the
 *  guest gets no "unsupported" signal), so this is the only place the user learns
 *  QUIC/UDP apps won't work before hitting that silent failure. */
export function udpCapability(provider: WanProvider): { ok: boolean; text: string } {
  if (provider.udp === "unknown") {
    return { ok: true, text: "UDP support depends on your relay (TCP always works)" };
  }
  return provider.udp
    ? { ok: true, text: "UDP & TCP supported" }
    : { ok: false, text: "TCP only — UDP/QUIC apps (QUIC/HTTP3, some games) won't connect" };
}

/** Map a legacy stored endpoint URL back to a provider id (prefs migration).
 *  A URL we don't recognise is now a CUSTOM relay rather than being silently
 *  rewritten to the default demo — that rewrite is what discarded self-hosted
 *  endpoints when the registry landed (pc#799). */
export function providerIdForUrl(url: string): string {
  if (url === "wss://anura.pro/") return DEMO_ANURA.id;
  if (url === "wss://wisp.mercurywork.shop/" || !validateWispUrl(url).ok)
    return DEFAULT_PROVIDER_ID;
  return CUSTOM_PROVIDER_ID;
}
