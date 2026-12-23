import { requiredValue as checkedInvariant } from "../required-value.ts";
// gecko/url.ts — pure display↔engine URL translation for Surf's Gecko mode.
//
// Display URLs (what the URL bar / history stack show):
//   yore://<hostname>/<path>   in-world peer page
//   file:///<vfs-path>         local VFS page
//   http(s)://…                real internet (identity both ways)
//
// Engine URLs (what Necko fetches over Module.tcpTransport → hostConnect):
//   http://<name>-<32hex>.<32hex>.<zone>/<path>   yore, via the net-web gateway
//   http://local.<zone>/<vfs-path>                file, via the file:// gateway,
//   http://site.<zone>/<vfs-path>                 which sends the user's own site here
//   http(s)://…                                   identity
//
// Leaf module — no vnet registry, no roster, no DOM. Callers pass `zone` and
// (for yore) the already-resolved pubkey. Bun-tested.

const LOCAL_FILE_LABEL = "local";
const OWN_SITE_LABEL = "site";

function normalizePubkeyHex(pubkeyHex: string, len: 64): string {
  const hex = (pubkeyHex || "").trim().toLowerCase();
  if (!new RegExp(`^[0-9a-f]{${String(len)}}$`).test(hex)) {
    throw new Error(`gecko-url: pubkey must be ${String(len)} hex chars`);
  }
  return hex;
}

function splitPubkeyDnsLabels(pubkeyHex: string): { a: string; b: string } {
  const key = normalizePubkeyHex(pubkeyHex, 64);
  return { a: key.slice(0, 32), b: key.slice(32) };
}

function sanitizeDnsLabel(name: string): string {
  return (name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function pubkeyFromSplitDnsRest(rest: string): string | null {
  const labels = rest.split(".");
  if (
    labels.length === 2 &&
    /^[0-9a-f]{32}$/i.test(checkedInvariant(labels[0], "required labels[0]")) &&
    /^[0-9a-f]{32}$/i.test(checkedInvariant(labels[1], "required labels[1]"))
  ) {
    return (
      checkedInvariant(labels[0], "required labels[0]") +
      checkedInvariant(labels[1], "required labels[1]")
    ).toLowerCase();
  }
  if (
    labels.length === 3 &&
    labels[2] === "pk" &&
    /^[0-9a-f]{32}$/i.test(checkedInvariant(labels[0], "required labels[0]")) &&
    /^[0-9a-f]{32}$/i.test(checkedInvariant(labels[1], "required labels[1]"))
  ) {
    return (
      checkedInvariant(labels[0], "required labels[0]") +
      checkedInvariant(labels[1], "required labels[1]")
    ).toLowerCase();
  }
  const first = labels[0] || "";
  const dash = first.lastIndexOf("-");
  if (
    labels.length === 2 &&
    dash > 0 &&
    /^[0-9a-f]{32}$/i.test(first.slice(dash + 1)) &&
    /^[0-9a-f]{32}$/i.test(checkedInvariant(labels[1], "required labels[1]"))
  ) {
    return (
      first.slice(dash + 1) + checkedInvariant(labels[1], "required labels[1]")
    ).toLowerCase();
  }
  return null;
}

/** Reserved host label for the file:// gateway under a proxy DNS zone. */
export const LOCAL_FILE_HOST = LOCAL_FILE_LABEL;

export type DisplayUrl =
  | { kind: "yore"; hostname: string; path: string; pubkey?: string }
  | { kind: "file"; path: string }
  | { kind: "http"; url: string }
  | { kind: "other"; url: string };

/** Parse a display (or already-engine) URL into a tagged form. */
export function parseDisplayUrl(url: string): DisplayUrl {
  const raw = (url || "").trim();
  if (!raw) return { kind: "other", url: raw };

  if (/^yore:\/\//i.test(raw)) {
    const rest = raw.slice("yore://".length);
    const slash = rest.indexOf("/");
    const host = (slash < 0 ? rest : rest.slice(0, slash)).toLowerCase();
    const path = slash < 0 ? "/" : rest.slice(slash) || "/";
    return { kind: "yore", hostname: host, path: path.startsWith("/") ? path : "/" + path };
  }

  if (/^file:\/\//i.test(raw)) {
    let path: string;
    if (raw.startsWith("file:///")) path = "/" + raw.slice("file:///".length);
    else if (raw.startsWith("file://")) path = raw.slice("file://".length) || "/";
    else path = "/";
    if (!path.startsWith("/")) path = "/" + path;
    return { kind: "file", path };
  }

  if (/^https?:\/\//i.test(raw)) return { kind: "http", url: raw };

  return { kind: "other", url: raw };
}

/**
 * Build the engine HTTP URL for a yore:// page.
 * `hostname` is the friendly label; `pubkey` is the 64-hex peer key.
 */
export function yoreToEngineUrl(opts: {
  hostname: string;
  pubkey: string;
  path: string;
  zone: string;
}): string {
  const zone = normalizeZone(opts.zone);
  const key = normalizePubkeyHex(opts.pubkey, 64);
  const { a, b } = splitPubkeyDnsLabels(key);
  let name = sanitizeDnsLabel(opts.hostname);
  // First label is `name-a` (max 63). a is 32 chars → name ≤ 30.
  const maxName = 63 - 1 - 32;
  if (name.length > maxName) name = name.slice(0, maxName).replace(/-+$/, "");
  const path = normalizePath(opts.path);
  if (!name) return `http://${a}.${b}.pk.${zone}${path}`;
  return `http://${name}-${a}.${b}.${zone}${path}`;
}

/** Build the engine HTTP URL for a file:/// VFS path. */
export function fileToEngineUrl(opts: { path: string; zone: string }): string {
  const zone = normalizeZone(opts.zone);
  const path = normalizePath(opts.path);
  return `http://${LOCAL_FILE_HOST}.${zone}${path}`;
}

/**
 * Translate a display URL into what the engine should load.
 * For yore://, `pubkey` is required (Surf resolves hostname→pubkey first).
 * http(s) and already-engine URLs pass through.
 */
export function toEngineUrl(
  displayUrl: string,
  opts: { zone: string; pubkey?: string | null },
): string {
  const parsed = parseDisplayUrl(displayUrl);
  if (parsed.kind === "yore") {
    if (!opts.pubkey) throw new Error("toEngineUrl: yore:// requires pubkey");
    return yoreToEngineUrl({
      hostname: parsed.hostname,
      pubkey: opts.pubkey,
      path: parsed.path,
      zone: opts.zone,
    });
  }
  if (parsed.kind === "file") {
    return fileToEngineUrl({ path: parsed.path, zone: opts.zone });
  }
  if (parsed.kind === "http") return parsed.url;
  return displayUrl;
}

export type ReverseUrl =
  | { kind: "yore"; url: string; hostname: string; path: string; pubkey: string }
  | { kind: "file"; url: string; path: string }
  | { kind: "http"; url: string }
  | { kind: "unknown"; url: string };

/**
 * Reverse an engine (or any) URL back to a display URL.
 * `zones` is the list of proxy DNS zones (e.g. from listProxyDnsZones()).
 */
export function fromEngineUrl(engineUrl: string, zones: string[]): ReverseUrl {
  const raw = (engineUrl || "").trim();
  if (!/^https?:\/\//i.test(raw)) return { kind: "unknown", url: raw };

  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { kind: "unknown", url: raw };
  }

  const host = u.hostname.toLowerCase();
  const path = (u.pathname || "/") + (u.search || "") + (u.hash || "");
  const zoneList = zones.map(normalizeZone).filter(Boolean);

  for (const zone of zoneList) {
    if (host === `${LOCAL_FILE_HOST}.${zone}` || host === `${OWN_SITE_LABEL}.${zone}`) {
      return { kind: "file", url: "file://" + (path.startsWith("/") ? path : "/" + path), path };
    }
  }

  for (const zone of zoneList) {
    if (host === zone || !host.endsWith("." + zone)) continue;
    const rest = host.slice(0, host.length - zone.length - 1);
    const parsed = parseKeyRest(rest);
    if (!parsed) continue;
    const hostname = parsed.display || parsed.pubkey;
    const yorePath = path.startsWith("/") ? path : "/" + path;
    return {
      kind: "yore",
      url: `yore://${hostname}${yorePath}`,
      hostname,
      path: yorePath,
      pubkey: parsed.pubkey,
    };
  }

  // Real internet (or an unrecognized http host) — identity.
  return { kind: "http", url: raw };
}

function parseKeyRest(rest: string): { pubkey: string; display?: string } | null {
  if (rest.endsWith(".pk")) {
    const withoutPk = rest.slice(0, -3);
    if (!withoutPk.includes(".")) return null;
    const pubkey = pubkeyFromSplitDnsRest(rest);
    return pubkey ? { pubkey } : null;
  }
  if (!rest.includes(".")) return null;
  const pubkey = pubkeyFromSplitDnsRest(rest);
  if (!pubkey) return null;
  const left = checkedInvariant(rest.split(".")[0], 'required rest.split(".")[0]');
  const m = /^(.+)-[0-9a-f]{32}$/i.exec(left);
  return { pubkey, display: m?.[1]?.toLowerCase() };
}

function normalizeZone(zone: string): string {
  return (zone || "").trim().toLowerCase().replace(/\.$/, "");
}

function normalizePath(path: string): string {
  let p = path || "/";
  if (!p.startsWith("/")) p = "/" + p;
  return p || "/";
}
