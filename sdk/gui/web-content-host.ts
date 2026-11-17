// Optional web content is a separate capability: the ordinary session host
// does not carry web-page messages through every widget's host-service type.
import type { SessionHost } from "./internal/host-services.ts";
import type { WebContentSessionFactory } from "./internal/engine-sessions.ts";

const factories = new WeakMap<SessionHost, () => WebContentSessionFactory | null>();

/** Offer web content on exactly this session host. The getter reads the host's
 * current factory when a view starts. Replacing it affects future starts;
 * existing views still own and dispose their sessions. The binding lives only
 * as long as the host does, and never supplies another host's missing engine. */
export function registerWebContentHost(
  host: SessionHost,
  factory: () => WebContentSessionFactory | null,
): void {
  factories.set(host, factory);
}

/** The web engine offered by this host now, or null when it offers none. */
export function webContentFactoryOf(
  host: SessionHost | null | undefined,
): WebContentSessionFactory | null {
  return host ? (factories.get(host)?.() ?? null) : null;
}
