// oscar-hosts.ts — classic AIM hostnames that must resolve to the vnet
// gateway (never wan0). Mac AIM 4.x often cannot set a custom server and
// hardcodes login.oscar.aol.com.
// Pure leaf — wired into buildDnsRequestHandler in sdk/system/vnet.ts.

/** Lowercase FQDNs hijacked to the LAN gateway for classic OSCAR clients. */
export const OSCAR_HIJACK_HOSTS: readonly string[] = [
  "login.oscar.aol.com",
  "oscar.aol.com",
  "bos.oscar.aol.com",
  "chat.oscar.aol.com",
  "email.oscar.aol.com",
  "advert.oscar.aol.com",
  "alert.oscar.aol.com",
];

const HIJACK_SET = new Set(OSCAR_HIJACK_HOSTS);

/** True if `name` should answer with the gateway IP (A/AAAA). */
export function isOscarHijackName(name: string): boolean {
  const n = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  return HIJACK_SET.has(n);
}
