// directory-page.ts — default HTML for gateway / unknown-Host HTTP.
// Pure / headless-safe — no DOM, network, or storage at load.

import { toIpv6, IDENTITY_YORE } from "../../vnet/internal/yore6-addr.ts";
import { formatProxyNodeUrl } from "../../vnet/internal/proxy/dns.ts";
import {
  parseCidr,
  parseCidr6,
  resolveGatewayCidr6,
  DEFAULT_CONFIG,
} from "../../vnet/internal/config.ts";

export interface DirectoryServer {
  hostname: string;
  pubkey: string;
  isSelf?: boolean;
}

export interface DirectoryPageOpts {
  servers: DirectoryServer[];
  zone?: string;
  gatewayIp?: string;
  gatewayIp6?: string;
}

/** Strip optional port / brackets from an HTTP Host header value. */
export function stripHostPort(hostHeader: string): string {
  const h = (hostHeader || "").trim().toLowerCase();
  if (!h) return "";
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    if (end > 0) return h.slice(1, end);
  }
  // name:port or dotted-quad:port — not bare IPv6 (those use [...])
  const colon = h.lastIndexOf(":");
  if (colon > 0 && /^\d+$/.test(h.slice(colon + 1))) {
    return h.slice(0, colon);
  }
  return h;
}

/** True when Host is missing or is a literal IPv4 / IPv6 address. */
export function hostLooksLikeAddress(hostHeader: string | undefined): boolean {
  if (hostHeader == null || !hostHeader.trim()) return true;
  const host = stripHostPort(hostHeader);
  if (!host) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  // Compressed/full IPv6 (has a colon; hostnames in our zones do not).
  if (host.includes(":")) return true;
  return false;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Build the Surf directory HTML. Each known hostname lists both its IPv4
 * (gateway A) and IPv6 (yore6 AAAA) addresses so guests can try either stack.
 */
export function renderDirectoryPage(opts: DirectoryPageOpts): string {
  const zone = (opts.zone || "yore.internal").toLowerCase().replace(/\.$/, "");
  const gatewayIp = opts.gatewayIp || parseCidr(DEFAULT_CONFIG.gatewayCidr).ip || "10.0.2.1";
  const gatewayIp6 =
    // No identity here (pure renderer) — "auto" falls back to the legacy ULA.
    opts.gatewayIp6 || parseCidr6(resolveGatewayCidr6(DEFAULT_CONFIG, null)).ip || "fdcb:0:0:2::1";

  const servers = opts.servers;
  const rows = servers
    .filter((s) => s.pubkey)
    .map((s) => {
      const hostname = (s.hostname || "unnamed").trim() || "unnamed";
      let url: string;
      let v6: string;
      try {
        url = formatProxyNodeUrl({ hostname, pubkey: s.pubkey, zone });
        v6 = toIpv6(IDENTITY_YORE, s.pubkey);
      } catch {
        return "";
      }
      const hostLabel = new URL(url).hostname;
      const you = s.isSelf ? ` <span class="you">you</span>` : "";
      return `<article class="site">
  <h2><a href="${escapeHtml(url)}">${escapeHtml(hostname)}</a>${you}</h2>
  <p class="try"><a href="${escapeHtml(url)}">${escapeHtml(hostLabel)}</a></p>
  <dl>
    <div><dt>IPv4</dt><dd><code>${escapeHtml(gatewayIp)}</code></dd></div>
    <div><dt>IPv6</dt><dd><code>${escapeHtml(v6)}</code></dd></div>
  </dl>
</article>`;
    })
    .filter(Boolean)
    .join("\n");

  const body = rows
    ? rows
    : `<p class="empty">No sites discovered yet. When peers appear on the lobby — or this machine is serving — they show up here.</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Surf directory</title>
<style>
  :root {
    --bg: #141413;
    --fg: #ebe6d8;
    --muted: #9a9588;
    --line: #2e2d29;
    --accent: #d4a15a;
    --link: #7eb6ff;
    --card: #1c1b18;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    font: 18px/1.45 "VT323", "Courier New", ui-monospace, monospace;
    background:
      radial-gradient(1200px 600px at 10% -10%, #2a2418 0%, transparent 55%),
      radial-gradient(900px 500px at 100% 0%, #1a2430 0%, transparent 50%),
      var(--bg);
    color: var(--fg);
  }
  main {
    max-width: 44rem;
    margin: 0 auto;
    padding: 2.5rem 1.25rem 3rem;
  }
  header { margin-bottom: 1.75rem; }
  h1 {
    margin: 0 0 0.35rem;
    font-size: 2.4rem;
    font-weight: 400;
    letter-spacing: 0.04em;
    color: var(--accent);
  }
  .lede {
    margin: 0;
    color: var(--muted);
    max-width: 36rem;
  }
  .site {
    background: var(--card);
    border: 1px solid var(--line);
    border-left: 3px solid var(--accent);
    padding: 0.9rem 1rem 1rem;
    margin: 0 0 0.75rem;
  }
  .site h2 {
    margin: 0 0 0.25rem;
    font-size: 1.45rem;
    font-weight: 400;
  }
  .site h2 a { color: var(--fg); text-decoration: none; }
  .site h2 a:hover { color: var(--link); }
  .you {
    margin-left: 0.4rem;
    font-size: 0.85rem;
    color: var(--accent);
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .try { margin: 0 0 0.65rem; word-break: break-all; }
  .try a { color: var(--link); }
  dl { margin: 0; }
  dl div {
    display: grid;
    grid-template-columns: 3.5rem 1fr;
    gap: 0.5rem;
    align-items: baseline;
    padding: 0.15rem 0;
  }
  dt {
    margin: 0;
    color: var(--muted);
    font-size: 0.95rem;
  }
  dd { margin: 0; }
  code {
    font: inherit;
    color: var(--fg);
    word-break: break-all;
  }
  .empty {
    border: 1px dashed var(--line);
    padding: 1.25rem;
    color: var(--muted);
  }
  footer {
    margin-top: 1.75rem;
    color: var(--muted);
    font-size: 0.95rem;
  }
  footer code { color: var(--fg); }
</style>
</head>
<body>
<main>
  <header>
    <h1>Surf directory</h1>
    <p class="lede">Hostnames on this LAN. Open a name to try it — each site is reachable over IPv4 (gateway) and IPv6 (yore6).</p>
  </header>
  ${body}
  <footer>
    Gateway <code>${escapeHtml(gatewayIp)}</code>
    · <code>${escapeHtml(gatewayIp6)}</code>
    · zone <code>${escapeHtml(zone)}</code>
    · <a href="/.yore/ca.pem" style="color:var(--link)">Local CA (.pem)</a>
  </footer>
</main>
</body>
</html>
`;
}
