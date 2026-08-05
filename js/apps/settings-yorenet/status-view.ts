// Settings → YoreNet — Status tab: the fabric hero (state LED, state line,
// Connect/Disconnect — NO stat tiles; the live peers/rooms/traffic figures
// live ONLY in the shared StatusBar, per Eric 2026-08-05) plus this desktop's
// Nostr identity panel. Model ops live in ./store.ts; this file is widgets +
// signals only.

import {
  Box,
  Span,
  Bold,
  Button,
  Badge,
  Dot,
  Panel,
  Spacer,
  signal,
  computed,
  accent,
  fg,
  success,
  warn,
  monoFont,
  type ReadSignal,
} from "../../../sdk/gui/toolkit.ts";
import { onCleanup } from "../../../sdk/gui/view.ts";
import {
  networkState,
  peerStatsProp,
  ensureOnline,
  disconnect,
  getRelayCount,
} from "../../network/index.ts";
import { loadIdentity, formatBytes } from "./store.ts";

export interface StatusViewHandle {
  widget: Box;
  /** Fed to the shared StatusBar in view.ts — the ONLY place the live
   *  peers/rooms/sent/received figures render. */
  statusBarText: ReadSignal<string>;
  refresh(): Promise<void>;
}

export function buildStatusView(): StatusViewHandle {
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

  // ── hero: fabric status (no stat tiles — the StatusBar carries those) ──

  const connectBtn = new Button("Connect")
    .tint()
    .nowrap()
    .bindText(connectLabel)
    .onClick(() => onConnectToggle());

  const hero = new Box()
    .flexNone()
    .flexRow()
    .gap(10)
    .items("center")
    .padX(14)
    .padY(12)
    .bg(accent(0.08))
    .borderBottom(accent(0.25))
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
    .child(connectBtn);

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

  // ── status bar text (the ONLY place peers/rooms/traffic figures render) ──

  const statusBarText = computed(() => {
    const s = stats.get();
    if (fabricState.get() !== "online") {
      return fabricState.get() === "connecting" ? "Connecting to YoreNet…" : "Fabric offline";
    }
    return `Online — ${s.peerCount} peer${s.peerCount === 1 ? "" : "s"} · ${s.roomCount} room${s.roomCount === 1 ? "" : "s"} · sent ${formatBytes(s.txBytes)} · received ${formatBytes(s.rxBytes)}`;
  });

  const widget = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(hero)
    .child(new Box().flexCol().gap(10).grow().scrollY().padX(12).padY(10).child(identityPanel));

  return { widget, statusBarText, refresh };
}
