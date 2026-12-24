// remote-picker.ts — the "Remote…" server chooser. A dialog listing the
// computers currently announcing a shell on the YoreNet lobby, plus a manual
// pubkey field for a peer that isn't announcing (or is announcing from a
// room this machine can't see yet).
//
// It NEVER auto-connects. The previous behavior — connect straight to
// roster[0] whenever exactly one peer was announcing — dialed whichever
// stranger happened to be the only one serving, since `yore-shell` is a
// single global Trystero room with no pairing: "one result" is not "my
// computer".
// Opening a shell on someone else's machine is not a thing to do implicitly,
// and it also made a bad roster entry impossible to diagnose (the failure
// surfaced as a validator error from a key the user never typed).
//
// The roster is live while the dialog is open (TOPIC_ROSTER_CHANGED), so a
// peer that finishes joining a second after the dialog opens appears in the
// list without a re-open, and one that goes stale drops out of it.

import { plainName } from "../../sdk/std/plain-name.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { signal, computed, effect } from "../../sdk/std/signal.ts";
import {
  Box,
  Input,
  Notice,
  foregroundColor as fg,
  inputColor as input,
  type ListViewItem,
  Text,
  ListView,
} from "../../sdk/gui/toolkit.ts";

/** 64 lowercase hex — the one shape openRemoteSession accepts. */
const PUBKEY_RE = /^[0-9a-f]{64}$/;

interface ServerRow {
  hostname: string;
  pubkey: string;
  /** What is said of a computer that has not proven its key. */
  unproven?: string;
}

/**
 * Ask the user which computer to open a shell on. Resolves to a 64-hex
 * system pubkey, or null if they cancelled / picked nothing.
 */
export async function pickRemoteServer(parent: Window | null = null): Promise<string | null> {
  const servers = signal<ServerRow[]>([]);
  const clicked = signal<string | null>(null);
  const typed = signal<string>("");

  // The live selection is DERIVED, not stored: a peer that drops out of the
  // roster while the dialog is open (the lobby sweeps 45s-stale entries) must
  // stop being selected, or the row vanishes while Connect stays armed with an
  // invisible choice — a 5s wait ending in `remote: peer not found`. Deriving
  // it means the row highlight and the button agree by construction, with no
  // cleanup step to forget.
  const selected = computed(() => {
    const pick = clicked.get();
    if (!pick) return null;
    return servers.get().some((s) => s.pubkey === pick) ? pick : null;
  });

  // The chosen key: an explicit list selection, else whatever's typed. Both
  // feed one validity check so the Connect button can't dispatch a value the
  // client would only reject.
  const chosen = computed(() => {
    const pick = selected.get();
    if (pick) return pick;
    return typed.get().trim().toLowerCase();
  });
  const valid = computed(() => PUBKEY_RE.test(chosen.get()));

  let refresh = () => {};
  let rosterTopic = "";
  try {
    const { listRemoteShells, listUnprovenShells } =
      await import("../../sdk/system/shell-server/p2p-client.ts");
    const { ensureOnline } = await import("../../sdk/system/yorenet.ts");
    const {
      start: startLobby,
      isStarted,
      TOPIC_ROSTER_CHANGED,
    } = await import("../../sdk/system/shell-server/lobby.ts");
    rosterTopic = TOPIC_ROSTER_CHANGED;
    refresh = () => {
      servers.set([
        ...listRemoteShells().map(({ hostname, pubkey }) => ({ hostname, pubkey })),
        ...listUnprovenShells(),
      ]);
    };
    await ensureOnline().catch(() => {});
    if (!isStarted()) await startLobby().catch(() => {});
    refresh();
  } catch {
    /* offline / lobby unavailable — the manual field still works */
  }

  const items = computed<ListViewItem<string>[]>(() =>
    servers.get().map((s) => ({
      id: s.pubkey,
      // No name is long enough to push the key out.
      label: plainName(s.hostname, 24),
      detail: `${s.pubkey.slice(0, 12)}…${s.unproven ? ` · ${s.unproven}` : ""}`,
      ...(s.unproven ? { muted: true } : {}),
    })),
  );

  const list = new ListView<string>()
    .bindRows(items)
    .bindValue(selected)
    .empty("No computers are announcing a shell.")
    .onChange((id) => {
      if (typeof id !== "string") return;
      clicked.set(id);
      typed.set("");
    })
    .h(132)
    .scrollY()
    .background(input())
    .border(fg(0.25));

  const manual = new Input()
    .placeholder("64 hex characters")
    .maxLen(64)
    .bindValue(typed)
    .onInput((v) => {
      typed.set(v);
      // Typing is an explicit override of the list choice.
      if (v.trim()) clicked.set(null);
    });

  const notice = new Notice()
    .padX(8)
    .padY(6)
    .size(14)
    .child(
      new Text(
        "The other computer must have Settings ▸ Sharing ▸ “Allow remote shell” on, " +
          "and someone there has to approve the connection.",
      ).style("inline"),
    );
  const body = new Box()
    .flexCol()
    .gap(8)
    .w(400)
    .child(new Text().text("Open a shell on:"))
    .child(list)
    .child(new Text().text("Or connect by pubkey:").foreground(fg(0.6)))
    .child(manual)
    .child(notice);

  // Opened from a terminal window's "+" menu, so it sheets onto that window.
  const dlg = customDialog({
    parent,
    title: "Remote shell",
    body,
    okLabel: "Connect",
    cancelLabel: "Cancel",
    primaryEnabled: false,
  });

  // The dialog is live the moment customDialog returns: drive the Connect
  // button off the validity computed.
  const stopValidity = effect(() => {
    dlg.setPrimaryEnabled(valid.get());
  });

  const unsubRoster = rosterTopic
    ? busOn(rosterTopic, () => {
        refresh();
      })
    : () => {};

  try {
    const ok = await dlg.result();
    // Enter resolves the dialog even with Connect disabled — re-check.
    if (!ok || !valid.get()) return null;
    return chosen.get();
  } finally {
    unsubRoster();
    stopValidity();
  }
}
