// Settings → YoreNet view — the fabric control panel, system-focused. A live
// status hero (state LED, peer/room/traffic tiles, connect/disconnect) over
// two panels: the desktop's identity key and the Nostr relay list (NIP-65
// editor + publish). Blossom media settings live with Chirp — today's sole
// Blossom consumer. Model ops live in ./store.ts; this file is widgets +
// signals only.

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
import {
  loadIdentity,
  loadRelays,
  defaultRelays,
  normalizeRelayUrl,
  publishRelays,
  formatBytes,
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

  // ── identity + relay state ──
  const npub = signal("");
  const npubMock = signal(false);
  const relays = signal<string[]>(loadRelays());
  const relaysSaved = signal<string[]>(loadRelays());
  const relayStatus = signal("");
  const relayError = signal("");
  const relaysDirty = computed(() => {
    const a = relays.get();
    const b = relaysSaved.get();
    return a.length !== b.length || a.some((u, i) => u !== b[i]);
  });

  async function refresh(): Promise<void> {
    relayStatus.set("");
    relayError.set("");
    relays.set(loadRelays());
    relaysSaved.set(loadRelays());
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

  // ── identity panel ──

  const copyNpubBtn = new Button("Copy")
    .tint()
    .nowrap()
    .bindDisabled(computed(() => !npub.get().startsWith("npub")))
    .onClick(() => void copyText(npub.get(), copyNpubBtn));

  const identityPanel = new Panel("This desktop's identity")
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
        "The system identity key, created at Log On. Everything this desktop " +
          "publishes — presence, mail, posts — is signed by it; on Nostr it " +
          "appears as this npub.",
      ),
    );

  // ── relays panel ──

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

  const relaysPanel = new Panel("Nostr relays")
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
    )
    .child(
      hint(
        "Where Nostr-speaking apps (Chirp today) publish and listen for this " +
          "identity. The list itself is published as NIP-65 (kind 10002) so " +
          "peers know where to reach you.",
      ),
    );

  const relaysActions = new Box()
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
      new Box()
        .flexCol()
        .gap(10)
        .grow()
        .scrollY()
        .padX(12)
        .padY(10)
        .child(identityPanel)
        .child(relaysPanel)
        .child(relaysActions)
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
        ),
    )
    .child(new StatusBar().flexNone().wFull().child(new Span().bindText(statusBarText)));

  return { root, refresh };
}

export function buildYoreNetSettingsView(chrome: WindowChrome): YoreNetSettingsView {
  const { refresh, dispose } = mountView(chrome, (cx) => yoreNetSettingsView(cx));
  return { refresh, dispose };
}
