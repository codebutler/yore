// Settings → YoreNet view — the fabric control panel, system-level only. A
// live status hero (state LED, peer/room/traffic tiles, connect/disconnect)
// over the desktop's identity panel. App-level Nostr settings (relays,
// Blossom media) live with Chirp — today's sole consumer — under Profile →
// Settings…. Model ops live in ./store.ts; this file is widgets + signals
// only.

import {
  Window,
  Box,
  Span,
  Bold,
  Button,
  Badge,
  Dot,
  Panel,
  StatTile,
  StatusBar,
  Spacer,
  signal,
  computed,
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
import { loadIdentity, formatBytes } from "./store.ts";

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

  // ── identity state ──
  const npub = signal("");
  const npubMock = signal(false);

  async function refresh(): Promise<void> {
    try {
      const id = await loadIdentity();
      npub.set(id.npub);
      npubMock.set(id.mock);
    } catch (e) {
      npub.set("(identity unavailable)");
      console.warn("[settings-yorenet]", e);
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
    )
    .child(
      hint(
        "App-level Nostr settings (relays, Blossom media servers, uploads) " +
          "live in Chirp: Profile → Settings…",
      ),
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
    .child(new Box().flexCol().gap(10).grow().scrollY().padX(12).padY(10).child(identityPanel))
    .child(new StatusBar().flexNone().wFull().child(new Span().bindText(statusBarText)));

  return { root, refresh };
}

export function buildYoreNetSettingsView(chrome: WindowChrome): YoreNetSettingsView {
  const { refresh, dispose } = mountView(chrome, (cx) => yoreNetSettingsView(cx));
  return { refresh, dispose };
}
