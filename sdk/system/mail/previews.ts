// Preview-renderer registry. Other apps (e.g. Calendar) register a
// renderer for a specific envelope `kind` to inject custom UI into Mail's
// preview pane — Accept/Decline buttons on an invite, for instance.
//
// Lives in the shared mail service (not the Mail app's index.js) so a
// publisher like Calendar can register a renderer without reaching into
// Mail's app module, and so registrations survive close-and-reopen cycles.
//
// A renderer receives the raw envelope (its exact shape depends on the
// registered `kind` — Calendar's invite envelope, for instance) and returns
// one retained widget subtree. The registry stays envelope-shape-agnostic;
// each renderer narrows the envelope at its own boundary.
//
// Cross-thread embedding (#2703): when Mail or the preview provider runs in an
// isolated app worker, `mountPreview(host, kind, envelope)` bridges the slot
// across threads so Mail (worker or main) can embed widgets rendered by any
// provider (worker or main).
import type { Box, Widget } from "../../gui/toolkit.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";
import { APPS, loadAppModule } from "../apps.ts";
import { filedLetter, type LedgerEntry } from "./internal/ledger.ts";
import { publicEnvelope, shortPub, type StoredEnvelope } from "./internal/mail-model.ts";
import { mailWorkerTransport } from "./internal/transport.ts";
import { previewSourceFor } from "./internal/preview-sources.ts";
import type { MailEnvelope } from "../mail.ts";
import {
  mailPreviewWorkerTransport,
  mainWorkerPreviewProvider,
} from "./internal/preview-transport.ts";

export type PreviewRenderer = (envelope: unknown) => Widget;

const previewRenderers = new Map<string, PreviewRenderer>();

export function registerPreviewRenderer(kind: string, fn: PreviewRenderer): void {
  if (typeof kind !== "string" || typeof fn !== "function") return;
  previewRenderers.set(kind, fn);
  mailPreviewWorkerTransport()?.register(kind);
}

export function getPreviewRenderer(kind: string): PreviewRenderer | undefined {
  return previewRenderers.get(kind);
}

/** Whether a preview renderer is registered for `kind` on this host (either a
 *  main-thread renderer or a worker-registered provider). */
export function hasPreviewRenderer(kind: string): boolean {
  return previewRenderers.has(kind) || mainWorkerPreviewProvider(kind) !== undefined;
}

/** Mount the registered preview for `kind` into `host`, returning a disposer
 *  that tears down any cross-process preview binding, or `null` when no
 *  renderer is registered for `kind`. */
export async function mountPreview(
  host: Box,
  kind: string,
  envelope: unknown,
): Promise<(() => void) | null> {
  const remote = mailPreviewWorkerTransport();
  if (remote) return remote.mount(host, kind, envelope);
  return mountMainPreview(host, kind, envelope);
}

/** Main-thread preview mount into any retained container node (used directly
 *  by main-thread Mail and by the worker service handler for worker Mail). */
export function mountMainPreview(
  host: WidgetNode,
  kind: string,
  envelope: unknown,
): (() => void) | null {
  const local = previewRenderers.get(kind);
  if (local) {
    const widget = local(envelope);
    host.replaceChildren([widget]);
    return () => {
      if (widget.parent === host) host.remove(widget);
      widget.dispose();
    };
  }
  const workerProvider = mainWorkerPreviewProvider(kind);
  if (workerProvider) {
    return workerProvider.mount(host, kind, envelope);
  }
  return null;
}

/** Loads whatever draws letters of `kind`: its registered source, or the app
 *  declaring it in `mailKinds` (asked to `registerMailPreviews`). False when
 *  nothing does. In an app worker, the main thread is asked. */
export async function ensurePreviewKind(kind: string): Promise<boolean> {
  const remote = mailPreviewWorkerTransport();
  if (remote) {
    await remote.ensureOwner(kind);
    return true;
  }
  const source = previewSourceFor(kind);
  if (source) {
    await source();
    return true;
  }
  const owner = ownerOfKind(kind);
  if (!owner) return false;
  const instance = await loadAppModule(owner);
  await instance.registerMailPreviews?.();
  return true;
}

/** The app whose manifest declares it draws letters of `kind` (`mailKinds`). */
function ownerOfKind(kind: string): string | null {
  for (const [id, manifest] of Object.entries(APPS))
    if (manifest.mailKinds?.includes(kind)) return id;
  return null;
}

/** What a letter preview asks the mail service: never anything the program
 *  that placed the Preview says. */
export interface LetterProvenance {
  /** How the service filed letter `id` (ledger.ts), or null when it never did. */
  filed(id: string): LedgerEntry | null;
  /** The stored letter `id`, its proof included; null when there is none. */
  read(id: string): Promise<StoredEnvelope | null>;
  /** The user's own key. */
  me(): Promise<string>;
  /** The name to show for `pubkey`: the user's own, an address-book card's,
   *  else the short key. Never a letter's self-declared name. */
  nameFor(pubkey: string): Promise<string>;
}

/** The mail service on this thread. An isolated app worker's mail lives on
 *  the main thread, so in a worker nothing is filed here and a Preview
 *  there shows no card (no worker program places one today). */
const mailService: LetterProvenance = {
  filed: (id) => (mailWorkerTransport() ? null : filedLetter(id)),
  read: async (id) => {
    const { readEnvelope } = await import("./internal/store.ts");
    const envelope = await readEnvelope(id);
    return envelope?.msgId ? envelope : null;
  },
  me: async () => (await import("../identity/internal/keys.ts")).requireCurrent().signingPubkey,
  nameFor: async (pubkey) => {
    const me = (await import("../identity/internal/keys.ts")).requireCurrent();
    if (pubkey === me.signingPubkey) return me.screenName || shortPub(pubkey);
    const contacts = await import("../contacts.ts");
    await contacts.load();
    const card = contacts.findByPubkey(pubkey);
    return card?.title.trim() || shortPub(pubkey);
  },
};

/**
 * The desktop's `previews` host service (a toolkit `Preview` widget's
 * cards): mount the card registered for the kind of the letter the mail
 * service filed as mailbox id `id`; when none is registered yet, load what
 * draws the kind (a source registered with `internal/preview-sources.ts`, or the app that declares it in
 * its `mailKinds`) and try again.
 *
 * Only the id comes from the program, and the letter must be one the
 * service itself filed: delivered to this desktop (opened for the user's
 * key, its proof checked) or sent by the user. Letters are files programs
 * can write, so the service's own record (ledger.ts) is what says so, with
 * the signature it was filed under; a file written or changed since, a
 * draft, or a letter signed by a key the service never took delivery from
 * gets no card. The proof is checked again, a received letter must be to
 * the user and a sent one from them, and the card is told the sender's
 * name as the user knows that key (their own, or an address-book card's),
 * never the name the letter gives itself. Resolves to the disposer, or null
 * when there is no card for the letter.
 */
export async function mountLetterPreview(
  host: Box,
  id: string,
  service: LetterProvenance = mailService,
): Promise<(() => void) | null> {
  const filed = service.filed(id);
  if (!filed) return null;
  const envelope = await service.read(id).catch(() => null);
  const kind = envelope?.kind;
  if (!envelope || !kind) return null;
  const refuse = (why: string): null => {
    console.warn(`[mail] no card for letter ${id}: ${why}`);
    return null;
  };
  if (envelope.proof?.signature !== filed.signature) return refuse("not the letter filed");
  const { verifyMailProof } = await import("./internal/protocol.ts");
  if (!(await verifyMailProof(envelope).catch(() => false))) return refuse("proof does not verify");
  const me = await service.me();
  if (filed.role === "received" && envelope.to !== me) return refuse("not to this user");
  if (filed.role === "sent" && envelope.from !== me) return refuse("not from this user");
  // The card is drawn from the fields just checked, as Mail shows them, with
  // the sender named by the key that signed it.
  const sender = envelope.from || "";
  const letter: MailEnvelope = {
    ...publicEnvelope(envelope),
    fromName: await service.nameFor(sender),
  };
  const first = await mountPreview(host, kind, letter);
  if (first) return first;
  if (!(await ensurePreviewKind(kind))) return null;
  return mountPreview(host, kind, letter);
}
