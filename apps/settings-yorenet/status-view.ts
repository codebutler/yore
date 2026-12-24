// Settings → YoreNet — Status tab: the fabric hero (state LED, state line,
// Connect/Disconnect — NO stat tiles; the live peers/rooms/traffic figures
// live ONLY in the shared StatusBar, per Eric 2026-08-05), the Computer Name
// card (folded in from the retired Sharing app — it fronts every service,
// not just File Sharing), and this desktop's Nostr identity panel. Model ops
// live in ./store.ts; this file is widgets + signals only.

import { signal, computed, type ReadSignal } from "../../sdk/std/signal.ts";
import {
  Box,
  Button,
  Checkbox,
  Badge,
  Icon,
  Input,
  Spacer,
  accentColor as accent,
  foregroundColor as fg,
  successColor as success,
  warningColor as warn,
  autoLength,
  Style,
  Text,
  Frame,
} from "../../sdk/gui/toolkit.ts";
import { onCleanup } from "../../sdk/gui/view.ts";
import { getAutoConnect, setAutoConnect } from "../../sdk/system/yorenet.ts";
import { getTurnServer, setTurnServer, clearTurnServer } from "../../sdk/system/yorenet-turn.ts";
import { getIdentity } from "../../sdk/system/neighbors/identity.ts";
import { randomHostname } from "../../sdk/system/neighbors/hostnames.ts";
import { yoreNetAway, yoreNetConnection } from "../../sdk/system/yorenet-connection.ts";
import { loadIdentity, formatBytes } from "./store.ts";
import { setComputerName as saveComputerName } from "../../sdk/system/sharing.ts";
import { confirmMacWritesStop } from "../../sdk/system/appletalk.ts";
import { confirmSmbWritesStop } from "../../sdk/system/smb.ts";

export interface StatusViewHandle {
  widget: Box;
  /** Fed to the shared StatusBar in view.ts — the ONLY place the live
   *  peers/rooms/sent/received figures render. */
  statusBarText: ReadSignal<string>;
  /** Register the ONE listener for transient status messages (Saved. …) —
   *  view.ts surfaces them in the shared StatusBar. */
  onNotice(fn: (text: string) => void): void;
  refresh(): Promise<void>;
}

export function buildStatusView(): StatusViewHandle {
  // ── fabric state (live, bus-fed) ──
  const connection = yoreNetConnection();
  const now = signal(connection.read());
  const fabricState = computed(() => now.get().state);
  const relayCount = computed(() => now.get().relays);
  onCleanup(
    connection.subscribe(() => {
      now.set(connection.read());
    }),
  );

  const online = computed(() => fabricState.get() === "online");
  const stateLabel = computed(() => {
    switch (fabricState.get()) {
      case "online": {
        const r = relayCount.get();
        return r
          ? `Online — ${String(r)} signaling relay${r === 1 ? "" : "s"}`
          : "Reconnecting — no signaling relay answers";
      }
      case "connecting":
        return "Connecting…";
      default:
        return now.get().error ? `Offline — ${now.get().error}` : "Offline — connects on demand";
    }
  });
  const dotColor = computed(() => {
    switch (fabricState.get()) {
      case "online":
        return relayCount.get() ? success(1) : warn(1);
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
      connection.connect().catch(() => {
        /* the state says why (and the tray's toast) */
      });
    } else {
      void connection.disconnect();
    }
  }

  // ── identity state ──
  const npub = signal("");
  const npubMock = signal(false);

  // ── transient status (Saved. / …) ──
  let noticeListener: ((text: string) => void) | null = null;
  function notify(text: string): void {
    noticeListener?.(text);
  }

  // Declared here (above refresh(), which reads it) rather than down with
  // the rest of the Computer Name card widgets — refresh() would otherwise
  // read `hostInput` before its `const` initializer runs were the call order
  // ever to change (a TDZ footgun, since function declarations hoist but
  // `const` bindings don't).
  // NOTE the classic sheet's `.yore-sharing-hostname` face rules (13px
  // inherit font, 5px 8px padding, accent-.06 bg) were DEAD — base.css's
  // `input[type="text"]` (0-1-1) outranked the class (0-1-0) — so the real
  // rendering was the base control face: 14px VT323, 4px 6px padding,
  // --bg-input. Mirror what actually painted, not the dead declarations.
  const hostInput = new Input()
    .size(16)
    .h(autoLength())
    .padY(4)
    .padX(6)
    .foreground(fg(0.9))
    .maxLen(64)
    .spellcheck(false)
    .autocomplete("off")
    .focusStyle(new Style().background(accent(0.12)).focusRing())
    .onEnter(() => void saveHostname());

  const turnUrl = new Input()
    .wFull()
    .placeholder("turns:relay.example.com:443?transport=tcp")
    .spellcheck(false)
    .autocomplete("off");
  const turnUser = new Input().wFull().placeholder("Username").autocomplete("off");
  const turnPassword = new Input().wFull().password().placeholder("Password").autocomplete("off");
  const turnConfigured = signal(false);

  function saveTurn(): void {
    const previous = getTurnServer();
    const url = turnUrl.getValue().trim();
    const username = turnUser.getValue().trim();
    const password =
      turnPassword.getValue() ||
      (previous?.urls === url && previous.username === username ? previous.credential : "");
    const error = setTurnServer({ urls: url, username, credential: password });
    if (error) {
      notify(error);
      return;
    }
    turnPassword.value("");
    turnConfigured.set(true);
    notify("TURN server saved. Reconnect YoreNet to apply.");
  }

  function removeTurn(): void {
    clearTurnServer();
    turnUrl.value("");
    turnUser.value("");
    turnPassword.value("");
    turnConfigured.set(false);
    notify("TURN server removed. Reconnect YoreNet to apply.");
  }

  async function saveHostname(): Promise<void> {
    // A new name restarts the AppleShare server: ask first if a Mac is
    // copying a file here (the copy would be cut off).
    const next = hostInput.getValue().trim();
    if (
      next &&
      next !== (await getIdentity()).hostname &&
      (!(await confirmMacWritesStop("Rename")) || !(await confirmSmbWritesStop("Rename")))
    )
      return;
    const result = await saveComputerName(hostInput.getValue());
    if (result === "empty") {
      notify("Name cannot be empty.");
      hostInput.focus();
      return;
    }
    notify("Saved.");
  }

  async function refresh(): Promise<void> {
    autoConnect.checked(getAutoConnect());
    const turn = getTurnServer();
    turnUrl.value(turn?.urls ?? "");
    turnUser.value(turn?.username ?? "");
    turnPassword.value("");
    turnConfigured.set(Boolean(turn));
    try {
      const id = await loadIdentity();
      npub.set(id.npub);
      npubMock.set(id.mock);
    } catch (e) {
      npub.set("(identity unavailable)");
      console.warn("[settings-yorenet]", e);
    }
    const netFsId = await getIdentity();
    hostInput.value(netFsId.hostname);
  }

  function copyText(text: string, btn: Button): void {
    if (!text) return;
    btn.writeClipboard(text);
    btn.text("Copied!").enabled(false);
    setTimeout(() => btn.text("Copy").enabled(true), 1200);
  }

  // ── shared little builders ──

  const hint = (text: string) =>
    new Text().style("inline").size(14).foreground(fg(0.55)).lineHeight(1.35).text(text);

  // ── hero: fabric status (no stat tiles — the StatusBar carries those) ──

  const connectBtn = new Button()
    .text("Connect")
    .tint()
    .nowrap()
    .bindText(connectLabel)
    .onClick(() => {
      onConnectToggle();
    });

  const hero = new Box()
    .flexNone()
    .flexRow()
    .gap(10)
    .items("center")
    .padX(14)
    .padY(12)
    .background(accent(0.08))
    .borderBottom(accent(0.25))
    .child(
      new Badge()
        .dot(11)
        .bindLight(dotColor)
        .bindShadows(
          computed(() =>
            online.get()
              ? [
                  { offsetX: 0, offsetY: 0, blur: 8, spread: 0, color: success(0.6) },
                  { offsetX: 0, offsetY: 0, blur: 0, spread: 2, color: success(0.25) },
                ]
              : [{ offsetX: 0, offsetY: 0, blur: 0, spread: 1, color: fg(0.2), inset: true }],
          ),
        ),
    )
    .child(
      new Box()
        .flexCol()
        .gap(1)
        .child(new Text().style("bold").size(18).letterSpacing(0.04).text("YoreNet Fabric"))
        .child(new Text().style("inline").size(14).foreground(fg(0.6)).bindText(stateLabel)),
    )
    .child(new Spacer())
    .child(connectBtn);

  const autoConnect = new Checkbox("Automatically connect to YoreNet on boot")
    .checked(getAutoConnect())
    .onChange(setAutoConnect);

  const startupPanel = new Frame("Startup")
    .gap(6)
    .child(autoConnect)
    .child(hint("Applies on the next boot. Apps can still connect when needed."));
  const away = yoreNetAway();
  if (away) {
    const goOn = new Checkbox("Go on with sync and the web site after I log out").enabled(false);
    const show = () =>
      away.read().then(
        (on) => {
          goOn.checked(on).enabled(true);
        },
        (error: unknown) => {
          console.warn("[settings-yorenet]", error);
        },
      );
    goOn.onChange((on) => {
      goOn.enabled(false);
      away
        .set(on)
        .catch((error: unknown) => {
          notify(error instanceof Error ? error.message : String(error));
        })
        .then(show)
        .catch(() => {});
    });
    void show();
    startupPanel
      .child(goOn)
      .child(
        hint(
          "Also from when the computer starts, before anybody logs in. Shared folders, the shell and the desktop stay out of reach until you log in.",
        ),
      )
      .child(hint("Other background services of yours keep running then, too."));
  }

  const turnPanel = new Frame("TURN relay")
    .gap(6)
    .child(hint("Use your own TURN server when direct connections cannot reach another desktop."))
    .child(turnUrl)
    .child(turnUser)
    .child(turnPassword)
    .child(
      new Box()
        .flexRow()
        .gap(6)
        .child(new Button().text("Save").tint().onClick(saveTurn))
        .child(new Button().text("Remove").bindEnabled(turnConfigured).onClick(removeTurn)),
    )
    .child(hint("Stored on this computer. Reconnect YoreNet to apply changes."));

  // ── computer name (folded in from the retired Sharing app) ──
  // hostInput + saveHostname are declared above, near refresh().

  function shuffleHostname(): void {
    hostInput.value(randomHostname()).selectAll();
  }

  const shuffleBtn = new Button()
    .tint()
    .flexRow()
    .justify("center")
    .w(28)
    .p(0)
    .aspectRatio(1)
    .tooltip("Generate a new name")
    .onClick(() => {
      shuffleHostname();
    })
    .child(new Icon("reload").w(16).h(16));

  const namePanel = new Frame("Computer Name")
    .look("panel")
    .gap(6)
    .child(
      new Box()
        .flexRow()
        .items("stretch")
        .gap(6)
        .child(hostInput)
        .child(shuffleBtn)
        .child(
          new Button()
            .text("Save")
            .tint()
            .onClick(() => void saveHostname()),
        ),
    )
    .child(
      hint(
        "How this computer appears to peers — under /Neighbors, on your web " + "site, everywhere.",
      ),
    );

  // ── identity panel ──

  const copyNpubBtn = new Button()
    .text("Copy")
    .tint()
    .nowrap()
    .bindEnabled(computed(() => npub.get().startsWith("npub")))
    .onClick(() => {
      copyText(npub.get(), copyNpubBtn);
    });

  const identityPanel = new Frame("This desktop's identity")
    .look("panel")
    .gap(8)
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .items("start")
        .child(
          new Text()
            .style("inline")
            .grow()
            .minW(0)
            .codeFont()
            .size(14)
            .lineHeight(1.4)
            .wordBreak("break-all")
            .foreground(fg(0.9))
            .bindText(computed(() => npub.get() || "loading…")),
        )
        .child(new Badge().text("mock").background(warn(0.3)).mT(2).bindVisible(npubMock))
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
        "It is also the machine's address: file sharing, your web site and " +
          "Remote Shell all identify this computer by this one key. The hex " +
          "form is what appears in YoreNet URLs and yore6 addresses.",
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
    const s = now.get();
    if (fabricState.get() !== "online") {
      return fabricState.get() === "connecting" ? "Connecting to YoreNet…" : "Fabric offline";
    }
    const state = relayCount.get() ? "Online" : "Reconnecting";
    return `${state} — ${String(s.peerCount)} peer${s.peerCount === 1 ? "" : "s"} · ${String(s.roomCount)} room${s.roomCount === 1 ? "" : "s"} · sent ${formatBytes(s.txBytes)} · received ${formatBytes(s.rxBytes)}`;
  });

  const widget = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(hero)
    .child(
      new Box()
        .flexCol()
        .gap(10)
        .grow()
        .scrollY()
        .padX(12)
        .padY(10)
        .child(startupPanel)
        .child(turnPanel)
        .child(namePanel)
        .child(identityPanel),
    );

  return {
    widget,
    statusBarText,
    onNotice: (fn) => {
      noticeListener = fn;
    },
    refresh,
  };
}
