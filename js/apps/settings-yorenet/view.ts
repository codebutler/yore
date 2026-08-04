// Settings → YoreNet — Nostr section (npub, NIP-65 relays, Blossom upload audit
// + delete); Trystero prefs placeholder for later.

import {
  Window,
  Box,
  Span,
  Bold,
  Button,
  EmptyState,
  TextArea,
  signal,
  computed,
  each,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { listUploads, type UploadAuditRow } from "../../nostr/audit.ts";
import { blossomDelete, blossomServers } from "../../nostr/blossom.ts";
import { ensureNostr } from "../../nostr/ensure.ts";
import { userRelays, setUserRelays } from "../../nostr/relays.ts";
import { buildRelayList } from "../../chirp/nip.ts";
import { confirmDialog, alertDialog } from "../../dialog.ts";

export interface YoreNetSettingsView {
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

function yoreNetSettingsView(cx: ViewCx): { root: Window } & Omit<YoreNetSettingsView, "dispose"> {
  const rows = signal<UploadAuditRow[]>([]);
  const status = signal("");
  const npubHint = signal("loading…");
  const blossomHint = signal(blossomServers().join(", "));
  const relaysDraft = signal(userRelays().join("\n"));
  const empty = computed(() => rows.get().length === 0);

  async function refresh(): Promise<void> {
    status.set("");
    rows.set(await listUploads({ includeDeleted: true }));
    try {
      const h = await ensureNostr();
      npubHint.set(h.npub + (h.mock ? " (mock)" : ""));
    } catch (e) {
      npubHint.set("(identity unavailable)");
      console.warn("[settings-yorenet]", e);
    }
    blossomHint.set(blossomServers().join(", "));
    relaysDraft.set(userRelays().join("\n"));
  }

  async function onSaveRelays(): Promise<void> {
    const urls = relaysDraft
      .get()
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!urls.length) {
      await alertDialog("Add at least one wss:// relay URL.");
      return;
    }
    try {
      setUserRelays(urls);
      const h = await ensureNostr();
      await h.publish(buildRelayList(urls));
      status.set("Published relay list (NIP-65 kind 10002).");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      status.set("Relay publish failed: " + msg);
    }
    await refresh();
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
    try {
      await blossomDelete(row.id);
      status.set("Deleted on server (best-effort).");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      status.set("Delete failed: " + msg);
    }
    await refresh();
  }

  function sectionLabel(text: string) {
    return new Span().opacity(0.7).size(16).text(text);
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
          .child(new Bold().text(shortHash(row.sha256)).size(16))
          .child(
            new Span()
              .opacity(0.65)
              .size(14)
              .text(
                `${row.mime} · ${row.size} B · ${row.sourceApp} · ${formatWhen(row.uploadedAt)}` +
                  (deleted ? " · deleted" : ""),
              ),
          )
          .child(new Span().opacity(0.5).size(14).text(row.server)),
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

  const listHost = new Box().flexCol().gap(4).grow().minH(180);
  each(rows, uploadRow, listHost);
  listHost.child(new EmptyState("No uploads yet.").bindVisible(empty));

  const relaysInput = new TextArea()
    .rows(4)
    .placeholder("wss://relay.example.com\n(one per line)")
    .onInput((v: string) => relaysDraft.set(v));
  // Seed once; refresh() also rewrites the signal — bindValue isn't available
  // for two-arg TextArea, so set initial via a microtask after mount.
  queueMicrotask(() => {
    try {
      (relaysInput as { value?: (v: string) => unknown }).value?.(relaysDraft.get());
    } catch {
      /* */
    }
  });

  const root = new Window(cx.chrome)
    .flexCol()
    .gap(12)
    .p(14)
    .child(sectionLabel("Nostr"))
    .child(new Span().text("Public id (npub)").opacity(0.75).size(16))
    .child(new Box().child(new Span().bindText(npubHint).size(16)))
    .child(new Span().text("Relays (NIP-65)").opacity(0.75).size(16))
    .child(
      new Span()
        .opacity(0.65)
        .size(14)
        .text("Bootstrap + published kind 10002 list. One wss:// URL per line."),
    )
    .child(relaysInput)
    .child(new Button("Save & publish relays").onClick(() => void onSaveRelays()))
    .child(new Span().text("Blossom servers").opacity(0.75).size(16))
    .child(new Span().opacity(0.65).size(14).bindText(blossomHint))
    .child(new Span().text("Blossom uploads").opacity(0.75).size(16))
    .child(
      new Span()
        .opacity(0.75)
        .size(16)
        .text(
          "Audit log of media uploaded from this desktop (Blossom or same-origin fallback). Delete is best-effort per server.",
        ),
    )
    .child(listHost)
    .child(new Span().opacity(0.7).size(14).bindText(status))
    .child(sectionLabel("Trystero"))
    .child(
      new Span()
        .opacity(0.65)
        .size(16)
        .text("Live mesh (Buzz, collab, games) settings will appear here later."),
    );

  return { root, refresh };
}

export function buildYoreNetSettingsView(chrome: WindowChrome): YoreNetSettingsView {
  const { refresh, dispose } = mountView(chrome, (cx) => yoreNetSettingsView(cx));
  return { refresh, dispose };
}
