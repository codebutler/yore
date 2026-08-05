// Settings → YoreNet view — the fabric control panel. A live status hero
// (state LED, peer/room/traffic tiles, connect/disconnect) over three tabs:
// Identity (npub + Blossom servers), Relays (NIP-65 list editor + publish),
// Media (Blossom upload audit + best-effort delete). Model ops live in
// ./store.ts; this file is widgets + signals only.

import {
  Window,
  Box,
  Span,
  Bold,
  Button,
  IconButton,
  Badge,
  Notice,
  Dot,
  Panel,
  StatTile,
  StatusBar,
  EmptyState,
  Tabs,
  Input,
  Spacer,
  signal,
  computed,
  each,
  accent,
  fg,
  success,
  warn,
  monoFont,
  bgWindow,
  type ReadSignal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../sdk/gui/view.ts";
import {
  networkState,
  peerStatsProp,
  ensureOnline,
  disconnect,
  getRelayCount,
} from "../../network/index.ts";
import { confirmDialog } from "../../dialog.ts";
import {
  loadIdentity,
  loadRelays,
  defaultRelays,
  loadBlossomServers,
  normalizeRelayUrl,
  publishRelays,
  loadUploads,
  deleteUpload,
  shortHash,
  formatBytes,
  formatWhen,
  type UploadAuditRow,
} from "./store.ts";

export interface YoreNetSettingsView {
  refresh(): Promise<void>;
  dispose(): void;
}

function yoreNetSettingsView(cx: ViewCx): { root: Window } & Omit<YoreNetSettingsView, "dispose"> {
  // ── fabric state (live, bus-fed) ──
  const fabricState = signal(networkState.get());
  const stats = signal(peerStatsProp.get());
  const relayCount = signal(getRelayCount());
  onCleanup(
    networkState.on((next) => {
      fabricState.set(next);
      relayCount.set(getRelayCount());
    }),
  );
  onCleanup(
    peerStatsProp.on((next) => {
      stats.set(next);
      relayCount.set(getRelayCount());
    }),
  );

  const online = computed(() => fabricState.get() === "online");
  const stateLabel = computed(() => {
    switch (fabricState.get()) {
      case "online": {
        const r = relayCount.get();
        return r ? `Online — ${r} signaling relay${r === 1 ? "" : "s"}` : "Online";
      }
      case "connecting":
        return "Connecting…";
      default:
        return "Offline — connects on demand";
    }
  });
  const dotColor = computed(() => {
    switch (fabricState.get()) {
      case "online":
        return success(1);
      case "connecting":
        return warn(1);
      default:
        return fg(0.25);
    }
  });
  const connectLabel = computed(() => {
    switch (fabricState.get()) {
      case "online":
        return "Disconnect";
      case "connecting":
        return "Cancel";
      default:
        return "Connect";
    }
  });

  function onConnectToggle(): void {
    if (fabricState.get() === "offline") {
      ensureOnline().catch(() => {
        /* narrated on the bus (tray toast) */
      });
    } else {
      void disconnect();
    }
  }

  // ── nostr-side state ──
  const tab = signal("identity");
  const npub = signal("");
  const npubMock = signal(false);
  const blossom = signal<string[]>(loadBlossomServers());
  const relays = signal<string[]>(loadRelays());
  const relaysSaved = signal<string[]>(loadRelays());
  const relayStatus = signal("");
  const relayError = signal("");
  const uploads = signal<UploadAuditRow[]>([]);
  const uploadStatus = signal("");
  const uploadsEmpty = computed(() => uploads.get().length === 0);
  const relaysDirty = computed(() => {
    const a = relays.get();
    const b = relaysSaved.get();
    return a.length !== b.length || a.some((u, i) => u !== b[i]);
  });

  async function refresh(): Promise<void> {
    relayStatus.set("");
    relayError.set("");
    uploadStatus.set("");
    relays.set(loadRelays());
    relaysSaved.set(loadRelays());
    blossom.set(loadBlossomServers());
    uploads.set(await loadUploads());
    try {
      const id = await loadIdentity();
      npub.set(id.npub);
      npubMock.set(id.mock);
    } catch (e) {
      npub.set("(identity unavailable)");
      console.warn("[settings-yorenet]", e);
    }
  }

  // ── actions ──

  function addRelay(raw: string): void {
    relayError.set("");
    relayStatus.set("");
    const url = normalizeRelayUrl(raw);
    if (!url) {
      relayError.set("Enter a wss:// relay URL.");
      return;
    }
    if (relays.get().includes(url)) {
      relayError.set("That relay is already listed.");
      return;
    }
    relays.set([...relays.get(), url]);
    relayInput.clear();
  }

  function removeRelay(url: string): void {
    relayError.set("");
    relayStatus.set("");
    relays.set(relays.get().filter((u) => u !== url));
  }

  async function onPublishRelays(): Promise<void> {
    relayError.set("");
    relayStatus.set("");
    const urls = relays.get();
    if (!urls.length) {
      relayError.set("Keep at least one relay.");
      return;
    }
    try {
      await publishRelays(urls);
      relaysSaved.set([...urls]);
      relayStatus.set("Saved & published to the network (NIP-65).");
    } catch (e) {
      relayError.set("Publish failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  async function onDeleteUpload(row: UploadAuditRow): Promise<void> {
    if (row.deletedAt) return;
    const ok = await confirmDialog(
      "Ask the Blossom server to delete this blob?\n\n" +
        "This only removes the copy on that server. Other servers and notes " +
        "that link the hash may keep it alive.",
      { title: "Delete upload", okLabel: "Delete" },
    );
    if (!ok) return;
    try {
      await deleteUpload(row);
      uploadStatus.set("Deleted on server (best-effort).");
    } catch (e) {
      uploadStatus.set("Delete failed: " + (e instanceof Error ? e.message : String(e)));
    }
    uploads.set(await loadUploads());
  }

  async function copyText(text: string, btn: Button): Promise<void> {
    if (!text) return;
    const nav = globalThis.navigator as { clipboard?: { writeText(s: string): Promise<void> } };
    try {
      await nav.clipboard?.writeText(text);
    } catch (e) {
      console.warn("[settings-yorenet] clipboard:", e);
      return;
    }
    btn.text("Copied!").disabled(true);
    setTimeout(() => btn.text("Copy").disabled(false), 1200);
  }

  // ── shared little builders ──

  const hint = (text: string) => new Span().size(14).color(fg(0.55)).lineHeight(1.35).text(text);

  const heroTile = (label: string, value: ReadSignal<string>) => {
    const t = new StatTile(label, value);
    t.grow().bg(bgWindow()).border(accent(0.25)).padY(7);
    t.valueWidget.size(18);
    return t;
  };

  // ── hero: fabric status ──

  const connectBtn = new Button("Connect")
    .tint()
    .nowrap()
    .bindText(connectLabel)
    .onClick(() => onConnectToggle());

  const hero = new Box()
    .flexNone()
    .flexCol()
    .gap(10)
    .padX(14)
    .padY(12)
    .bg(accent(0.08))
    .borderBottom(accent(0.25))
    .child(
      new Box()
        .flexRow()
        .gap(10)
        .items("center")
        .child(
          new Dot(11).bindColor(dotColor).bindStyle(
            "box-shadow",
            computed(() =>
              online.get()
                ? `0 0 8px ${success(0.6)}, 0 0 0 2px ${success(0.25)}`
                : `inset 0 0 0 1px ${fg(0.2)}`,
            ),
          ),
        )
        .child(
          new Box()
            .flexCol()
            .gap(1)
            .child(new Bold().size(18).letterSpacing(0.04).text("YoreNet Fabric"))
            .child(new Span().size(14).color(fg(0.6)).bindText(stateLabel)),
        )
        .child(new Spacer())
        .child(connectBtn),
    )
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .child(
          heroTile(
            "Peers",
            computed(() => String(stats.get().peerCount)),
          ),
        )
        .child(
          heroTile(
            "Rooms",
            computed(() => String(stats.get().roomCount)),
          ),
        )
        .child(
          heroTile(
            "Sent",
            computed(() => formatBytes(stats.get().txBytes)),
          ),
        )
        .child(
          heroTile(
            "Received",
            computed(() => formatBytes(stats.get().rxBytes)),
          ),
        ),
    );

  // ── Identity tab ──

  const copyNpubBtn = new Button("Copy")
    .tint()
    .nowrap()
    .bindDisabled(computed(() => !npub.get().startsWith("npub")))
    .onClick(() => void copyText(npub.get(), copyNpubBtn));

  const identityPanel = new Box()
    .flexCol()
    .gap(10)
    .grow()
    .scrollY()
    .padX(12)
    .padY(10)
    .bindVisible(computed(() => tab.get() === "identity"))
    .child(
      new Panel("Nostr identity")
        .gap(8)
        .child(
          new Box()
            .flexRow()
            .gap(8)
            .items("start")
            .child(
              new Span()
                .grow()
                .minW(0)
                .font(monoFont())
                .size(14)
                .lineHeight(1.4)
                .wordBreak("break-all")
                .color(fg(0.9))
                .bindText(computed(() => npub.get() || "loading…")),
            )
            .child(new Badge().text("mock").bg(warn(0.3)).mT(2).bindVisible(npubMock))
            .child(copyNpubBtn.flexNone()),
        )
        .child(
          hint(
            "Your public key on the Nostr network. Chirp posts and media uploads are signed by this identity.",
          ),
        ),
    )
    .child(
      new Panel("Blossom media servers")
        .gap(6)
        .child(
          each(blossom, (url) =>
            new Box()
              .flexRow()
              .gap(8)
              .items("center")
              .padY(2)
              .child(new Dot(6).bg(accent(0.7)))
              .child(new Span().font(monoFont()).size(14).color(fg(0.85)).text(url)),
          ).flexCol(),
        )
        .child(
          hint(
            "Media you attach is uploaded to these servers (BUD-02), addressed by its content hash.",
          ),
        ),
    );

  // ── Relays tab ──

  const relayInput = new Input()
    .placeholder("wss://relay.example.com")
    .font(monoFont())
    .size(14)
    .onEnter((v) => addRelay(v));

  const relayRow = (url: string) =>
    new Box()
      .flexRow()
      .gap(8)
      .items("center")
      .padY(4)
      .padX(2)
      .borderBottom(fg(0.08))
      .hover((s) => s.bg(accent(0.06)))
      .child(new Dot(6).bindColor(computed(() => (online.get() ? success(0.9) : accent(0.6)))))
      .child(new Span().grow().minW(0).font(monoFont()).size(14).color(fg(0.9)).text(url))
      .child(new IconButton("close", "Remove relay").iconSize(12).onClick(() => removeRelay(url)));

  const relaysPanel = new Box()
    .flexCol()
    .gap(10)
    .grow()
    .scrollY()
    .padX(12)
    .padY(10)
    .bindVisible(computed(() => tab.get() === "relays"))
    .child(
      hint(
        "Relays carry your posts and messages. The list is published to the network (NIP-65, kind 10002) so peers know where to reach you.",
      ),
    )
    .child(
      new Panel("Relay list")
        .gap(6)
        .child(each(relays, relayRow).flexCol())
        .child(
          new Box()
            .flexRow()
            .gap(8)
            .mT(4)
            .child(relayInput)
            .child(
              new Button("Add")
                .tint()
                .nowrap()
                .onClick(() => addRelay(relayInput.getValue())),
            ),
        ),
    )
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .items("center")
        .child(
          new Button("Save & Publish")
            .nowrap()
            .bindDisabled(computed(() => !relaysDirty.get()))
            .onClick(() => void onPublishRelays()),
        )
        .child(
          new Button("Reset to Defaults")
            .tint()
            .nowrap()
            .onClick(() => {
              relayError.set("");
              relayStatus.set("");
              relays.set(defaultRelays());
            }),
        )
        .child(
          new Span()
            .size(13)
            .color(fg(0.5))
            .italic()
            .text("unpublished changes")
            .bindVisible(relaysDirty),
        ),
    )
    .child(
      new Notice("info")
        .size(14)
        .padY(4)
        .padX(8)
        .bindText(relayStatus)
        .bindVisible(computed(() => !!relayStatus.get())),
    )
    .child(
      new Notice("error")
        .size(14)
        .padY(4)
        .padX(8)
        .bindText(relayError)
        .bindVisible(computed(() => !!relayError.get())),
    );

  // ── Media tab ──

  const uploadRow = (row: UploadAuditRow) => {
    const deleted = !!row.deletedAt;
    return new Box()
      .flexRow()
      .gap(10)
      .items("center")
      .padY(7)
      .padX(2)
      .borderBottom(fg(0.08))
      .opacity(deleted ? 0.55 : 1)
      .child(
        new Box()
          .flexCol()
          .gap(2)
          .grow()
          .minW(0)
          .child(
            new Box()
              .flexRow()
              .gap(6)
              .items("center")
              .child(new Bold().font(monoFont()).size(14).text(shortHash(row.sha256)))
              .child(deleted ? new Badge().text("deleted").bg(fg(0.15)) : new Span()),
          )
          .child(
            new Span()
              .size(13)
              .color(fg(0.6))
              .text(
                `${row.mime} · ${formatBytes(row.size)} · ${row.sourceApp} · ${formatWhen(row.uploadedAt)}`,
              ),
          )
          .child(new Span().size(12).color(fg(0.45)).font(monoFont()).text(row.server)),
      )
      .child(
        new Button(deleted ? "Deleted" : "Delete")
          .tint()
          .nowrap()
          .disabled(deleted)
          .onClick(() => void onDeleteUpload(row)),
      );
  };

  const uploadsList = each(uploads, uploadRow).flexCol().grow().minH(120);
  uploadsList.child(new EmptyState("No uploads yet.").bindVisible(uploadsEmpty));

  const mediaPanel = new Box()
    .flexCol()
    .gap(8)
    .grow()
    .scrollY()
    .padX(12)
    .padY(10)
    .bindVisible(computed(() => tab.get() === "media"))
    .child(
      hint(
        "Every media upload from this desktop is logged here. Delete asks the hosting server to drop its copy — best-effort; other servers may keep theirs.",
      ),
    )
    .child(uploadsList)
    .child(
      new Span()
        .size(13)
        .color(accent(0.9))
        .bindText(uploadStatus)
        .bindVisible(computed(() => !!uploadStatus.get())),
    );

  // ── assembly ──

  const statusBarText = computed(() => {
    const s = stats.get();
    if (fabricState.get() !== "online") {
      return fabricState.get() === "connecting" ? "Connecting to YoreNet…" : "Fabric offline";
    }
    return `Online — ${s.peerCount} peer${s.peerCount === 1 ? "" : "s"} · ${s.roomCount} room${s.roomCount === 1 ? "" : "s"} · sent ${formatBytes(s.txBytes)} · received ${formatBytes(s.rxBytes)}`;
  });

  const root = new Window(cx.chrome)
    .fill()
    .clip()
    .size(16)
    .color(fg(0.9))
    .child(hero)
    .child(
      new Tabs(
        [
          { value: "identity", label: "Identity" },
          { value: "relays", label: "Relays" },
          { value: "media", label: "Media" },
        ],
        tab,
      )
        .flexNone()
        .padT(10)
        .padX(12)
        .padB(0),
    )
    .child(identityPanel)
    .child(relaysPanel)
    .child(mediaPanel)
    .child(new StatusBar().flexNone().wFull().child(new Span().bindText(statusBarText)));

  return { root, refresh };
}

export function buildYoreNetSettingsView(chrome: WindowChrome): YoreNetSettingsView {
  const { refresh, dispose } = mountView(chrome, (cx) => yoreNetSettingsView(cx));
  return { refresh, dispose };
}
