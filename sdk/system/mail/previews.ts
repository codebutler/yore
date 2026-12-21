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
import type { StoredEnvelope } from "./internal/mail-model.ts";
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

/** Lazily ask the app declaring `mailKinds` for a preview kind to register its
 *  preview renderer without the Mail app loading the sibling module directly. */
export async function ensureMailPreviewOwner(ownerId: string): Promise<void> {
  const remote = mailPreviewWorkerTransport();
  if (remote) {
    await remote.ensureOwner(ownerId);
    return;
  }
  const instance = await loadAppModule(ownerId);
  await instance.registerMailPreviews?.();
}

/** The app whose manifest declares it draws letters of `kind` (`mailKinds`). */
function ownerOfKind(kind: string): string | null {
  for (const [id, manifest] of Object.entries(APPS)) if (manifest.mailKinds?.includes(kind)) return id;
  return null;
}

/** Where a letter preview reads a stored letter: its fields as stored, the
 *  signed proof included; null when the mailbox has no letter `id`. */
export type LetterReader = (id: string) => Promise<StoredEnvelope | null>;

/** The mailbox on this thread. An isolated app worker's mail crosses to the
 *  main thread without its proofs, so it reads nothing here and a Preview
 *  in a worker shows no card (no worker program places one today). */
const readStoredLetter: LetterReader = async (id) => {
  const { mailWorkerTransport } = await import("./internal/transport.ts");
  if (mailWorkerTransport()) return null;
  const { readEnvelope } = await import("./internal/store.ts");
  const envelope = await readEnvelope(id);
  return envelope?.msgId ? envelope : null;
};

/**
 * The desktop's `previews` host service (a toolkit `Preview` widget's
 * cards): read the letter with mailbox id `id` from the mailbox, and mount
 * the card registered for its kind; when none is registered yet, load the
 * app that declares the kind in its `mailKinds` and try again.
 *
 * Only the id comes from the program. The letter is the stored one, and it
 * is drawn only when its signed proof verifies against exactly the fields
 * the card is drawn from (the signer is the sender; name, subject, body and
 * kind are bound): a delivered letter, or one the user sent. A letter a
 * program wrote into the mail folder itself, a draft, or one changed after
 * it was signed gets no card, so no program can borrow another app's
 * trusted card (its Accept button) for a sender or an invite it made up.
 * Resolves to the disposer, or null when there is no card for the letter.
 */
export async function mountLetterPreview(
  host: Box,
  id: string,
  read: LetterReader = readStoredLetter,
): Promise<(() => void) | null> {
  const envelope = await read(id).catch(() => null);
  const kind = envelope?.kind;
  if (!envelope || !kind) return null;
  const { verifyMailProof } = await import("./internal/protocol.ts");
  if (!(await verifyMailProof(envelope).catch(() => false))) {
    console.warn("[mail] no card for a letter whose proof does not verify:", id);
    return null;
  }
  // The card is drawn from the fields just verified, as Mail shows them.
  const { publicEnvelope } = await import("./internal/mail-model.ts");
  const verified = publicEnvelope(envelope);
  const first = await mountPreview(host, kind, verified);
  if (first) return first;
  const owner = ownerOfKind(kind);
  if (!owner) return null;
  await ensureMailPreviewOwner(owner);
  return mountPreview(host, kind, verified);
}
