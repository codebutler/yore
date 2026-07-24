// Settings → Nostr — upload audit log (+ stubs for npub / Blossom servers).
// DOM-free toolkit view. Delete will call Blossom DELETE once blossom.ts
// lands; until then we mark the audit row so the UI path is exercisable.

import {
  Window,
  Box,
  Span,
  Bold,
  Button,
  EmptyState,
  signal,
  computed,
  each,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { listUploads, markUploadDeleted, type UploadAuditRow } from "../../nostr/audit.ts";
import { confirmDialog } from "../../dialog.ts";

export interface NostrSettingsView {
  refresh(): Promise<void>;
  dispose(): void;
}

function shortHash(sha: string): string {
  if (sha.length <= 12) return sha;
  return sha.slice(0, 8) + "…" + sha.slice(-4);
}

function formatWhen(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

function nostrSettingsView(cx: ViewCx): { root: Window } & Omit<NostrSettingsView, "dispose"> {
  const rows = signal<UploadAuditRow[]>([]);
  const status = signal("");
  const npubHint = signal("npub (identity cutover pending)");
  const empty = computed(() => rows.get().length === 0);

  async function refresh(): Promise<void> {
    status.set("");
    rows.set(await listUploads({ includeDeleted: true }));
  }

  async function onDelete(row: UploadAuditRow): Promise<void> {
    if (row.deletedAt) return;
    const ok = await confirmDialog(
      "Delete this blob from the Blossom server?\n\n" +
        "This only removes the file on that server. Copies on other servers " +
        "and Nostr notes that still link the hash may remain.",
      { title: "Delete upload", okLabel: "Delete" },
    );
    if (!ok) return;
    // Phase 1 blossom client will replace this local-only mark.
    status.set("Blossom delete client not wired yet — marking audit row only.");
    await markUploadDeleted(row.id);
    await refresh();
  }

  function sectionLabel(text: string) {
    return new Span().opacity(0.7).size(12).text(text);
  }

  function uploadRow(row: UploadAuditRow) {
    const deleted = !!row.deletedAt;
    return new Box()
      .flexRow()
      .gap(8)
      .items("center")
      .padY(6)
      .child(
        new Box()
          .flexCol()
          .gap(2)
          .grow()
          .child(new Bold().text(shortHash(row.sha256)).size(13))
          .child(
            new Span()
              .opacity(0.65)
              .size(11)
              .text(
                `${row.mime} · ${row.size} B · ${row.sourceApp} · ${formatWhen(row.uploadedAt)}` +
                  (deleted ? " · deleted" : ""),
              ),
          )
          .child(new Span().opacity(0.5).size(10).text(row.server)),
      )
      .child(
        new Button(deleted ? "Deleted" : "Delete")
          .tint()
          .disabled(deleted)
          .onClick(() => {
            void onDelete(row);
          }),
      );
  }

  const listHost = new Box().flexCol().gap(4).grow().minH(200);
  each(rows, uploadRow, listHost);
  listHost.child(new EmptyState("No uploads yet.").bindVisible(empty));

  const root = new Window(cx.chrome)
    .flexCol()
    .gap(12)
    .p(14)
    .child(sectionLabel("Identity"))
    .child(new Span().text("Public id").opacity(0.75).size(12))
    .child(new Box().child(new Span().bindText(npubHint).size(12)))
    .child(sectionLabel("Uploads"))
    .child(
      new Span()
        .opacity(0.75)
        .size(12)
        .text("Blossom uploads from this desktop. Delete is best-effort per server."),
    )
    .child(listHost)
    .child(new Span().opacity(0.7).size(11).bindText(status));

  return { root, refresh };
}

export function buildNostrSettingsView(chrome: WindowChrome): NostrSettingsView {
  const { refresh, dispose } = mountView(chrome, (cx) => nostrSettingsView(cx));
  return { refresh, dispose };
}
