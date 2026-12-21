// The guest bridges the system services declare themselves, beside the apps'
// `proxy:` manifests: a service that runs whether or not any app does owns
// its bridge (YorePost's SMTP/IMAP for mail.internal belonged to the Mail
// app's manifest until Mail became a Wrench app). Keyed by service id.

import type { ProxyManifest } from "./types.ts";
import { YOREPOST_PROXY } from "../../../mail/internal/proxy-manifest.ts";

export const SYSTEM_PROXIES: Readonly<Record<string, ProxyManifest>> = {
  yorepost: YOREPOST_PROXY,
};
