// Wire protocol for the net-web subsystem — the in-world web. Three
// Trystero actions on the `yore-netweb` room:
//
//   hello   — broadcast presence { hostname, pubkey }.
//             Receivers build the server roster Surf shows in its sidebar;
//             a `serving: false` hello drops the sender from the roster.
//   webReq  — targeted page request (info / get / head / post).
//   webResp — targeted response correlated by reqId.
//
// Page responses contain complete HTML. A source page may embed `<?wren … ?>` blocks
// that the HOST executes (sdk/system/web/render.ts) before sending, so the
// requester only ever receives rendered output, never the script source.
// Version 2 also compiles Markdown on the host; clients do not wrap or parse it.
//
// Action names have to fit Trystero's 12-byte limit.
import type { PostSignature } from "./post-signature.ts";

export const ROOM = "yore-netweb";
export const APP_ID = "yore-netweb";

export const ACT_HELLO = "hello";
export const ACT_REQ = "webReq";
export const ACT_RESP = "webResp";

export const PROTOCOL_VERSION = 2; // Page bodies are browser-ready HTML.

// Request kinds. Host rejects anything else.
export const KIND_INFO = "info"; // hostname + home path + page list
export const KIND_HEAD = "head";
export const KIND_GET = "get"; // one rendered page by site-relative path
export const KIND_POST = "post"; // submit form fields → render (the page mutates state)

// ── Wire payload shapes ──────────────────────────────────────────────
// One shared shape per side, agreed by lobby.ts (envelope + hello),
// client.ts (sender) and host.ts (receiver/responder) — nobody invents
// their own local shape for the same message.

export const MAX_ADVERTISED_PORTS = 32;

/** One proxy service port advertised by a peer in net-web `hello` (M8.4). */
export interface AdvertisedPort {
  port: number;
  protocol: string;
  zone?: string;
}

/** Validate and normalize an untrusted `ports` array from a peer hello. */
export function sanitizeAdvertisedPorts(raw: unknown): AdvertisedPort[] {
  if (!Array.isArray(raw)) return [];
  const out: AdvertisedPort[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (out.length >= MAX_ADVERTISED_PORTS) break;
    if (!item || typeof item !== "object") continue;
    const rec = item as { port?: unknown; protocol?: unknown; zone?: unknown };
    if (
      typeof rec.port !== "number" ||
      !Number.isInteger(rec.port) ||
      rec.port <= 0 ||
      rec.port > 65535 ||
      seen.has(rec.port)
    ) {
      continue;
    }
    if (typeof rec.protocol !== "string") continue;
    const protocol = rec.protocol.trim().toLowerCase().slice(0, 32);
    if (!protocol) continue;
    const zone =
      typeof rec.zone === "string" && rec.zone.trim().length > 0
        ? rec.zone.trim().toLowerCase().slice(0, 128)
        : undefined;
    seen.add(rec.port);
    out.push(zone ? { port: rec.port, protocol, zone } : { port: rec.port, protocol });
  }
  return out.sort((a, b) => a.port - b.port);
}

// Presence broadcast (ACT_HELLO). A `serving: false` hello is a "stopped
// serving" signal — see lobby.ts's handleHello.
export interface HelloPayload {
  v: number;
  hostname: string;
  pubkey: string;
  serving: boolean;
  ts: number;
  /** Optional yore6 proxy ports advertised by this peer (M8.4). */
  ports?: AdvertisedPort[];
}

// A request body, before the envelope (v/reqId) is added by client.ts's
// sendAndWait. `path`/`query`/`body` are carried as optional-undefined on
// every arm (rather than just omitted on KIND_INFO) so callers can read
// payload.path etc. off the union without narrowing on `kind` first — same
// idiom as WebResp below. Narrowing via a `kind` switch (see host.ts's
// serve()) still recovers the precise per-kind required fields.
export type WebReqBody =
  | { kind: typeof KIND_INFO; path?: undefined; query?: undefined; body?: undefined }
  | {
      kind: typeof KIND_GET | typeof KIND_HEAD;
      path: string;
      query?: Record<string, string>;
      body?: undefined;
    }
  | {
      kind: typeof KIND_POST;
      path: string;
      body?: Record<string, string>;
      query?: Record<string, string>;
      auth?: PostSignature;
    };
export type WebReqPayload = WebReqBody & { v: number; reqId: string };

// KIND_INFO response data.
export interface WebPageEntry {
  name: string;
  path: string;
}
export interface WebInfoData {
  hostname: string;
  home: string | null;
  pages: WebPageEntry[];
}

// KIND_GET / KIND_POST response data — a single rendered page.
export interface WebPageData {
  type: "webpage";
  name: string;
  path: string;
  body: string;
  hostname: string;
}

export type WebRespData = WebInfoData | WebPageData;

// Both arms carry the other's field as an optional-undefined so the
// loose jsconfig gate (strict:false, weaker union narrowing) can read
// resp.error / resp.data without a discriminant narrow (see client.ts's
// sendAndWait / host.ts's handleRequest).
export type WebResp =
  | { ok: true; data: WebRespData; error?: undefined }
  /** `why`: for the site's owner alone, never sent to a visitor. */
  | { ok: false; error: string; why?: string; data?: undefined };
export type WebRespPayload = WebResp & { v: number; reqId: string };

/** What a visitor reads when nobody is there for the site's key (EOFFLINE). */
export const SITE_UNREACHABLE = "The computer this site is on cannot be reached now.";
/** When somebody is, who has not proven that key (EOLD, EUNPROVEN). */
export const SITE_OLD =
  "The computer this site is on needs a newer Yore: it cannot prove yet that the site is its own.";
export const SITE_UNPROVEN =
  "The computer that answers for this site did not prove that the site is its own.";
/** What a page that could not be made (ERENDER) answers to whoever may not be
 *  the site's owner. Why is in the owner's request log. */
export const PAGE_FAILED = "The computer that serves this page could not make it.";

// Host-enforced limits.
export const MAX_BYTES = 1024 * 1024; // 1 MB per page (post-render)
export const REQ_TIMEOUT_MS = 8000;

// Heartbeat / staleness — mirror net-fs.
export const HEARTBEAT_MS = 60 * 1000;
export const STALE_MS = 5 * 60 * 1000; // drop a roster entry after no hello

// Short correlation ids. 8 hex chars = 4 bytes.
export function newReqId() {
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** What a site is listed as: its computer's name, or the start of its key while
 *  nothing proves that the computer has it. */
export function siteLabel({ hostname, pubkey }: { hostname: string; pubkey: string }): string {
  return hostname || `Unverified (${pubkey.slice(0, 8)})`;
}
