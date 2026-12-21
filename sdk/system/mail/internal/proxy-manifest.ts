// YorePost's guest bridge: SMTP/Submission and IMAP4rev1 on the virtual LAN
// (mail.internal), so a guest's mail client reads and sends through the
// user's mailbox. The vnet proxy lists it with the system's own bridges
// (vnet/internal/proxy/system-proxies.ts); the module loads on the first
// connection.

import type { ProxyManifest } from "../../vnet/internal/proxy/types.ts";

export const YOREPOST_PROXY: ProxyManifest = {
  identity: "yore",
  listen: [
    { port: 25, protocol: "smtp" },
    { port: 587, protocol: "smtp" },
    { port: 143, protocol: "imap" },
  ],
  dns: { zone: "mail.internal" },
  module: () => import("../proxy.ts"),
};
