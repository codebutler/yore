import { promiseFrom } from "../../sdk/std/promise.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { Menu } from "../../sdk/gui/toolkit.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// index.ts — Buzz's DOM-free orchestrator (toolkit). Owns the app lifecycle:
// the sign-on flow, the singleton buddy-list window, the per-peer IM windows
// and per-channel chat-room windows (instance-keyed), the secondary dialogs,
// the net recv handlers that route incoming actions into store.ts, the manifest
// bus-event mirroring, the tray icon, and browser online/offline + disconnection
// detection. Window identity is the semantic Window object from
// mountToolkitWindow / mountToolkitInstanceWindow; all UI lives in the view
// files. No module-level mutable state — create() builds a fresh instance per
// launch (the factory-closure rule).

import {
  mountToolkitInstanceWindow,
  mountToolkitWindow,
} from "../../sdk/system/windows/toolkit-app.ts";
import {
  closeWindow,
  destroyWindowGroup,
  showWindowGroup,
  hideWindowGroup,
  requestAttention,
} from "../../sdk/system/windows.ts";
import { onBrowserOffline, onVisibilityChange } from "../../sdk/system/lifecycle.ts";
import { toggleAppVisibility, quitApp } from "../../sdk/system/apps.ts";
import { on as busOn, emit as busEmit } from "../../sdk/system/bus.ts";
import { alertDialog, confirmDialog, promptDialog } from "../../sdk/system/dialog.ts";
import {
  add as addTray,
  remove as removeTray,
  update as updateTray,
  onClick as onTrayClick,
  onContextMenu as onTrayContextMenu,
} from "../../sdk/system/tray.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { activityProp } from "../../sdk/system/awareness.ts";
import { notify } from "../../sdk/system/notify.ts";
import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";
import { meetingText } from "./buzz-model.ts";
import { now } from "../../sdk/std/time.ts";
import {
  publicIdentity as loadIdentity,
  currentIdentity,
  setProfile,
  setScreenName,
} from "../../sdk/system/identity.ts";
import { identiconSvg } from "../../sdk/std/identicon.ts";
import { ensureOnline, networkState } from "../../sdk/system/yorenet.ts";
import { autogenScreenName } from "../../sdk/system/identity/screen-names.ts";
import { active as screensaverActive } from "../../sdk/system/screensaver.ts";
import {
  getLobby,
  getLobbyActions,
  rejoinLobby as netRejoinLobby,
  newMsgId,
  selfPeerId,
  type PeerTarget,
} from "../../sdk/net/chat/lobby.ts";
import { ensureBuzzService, releaseBuzzService } from "../../sdk/system/chat-proxy.ts";
import {
  broadcastPresence,
  beginAutoAway,
  endAutoAway,
  setMeetingAway,
  findPeerByPubkey,
  getRecord,
  getByPubkey,
  getRoster,
  isProxyPeerId,
  getStatus as getMyStatus,
  setStatus as setMyStatus,
  TOPIC_PRESENCE_CHANGED,
} from "../../sdk/system/presence.ts";
import {
  verify,
  signAsMe,
  checkImEnvelope,
  senderCandidatesForPeer,
  resolveSignedSender,
  traceChatSignatureReject,
  encryptForPeerAsMe,
  decryptFromPeerAsMe,
} from "../../sdk/net/chat/protocol.ts";
import { createImProof, storedChatSigvMatches } from "../../sdk/system/chat-proof.ts";
import { verifyProof } from "../../sdk/system/proof.ts";
import type { ImMsg, RoomMsg } from "./store.ts";
import type {
  ImEnvelope,
  ImPayload,
  AckEnvelope,
  AckPayload,
  ReadEnvelope,
  ReadPayload,
  TypingEnvelope,
  TypingPayload,
  InvitePayload,
  InviteInner,
} from "../../sdk/net/chat/protocol.ts";
import { sanitizeMessageBody } from "../../sdk/net/chat/message.ts";
import { doorOpen, doorSlam, knock } from "../../sdk/net/chat/protocol.ts";
import { log, dbg, shortPub } from "../../sdk/net/chat/protocol.ts";
import { issueWarn, handleIncomingWarn, warnLevel } from "./warnings.ts";
import { awayMessage, buzzFlag, setAwayMessage, setBuzzFlag } from "./prefs.ts";
import { rooms as chatRooms } from "../../sdk/net/chat.ts";
import * as buzzScripts from "./scripts/index.ts";
import type { ScriptsStorage } from "./scripts/index.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/system/prefs/storage.ts";
import { openScriptsMenu } from "./scripts/menu.ts";
import { STATUS_LABEL } from "./buzz-model.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { createBuzzStore, type RosterRec } from "./store.ts";
import { buildBuddyListView, type BuddyListHandle } from "./buddy-list-view.ts";
import { buildImView } from "./im-window-view.ts";
import { buildRoomView } from "./chat-room-view.ts";
import { buildSignonView, type SignonHandle } from "./signon-view.ts";
import {
  buildAwayView,
  buildGetinfoView,
  buildInviteView,
  buildJoinChatView,
  buildPrefsView,
  type PrefsSnapshot,
} from "./dialogs.ts";

type WinHandle = Window;

const SIGNON_PHASE_FLOOR_MS = { contacting: 800, authing: 900, buddyList: 700, done: 400 };
const ERROR_MESSAGES: Record<string, string> = {
  "network-unavailable": "YoreNet is offline — could not sign on.",
  "storage-unavailable": "Could not sign on — local storage unavailable (private browsing?).",
  "relays-unreachable": "Could not reach the Buzz lobby.",
  cancelled: "Sign-on cancelled.",
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SCRIPTS_DISABLED_KEY = "yore.buzz.disabledScripts";

// The scripts subsystem's storage capability — a thin ScriptsStorage
// adapter over sdk/system/prefs/storage.ts's localStorage seam, built here
// (not in sdk/net/chat/internal/) since the app layer is where DOM/platform capabilities
// get wired for a DOM-free consumer.
function createScriptsStorage(): ScriptsStorage {
  return {
    getDisabled(): Set<unknown> {
      try {
        const decoded: unknown = JSON.parse(readLocalStorage(SCRIPTS_DISABLED_KEY) || "[]");
        if (typeof decoded === "string") return new Set(decoded);
        if (Array.isArray(decoded)) {
          const entries: readonly unknown[] = decoded;
          return new Set(entries);
        }
        return new Set();
      } catch {
        return new Set();
      }
    },
    saveDisabled(set: Set<unknown>): void {
      writeLocalStorage(SCRIPTS_DISABLED_KEY, JSON.stringify([...set]));
    },
  };
}

/** Network/tray notifications have no awaiting caller; retain their real
 * failures through Buzz's domain diagnostic route. */
function observeBuzzFailure(completion: Promise<unknown>, label: string): void {
  void completion.then(undefined, async (error: unknown) => {
    const logger: { error(...args: unknown[]): unknown } = console;
    try {
      await logger.error(label, error);
    } catch {
      // Reporting failure cannot create a second detached rejection.
    }
  });
}

/** Join already admitted cleanup, retaining Promise.all's first observed
 * rejection while allowing every other resource to finish retiring. */
async function settleBuzzCleanup(
  completions: readonly (Promise<unknown> | null | undefined)[],
  primary?: { reason: unknown },
): Promise<void> {
  let first = primary;
  await Promise.all(
    completions.map(async (completion) => {
      try {
        await completion;
      } catch (reason) {
        first ??= { reason };
      }
    }),
  );
  if (first) throw first.reason;
}

export function create() {
  const store = createBuzzStore({
    sendUnproven: (buddy) =>
      confirmDialog(
        `${buddy.screenName || "This user"}: ${buddy.unproven || "Unverified"}. ` +
          "The computer that goes by this name has not proven that it is theirs, so somebody else could read your message. " +
          "It waits until the computer has, unless you send it now.",
        {
          parent: imWins.get(buddy.pubkey) ?? null,
          title: "Unverified Computer",
          okLabel: "Send Now",
        },
      ),
  });
  let signedOn = false;
  let signingOff = false;
  let autoConnectAttempted = false;
  let signingOn = false;
  let disposed = false;
  const readDisposed = () => disposed;
  let serviceHeld = false;
  let serviceRelease: Promise<void> | null = null;

  // Window objects (hand-cached singletons + instance maps). mountToolkitWindow
  // / mountToolkitInstanceWindow return semantic Window objects; visibility
  // and attention go through flag() / requestAttention, not dataset/classList.
  let signonWin: WinHandle | null = null;
  let signonHandle: SignonHandle | null = null;
  let signonPromise: Promise<void> | null = null;
  let buddyWin: WinHandle | null = null;
  let buddyHandle: BuddyListHandle | null = null;
  let buddyPromise: Promise<void> | null = null;
  const imWins = new Map<string, WinHandle>();
  const imViews = new Map<string, ReturnType<typeof buildImView>>();
  const roomWins = new Map<string, WinHandle>();
  interface RoomWindowLifetime {
    revoked: boolean;
    finished: boolean;
    readonly pending: Set<Promise<WinHandle>>;
    receipt?: Promise<void>;
  }
  const newRoomWindowLifetime = (): RoomWindowLifetime => ({
    revoked: false,
    finished: false,
    pending: new Set(),
  });
  let roomWindowLifetime = newRoomWindowLifetime();
  const roomWindowOwners = new WeakMap<WinHandle, RoomWindowLifetime>();
  function revokeRoomWindowStartups(): Promise<void> {
    const lifetime = roomWindowLifetime;
    if (lifetime.receipt) return lifetime.receipt;
    lifetime.revoked = true;
    lifetime.receipt = Promise.resolve().then(async () => {
      try {
        while (lifetime.pending.size) await Promise.allSettled(lifetime.pending);
      } finally {
        lifetime.finished = true;
      }
    });
    return lifetime.receipt;
  }
  function retireRoomWindow(
    slug: string,
    window: WinHandle,
    value: ReturnType<typeof buildRoomView> | undefined,
    lifetime: RoomWindowLifetime,
  ): void {
    const owner = roomWindowOwners.get(window);
    // Instance mounting can hand two requests the same frame. A newer
    // admitted generation owns that frame now; the old request cannot tear it down.
    if (owner && owner !== lifetime) return;
    if (roomWins.get(slug) === window) roomWins.delete(slug);
    if (roomViews.get(slug) === value) roomViews.delete(slug);
    value?.dispose();
    destroyWindowGroup(window);
  }

  const roomViews = new Map<string, ReturnType<typeof buildRoomView>>();

  // Dialog singletons.
  let prefsWin: WinHandle | null = null;
  let prefsHandle: ReturnType<typeof buildPrefsView> | null = null;
  let awayWin: WinHandle | null = null;
  let awayHandle: ReturnType<typeof buildAwayView> | null = null;
  let joinWin: WinHandle | null = null;
  let joinHandle: ReturnType<typeof buildJoinChatView> | null = null;

  const cleanups: Array<() => void> = [];

  // ── tray ─────────────────────────────────────────────────────────────────
  function trayLabel(): string {
    if (!signedOn) return "Buzz — Offline";
    return "Buzz — " + (STATUS_LABEL[getMyStatus()] || "Available");
  }
  function refreshTrayLabel(): void {
    updateTray("buzz", { label: trayLabel() });
  }
  function ensureTrayIcon(): void {
    addTray({
      id: "buzz",
      label: trayLabel(),
      icon: "px-buzz",
    });
    onTrayClick("buzz", () => {
      observeBuzzFailure(toggleAppVisibility("buzz"), "[buzz] tray visibility failed");
    });
    onTrayContextMenu("buzz", (e) =>
      openContextMenu(
        e.x,
        e.y,
        new Menu().add(new Menu("Quit").onClick(() => quitApp("buzz"))),
        desktopEnvironment(),
      ),
    );
  }

  // ── sign-on window ───────────────────────────────────────────────────────
  async function ensureSignon(): Promise<void> {
    if (signonHandle) return;
    if (signonPromise) return signonPromise;
    signonPromise = (async () => {
      const id = await loadIdentity();
      const initialName = id.screenName || autogenScreenName();
      const { win, value } = await mountToolkitWindow<SignonHandle>(
        {
          app: "buzz",
          title: "Sign On",
          label: "Sign On",
          minimized: true,
          noMaximize: true,
          noResize: true,
          center: true,
          onClose: async () => {
            await quitApp("buzz");
          },
        },
        (window) =>
          buildSignonView(window, {
            onSignOn: (name) => {
              const owner = environmentOf(window).retirement;
              owner.own(doSignOn(name));
            },
            initialName,
          }),
      );
      signonWin = win;
      signonHandle = value ?? null;
    })();
    return signonPromise;
  }

  async function showSignon(): Promise<void> {
    await ensureSignon();
    if (disposed || !signonWin) return;
    signonHandle?.reset();
    showWindowGroup(signonWin);
    signonHandle?.focus();
  }

  async function doSignOn(name: string): Promise<void> {
    const h = signonHandle;
    if (!h || signingOn || disposed) return;
    if (!name) {
      h.setError("Please enter a screen name.");
      return;
    }
    signingOn = true;
    h.setError("");
    h.setBusy(true);
    h.setStatus("Signing on…");
    try {
      await setScreenName(name);
      await ensureOnline();
      if (readDisposed()) return;
      h.setStatus("Contacting BuzzNet…");
      await sleep(SIGNON_PHASE_FLOOR_MS.contacting);
      if (readDisposed()) return;
      h.setStatus("Authenticating " + name + "…");
      await Promise.all([
        (async () => {
          await ensureBuzzService("app");
          serviceHeld = true;
          if (readDisposed()) {
            serviceHeld = false;
            await releaseBuzzService("app");
            return;
          }
          const lobby = getLobby();
          if (lobby) onActionsReady();
        })(),
        sleep(SIGNON_PHASE_FLOOR_MS.authing),
      ]);
      if (readDisposed()) return;
      signedOnSetupDone = true;
      h.setStatus("Loading contacts…");
      await sleep(SIGNON_PHASE_FLOOR_MS.buddyList);
      h.setStatus("Signed on.");
      await sleep(SIGNON_PHASE_FLOOR_MS.done);
      if (readDisposed()) return;
      h.setBusy(false);
      await handleSignedOn();
    } catch (e) {
      if (serviceHeld && !signedOn) {
        serviceHeld = false;
        await releaseBuzzService("app");
      }
      if (readDisposed()) return;
      h.setBusy(false);
      h.setStatus("");
      // joinLobby/ensureOnline reject with YoreError codes.
      // — an Error with a bolted-on `code` string, same idiom as cards/index.ts's
      // BAD_ARGS error.
      const code = e instanceof Error ? (e as Error & { code?: string }).code : undefined;
      h.setError((code ? ERROR_MESSAGES[code] : undefined) || "Could not sign on.");
    } finally {
      signingOn = false;
    }
  }

  // ── buddy list window ────────────────────────────────────────────────────
  async function ensureBuddyList(): Promise<void> {
    if (buddyHandle) return;
    if (buddyPromise) return buddyPromise;
    buddyPromise = (async () => {
      const { win, value } = await mountToolkitWindow<BuddyListHandle>(
        {
          app: "buzz",
          title: "Buzz",
          label: "Buzz",
          minimized: true,
          noMaximize: true,
          minWidth: "content",
          minHeight: "content",
          width: 240,
          height: 420,
          // Two default desktop-icon columns occupy the right edge.
          defaultRightInset: 260,
          onClose: () => {
            hide();
          },
        },
        (window) =>
          buildBuddyListView(window, {
            store,
            cb: buddyCallbacks,
            readActivity: () => activityProp.get(),
          }),
      );
      buddyWin = win;
      buddyHandle = value ?? null;
    })();
    return buddyPromise;
  }

  async function showBuddyList(): Promise<void> {
    await ensureBuddyList();
    if (!buddyWin) return;
    await store.refreshBuddies();
    store.refreshRoster();
    showWindowGroup(buddyWin);
  }

  const buddyCallbacks = {
    onSignOff: () => handleSignOff({}),
    onOpenPrefs: () => openPrefsDialog(),
    onOpenIm: (pubkey: string) => openImWindow(pubkey),
    onOpenRoom: (slug: string) => openRoomWindow(slug),
    onRoomContext: (slug: string, point: { x: number; y: number }) => {
      openContextMenu(
        point.x,
        point.y,
        new Menu().add(new Menu("Topic").onClick(() => setRoomTopic(slug))),
        desktopEnvironment(),
      );
    },
    onOpenJoinChat: () => openJoinDialog(),
    onOpenGetInfo: (pubkey: string) => openGetinfo(pubkey),
    onWarn: (pubkey: string) => warnAction(pubkey, buddyWin),
    onAddBuddy: (pubkey: string, name: string) => store.addBuddy(pubkey, name),
    onRemoveBuddy: (pubkey: string) => store.removeBuddy(pubkey),
    onBlock: (pubkey: string, name: string) => store.blockBuddy(pubkey, name),
    onAddToAddressBook: (pubkey: string, name: string) => addToAddressBook(pubkey, name),
    onScriptsMenu: (bounds: { left: number; bottom: number }) => void openScriptsMenu(bounds),
    onSetStatus: (v: string) => setMyStatus(v),
    onAwayPicked: () => openAwayDialog(),
    onMeetingSharingMenu: (point: { x: number; y: number }) => {
      openContextMenu(
        point.x,
        point.y,
        new Menu().add(
          new Menu("Share Meetings on YoreNet").checked(buzzFlag("shareMeetings")).onClick(() => {
            setBuzzFlag("shareMeetings", !buzzFlag("shareMeetings"));
            store.refreshIdentity();
            void updateMeetingAway();
            void broadcastPresence();
          }),
        ),
        desktopEnvironment(),
      );
    },
    onBuddyContext: (target: RosterRec, point: { x: number; y: number }) => {
      const name = target.screenName || "";
      const isBuddy = store.isBuddy(target.pubkey);
      openContextMenu(
        point.x,
        point.y,
        new Menu().replaceItems([
          new Menu("Send Instant Message").onClick(() => openImWindow(target.pubkey)),
          new Menu("Get Info").onClick(() => openGetinfo(target.pubkey)),
          new Menu("Warn").onClick(() => warnAction(target.pubkey, buddyWin)),
          isBuddy
            ? new Menu("Remove Contact").onClick(() => store.removeBuddy(target.pubkey))
            : new Menu("Add Contact").onClick(() => store.addBuddy(target.pubkey, name)),
          new Menu("Add to Address Book").onClick(() => addToAddressBook(target.pubkey, name)),
          new Menu("Block").onClick(() => store.blockBuddy(target.pubkey, name)),
        ]),
        desktopEnvironment(),
      );
    },
  };

  async function addToAddressBook(pubkey: string, name: string): Promise<void> {
    const ab = await import("../../sdk/system/contacts.ts");
    await ab.load();
    const existing = ab.findByPubkey(pubkey);
    const card = existing || (await ab.upsert({ title: name || "(unnamed)", pubkey, body: "" }));
    const { Cards } = await import("../../sdk/system/scripting/clients.ts");
    await Cards.focusCard({ id: card.id });
  }

  // `from` is the window the action was invoked from (the buddy list, or the
  // IM window whose menu raised it) so the confirm is a sheet on THAT window.
  async function warnAction(pubkey: string, from: WinHandle | null): Promise<void> {
    const rec = getByPubkey(pubkey);
    const name = rec?.screenName || "this user";
    if (
      !(await confirmDialog(`Warn ${name}? This will publicly raise their warning level by 10%.`, {
        parent: from,
        title: "Warn",
        okLabel: "Warn",
      }))
    )
      return;
    const ok = await issueWarn(pubkey);
    if (!ok) await alertDialog("You've already warned this user recently.", { parent: from });
    else store.refreshRoster();
  }

  async function blockAction(pubkey: string, from: WinHandle | null): Promise<void> {
    const rec = getByPubkey(pubkey);
    if (
      !(await confirmDialog(
        `Block ${rec?.screenName || "this user"}? Their messages will be hidden from your view.`,
        { parent: from, title: "Block", okLabel: "Block" },
      ))
    )
      return;
    await store.blockBuddy(pubkey, rec?.screenName || "");
  }

  // ── IM windows ───────────────────────────────────────────────────────────
  // Per-window callbacks: an IM window's Warn/Block confirms sheet onto that
  // conversation's own window, not whatever else happens to be focused.
  const imCallbacksFor = (win: WinHandle) => ({
    onWarn: (pubkey: string) => {
      const owner = environmentOf(win).retirement;
      owner.own(warnAction(pubkey, win));
    },
    onBlock: (pubkey: string) => {
      const owner = environmentOf(win).retirement;
      owner.own(blockAction(pubkey, win));
    },
    onGetInfo: (pubkey: string) => {
      const owner = environmentOf(win).retirement;
      owner.own(openGetinfo(pubkey));
    },
    onInspectSignature: (message: ImMsg, peer: string) => {
      const owner = environmentOf(win).retirement;
      owner.own(inspectImSignature(message, peer));
    },
  });

  async function inspectImSignature(message: ImMsg, peer: string): Promise<void> {
    if (!message.proof) return;
    const result = await verifyProof(message.proof);
    const payload = result.payload;
    const expectedSigner = message.direction === "out" ? currentIdentity()?.pubkey : peer;
    const expectedRecipient = message.direction === "out" ? peer : currentIdentity()?.pubkey;
    const signedBody = payload?.body;
    if (
      !result.valid ||
      payload?.type !== "yore.buzz.im" ||
      payload.signer !== expectedSigner ||
      payload.toPubkey !== expectedRecipient ||
      payload.msgId !== message.msgId ||
      payload.ts !== (message.signedTs ?? message.ts) ||
      payload.proofVersion !== 1 ||
      !storedChatSigvMatches(payload.sigv) ||
      JSON.stringify(sanitizeMessageBody(signedBody)) !== JSON.stringify(message.body)
    ) {
      const { alertDialog } = await import("../../sdk/system/dialog.ts");
      await alertDialog("This proof does not match the selected message.", {
        title: "Signature Inspector",
      });
      return;
    }
    const { inspectProof } = await import("../../sdk/system/proof-inspector.ts");
    await inspectProof(message.proof);
  }

  async function openImWindow(
    pubkey: string,
    { focus = true, front = true }: { focus?: boolean; front?: boolean } = {},
  ): Promise<WinHandle> {
    const existing = imWins.get(pubkey);
    if (existing) {
      showWindowGroup(existing, { bringToFront: front });
      return existing;
    }
    const rec = getByPubkey(pubkey);
    const screenName = rec?.screenName || "(unknown)";
    await store.loadImHistory(pubkey);
    const { win, value } = await mountToolkitInstanceWindow(
      {
        app: "buzz",
        instanceKey: "im:" + pubkey,
        title: screenName,
        label: screenName,
        minimized: true,
        noMaximize: true,
        width: 440,
        height: 380,
      },
      (window) => buildImView(window, { store, pubkey, cb: imCallbacksFor(window) }),
    );
    const winEl = win;
    imWins.set(pubkey, winEl);
    imViews.set(pubkey, value);
    win.onUnload(() => {
      imWins.delete(pubkey);
      imViews.delete(pubkey);
      value.dispose();
      store.dropImConvo(pubkey);
    });
    showWindowGroup(winEl, { bringToFront: front });
    if (focus && front) value.focusInput();
    return winEl;
  }

  // ── chat-room windows ────────────────────────────────────────────────────
  async function setRoomTopic(slug: string): Promise<void> {
    const roomWindow = await openRoomWindow(slug);
    const room = store.roomConvo(slug).room;
    const id = currentIdentity();
    if (!id || !room?.isOp(id.pubkey)) {
      await alertDialog("Only the room owner or an op can set the topic.", { parent: roomWindow });
      return;
    }
    const next = await promptDialog("Set room topic:", {
      parent: roomWindow,
      title: "Topic",
      defaultValue: room.topic,
      trim: false,
    });
    if (next !== null) await room.setTopic(next);
  }

  const roomCallbacksFor = (win: WinHandle) => ({
    onOpenIm: (pubkey: string) => {
      const owner = environmentOf(win).retirement;
      owner.own(openImWindow(pubkey));
    },
    onOpenGetInfo: (pubkey: string) => {
      const owner = environmentOf(win).retirement;
      owner.own(openGetinfo(pubkey));
    },
    onSendInvite: (pubkey: string) => {
      const owner = environmentOf(win).retirement;
      owner.own(sendInvite(pubkey, win));
    },
    onInspectSignature: (message: RoomMsg, room: string) => {
      const owner = environmentOf(win).retirement;
      owner.own(inspectRoomSignature(message, room));
    },
  });

  async function inspectRoomSignature(message: RoomMsg, room: string): Promise<void> {
    if (!message.proof) return;
    const result = await verifyProof(message.proof);
    const p = result.payload;
    const signedBody = p?.body;
    if (
      !result.valid ||
      p?.type !== "yore.buzz.room" ||
      p.room !== room ||
      p.signer !== message.fromPubkey ||
      p.fromPubkey !== message.fromPubkey ||
      p.msgId !== message.msgId ||
      p.ts !== message.ts ||
      p.screenName !== message.screenName ||
      p.proofVersion !== 1 ||
      !storedChatSigvMatches(p.sigv) ||
      JSON.stringify(sanitizeMessageBody(signedBody)) !== JSON.stringify(message.body)
    ) {
      const { alertDialog } = await import("../../sdk/system/dialog.ts");
      await alertDialog("This proof does not match the selected room line.", {
        title: "Signature Inspector",
      });
      return;
    }
    const { inspectProof } = await import("../../sdk/system/proof-inspector.ts");
    await inspectProof(message.proof);
  }

  function openRoomWindow(slug: string, password?: string | null): Promise<WinHandle> {
    if (readDisposed()) return Promise.reject(new Error("Buzz has quit"));
    if (roomWindowLifetime.revoked && roomWindowLifetime.finished)
      roomWindowLifetime = newRoomWindowLifetime();
    const lifetime = roomWindowLifetime;
    const completion = mountRoomWindow(slug, password, lifetime);
    lifetime.pending.add(completion);
    // The original caller owns startup failure. Revocation joins its settlement.
    void completion.then(
      () => {
        lifetime.pending.delete(completion);
      },
      () => {
        lifetime.pending.delete(completion);
      },
    );
    return completion;
  }
  async function mountRoomWindow(
    slug: string,
    password: string | null | undefined,
    lifetime: RoomWindowLifetime,
  ): Promise<WinHandle> {
    const stale = () => lifetime.revoked || readDisposed();
    const existing = roomWins.get(slug);
    if (existing) {
      const existingView = roomViews.get(slug);
      if (password !== undefined) {
        try {
          await store.openRoom(slug, password);
        } catch (error) {
          if (stale()) {
            observeBuzzFailure(
              promiseFrom(() => {
                throw error;
              }),
              "[buzz] retired room startup failed",
            );
            retireRoomWindow(slug, existing, existingView, lifetime);
            return existing;
          }
          await alertDialog(error instanceof Error ? error.message : "Unable to join the room.", {
            parent: existing,
          });
        }
      }
      if (stale()) {
        retireRoomWindow(slug, existing, existingView, lifetime);
        return existing;
      }
      showWindowGroup(existing);
      return existing;
    }
    const { win, value } = await mountToolkitInstanceWindow(
      {
        app: "buzz",
        instanceKey: "room:" + slug,
        title: slug.startsWith("#") ? slug : "#" + slug,
        label: slug,
        minimized: true,
        noMaximize: true,
        width: 600,
        height: 420,
      },
      (window) => buildRoomView(window, { store, slug, cb: roomCallbacksFor(window) }),
    );
    const winEl = win;
    if (stale()) {
      retireRoomWindow(slug, win, value, lifetime);
      return win;
    }
    roomWindowOwners.set(win, lifetime);
    roomWins.set(slug, winEl);
    roomViews.set(slug, value);
    const roomRetirement = environmentOf(win).retirement;
    // Admit the exact conversation synchronously, before its join can yield.
    const conversation = store.roomConvo(slug);
    win.onUnload(() => {
      if (roomWins.get(slug) === win) roomWins.delete(slug);
      if (roomViews.get(slug) === value) roomViews.delete(slug);
      value.dispose();
      roomRetirement.own(store.closeRoom(slug, conversation));
    });
    try {
      await store.openRoom(slug, password ?? null);
    } catch (error) {
      if (stale()) {
        observeBuzzFailure(
          promiseFrom(() => {
            throw error;
          }),
          "[buzz] retired room startup failed",
        );
        retireRoomWindow(slug, win, value, lifetime);
        return win;
      }
      await alertDialog(error instanceof Error ? error.message : "Unable to join the room.", {
        parent: winEl,
      });
      await closeWindow(win);
      return winEl;
    }
    if (stale()) {
      retireRoomWindow(slug, win, value, lifetime);
      return win;
    }
    showWindowGroup(winEl);
    value.focusInput();
    return winEl;
  }

  function traceRoom(...parts: unknown[]): void {
    if (storage.get("yore.buzz.roomDebug") === "1") console.debug("[buzz-room]", ...parts);
  }

  async function openRoom(
    slug: string,
    password: string | null = null,
    opts?: {
      topic?: string;
      onTopicStatus?: (status: "suggested" | "applied" | "skipped", reason?: string) => void;
    },
  ): Promise<void> {
    await openRoomWindow(slug, password);
    if (!opts?.topic) return;
    const report = (status: "suggested" | "applied" | "skipped", reason?: string) => {
      traceRoom(`topic ${status}`, slug, reason || "");
      opts.onTopicStatus?.(status, reason);
    };
    const room = store.roomConvo(slug).room;
    const me = currentIdentity()?.pubkey;
    if (!room || !me) {
      report("skipped", "room or identity unavailable");
      return;
    }
    report("suggested");
    let settled = false;
    let offMembers: (() => void) | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const settle = () => {
      settled = true;
      offMembers?.();
      offMembers = null;
      if (timeout) clearTimeout(timeout);
      timeout = null;
    };
    const tryTopic = () => {
      if (settled) return;
      if (room.topic) {
        settle();
        report("skipped", "already set");
      } else if (room.isOp(me)) {
        settle();
        void room
          .setTopic(opts.topic)
          .then((applied) => {
            report(applied ? "applied" : "skipped", applied ? undefined : "not op");
          })
          .catch(() => {
            report("skipped", "topic failed");
          });
      }
    };
    offMembers = room.onMembersChange(tryTopic);
    tryTopic();
    const isSettled = () => settled;
    if (!isSettled())
      timeout = setTimeout(() => {
        if (settled) return;
        tryTopic();
        if (!isSettled()) {
          settle();
          report("skipped", "op unavailable after 10 seconds");
        }
      }, 10_000);
  }

  // Scripts subsystem window-attention seam (Chat.flash) — `name` is already
  // `#`-prefix-normalized by runtime.ts's flashChannel. roomWins is keyed by
  // whatever slug shape a room was opened with (with or without the leading
  // "#"), so try both forms.
  function requestAttentionForChannel(name: string): void {
    const win = roomWins.get(name) ?? roomWins.get(name.slice(1));
    if (win) requestAttention(win);
  }

  async function sendInvite(recipientPubkey: string, from: WinHandle | null): Promise<void> {
    const slug = await promptDialog("Invite to which room? (e.g. cool-lounge)", {
      parent: from,
      title: "Send invite",
      okLabel: "Next",
    });
    if (!slug) return;
    let password: string | null = null;
    if (!chatRooms().includes(slug)) {
      password =
        (await promptDialog("Room password (if any):", {
          parent: from,
          title: "Send invite",
          okLabel: "Send",
        })) || null;
    }
    const peerId = findPeerByPubkey(recipientPubkey);
    if (!peerId) {
      await alertDialog("Can't reach that user.", { parent: from });
      return;
    }
    const rec = getByPubkey(recipientPubkey) || getRecord(peerId);
    if (!rec?.ecdhPubkey) {
      await alertDialog("That user is missing encryption key.", { parent: from });
      return;
    }
    const id = currentIdentity();
    if (!id) throw new TypeError("Cannot send a chat invitation without a current identity");
    const inner = { roomSlug: slug, fromName: id.screenName, password, ts: Date.now() };
    const envelope = await encryptForPeerAsMe(inner, rec.ecdhPubkey);
    const sig = await signAsMe(envelope);
    const actions = getLobbyActions();
    if (!actions) return;
    try {
      await actions.sendInvite({ ...envelope, sig }, peerId);
    } catch {}
  }

  // ── dialogs ──────────────────────────────────────────────────────────────
  function readPrefsSnapshot(): PrefsSnapshot {
    const id = currentIdentity();
    return {
      screenName: id?.screenName || "",
      profile: id?.profile || "",
      autoConnect: buzzFlag("autoConnect"),
      soundsEnabled: buzzFlag("soundsEnabled"),
      sendReadReceipts: buzzFlag("sendReadReceipts"),
      shareActivity: buzzFlag("shareActivity"),
      shareMeetings: buzzFlag("shareMeetings"),
      awayDuringMeetings: buzzFlag("awayDuringMeetings"),
    };
  }

  function updateMeetingAway(): Promise<void> {
    return setMeetingAway(buzzFlag("awayDuringMeetings"), buzzFlag("shareMeetings"));
  }

  async function openPrefsDialog(): Promise<void> {
    if (!prefsHandle) {
      const { win, value } = await mountToolkitWindow(
        {
          app: "buzz",
          title: "Buzz Preferences",
          label: "Buzz Preferences",
          minimized: true,
          utility: true,
          noMinimize: true,
          noMaximize: true,
          noTaskButton: true,
          noResize: true,
          onClose: () => {
            if (prefsWin) hideWindowGroup(prefsWin);
          },
        },
        (window) =>
          buildPrefsView(window, {
            read: readPrefsSnapshot,
            onSave: async (next) => {
              if (next.screenName) await setScreenName(next.screenName);
              await setProfile(next.profile);
              setBuzzFlag("autoConnect", next.autoConnect);
              setBuzzFlag("soundsEnabled", next.soundsEnabled);
              setBuzzFlag("sendReadReceipts", next.sendReadReceipts);
              setBuzzFlag("shareActivity", next.shareActivity);
              setBuzzFlag("shareMeetings", next.shareMeetings);
              setBuzzFlag("awayDuringMeetings", next.awayDuringMeetings);
              store.refreshIdentity();
              if (prefsWin) hideWindowGroup(prefsWin);
              await updateMeetingAway();
              await broadcastPresence();
            },
            onClose: () => {
              if (prefsWin) hideWindowGroup(prefsWin);
            },
          }),
      );
      prefsWin = win;
      prefsHandle = value ?? null;
    }
    prefsHandle?.refresh();
    if (prefsWin) showWindowGroup(prefsWin);
  }

  async function openAwayDialog(): Promise<void> {
    if (!awayHandle) {
      const { win, value } = await mountToolkitWindow(
        {
          app: "buzz",
          title: "Edit Away Message",
          label: "Edit Away Message",
          minimized: true,
          noMaximize: true,
          noResize: true,
          onClose: () => {
            if (awayWin) hideWindowGroup(awayWin);
          },
        },
        (window) =>
          buildAwayView(window, {
            read: () => awayMessage(),
            onConfirm: async (message) => {
              setAwayMessage(message);
              await setMyStatus("away", message);
              if (awayWin) hideWindowGroup(awayWin);
            },
            onClose: () => {
              if (awayWin) hideWindowGroup(awayWin);
            },
          }),
      );
      awayWin = win;
      awayHandle = value ?? null;
    }
    awayHandle?.refresh();
    if (awayWin) showWindowGroup(awayWin);
    awayHandle?.focus();
  }

  async function openJoinDialog(): Promise<void> {
    if (!joinHandle) {
      const { win, value } = await mountToolkitWindow(
        {
          app: "buzz",
          title: "Join a Chat",
          label: "Join a Chat",
          minimized: true,
          noMaximize: true,
          noResize: true,
          onClose: () => {
            if (joinWin) hideWindowGroup(joinWin);
          },
        },
        (window) =>
          buildJoinChatView(window, {
            onJoin: (slug, pw) => void openRoomWindow(slug, pw),
            onClose: () => {
              if (joinWin) hideWindowGroup(joinWin);
            },
          }),
      );
      joinWin = win;
      joinHandle = value ?? null;
    }
    if (joinWin) showWindowGroup(joinWin);
    joinHandle?.focus();
  }

  async function openGetinfo(pubkey: string): Promise<void> {
    const rec = getByPubkey(pubkey);
    const { win, value } = await mountToolkitWindow(
      {
        app: "buzz",
        title: "Get Info",
        label: "Get Info",
        minimized: true,
        noMaximize: true,
        noResize: true,
      },
      (window) =>
        buildGetinfoView(window, {
          pubkey,
          screenName: rec?.screenName,
          status: rec?.status,
          profile: rec?.profile,
          iconSvg: identiconSvg(pubkey, 48),
          warningLevel: warnLevel(pubkey),
        }),
    );
    if (value)
      win.onUnload(() => {
        value.dispose();
      });
    showWindowGroup(win);
  }

  async function openInvite(info: {
    fromName: string;
    roomSlug: string;
    password: string | null;
  }): Promise<void> {
    void knock();
    const { win, value } = await mountToolkitWindow(
      {
        app: "buzz",
        title: "Chat Invitation",
        label: "Chat Invitation",
        minimized: true,
        noMaximize: true,
        noResize: true,
      },
      (window) =>
        buildInviteView(window, {
          fromName: info.fromName,
          roomSlug: info.roomSlug,
          password: info.password,
          onAccept: ({ roomSlug, password }) => void openRoomWindow(roomSlug, password),
          onClose: () => void closeWindow(win),
        }),
    );
    if (value)
      win.onUnload(() => {
        value.dispose();
      });
    showWindowGroup(win);
  }

  // ── net recv handlers ──────────────────────────────────────────────────────
  let signedOnSetupDone = false;
  function onActionsReady(): void {
    wireLobbyHandlers();
    observeBuzzFailure(broadcastPresence(), "[buzz] presence broadcast failed");
  }

  /**
   * Resolve the signing identity for an inbound lobby action. One Trystero
   * peer may announce multiple pubkeys (host + IRC/OSCAR guests), so we
   * verify only against identities announced by that peer. Self-loopback
   * also carries our own identity and locally hosted proxy guests.
   */
  async function senderFor(
    peerId: PeerTarget,
    inner: object,
    sig: string,
    kind: string,
  ): Promise<{ pubkey: string; screenName: string } | null> {
    const roster = getRoster();
    const rec = await resolveSignedSender(
      peerId,
      selfPeerId(),
      roster,
      currentIdentity(),
      inner,
      sig,
      kind,
      isProxyPeerId,
      verify,
    );
    if (rec) return rec;
    const candidates = senderCandidatesForPeer(
      peerId,
      selfPeerId(),
      roster,
      currentIdentity(),
      isProxyPeerId,
    );
    traceChatSignatureReject(
      candidates.length ? "bad-sig" : "unbound-peer",
      candidates[0]?.pubkey || "",
      kind,
    );
    return null;
  }

  const autoRepliedThisSession = new Set<string>();
  async function maybeAutoReplyAway(targetPubkey: string, peerId: PeerTarget): Promise<void> {
    const presence = await import("../../sdk/system/presence.ts");
    if (presence.getStatus() !== "away") return;
    const awayMsg = presence.getAwayMessage();
    if (!awayMsg) return;
    if (autoRepliedThisSession.has(targetPubkey)) return;
    autoRepliedThisSession.add(targetPubkey);
    const actions = getLobbyActions();
    if (!actions) return;
    const payload = {
      msgId: newMsgId(),
      body: { text: "[Auto-reply] " + awayMsg },
      ts: Date.now(),
      toPubkey: targetPubkey,
      proofVersion: 1 as const,
      sigv: 2 as const,
    };
    const sig = await signAsMe(payload);
    const proof = await createImProof(
      payload,
      (() => {
        const id = currentIdentity();
        if (!id) throw new TypeError("Cannot sign an away reply without a current identity");
        return id.pubkey;
      })(),
    );
    try {
      await actions.sendIm({ ...payload, sig, proof }, peerId);
    } catch {}
  }

  function wireLobbyHandlers(): void {
    const actions = getLobbyActions();
    if (!actions) return;

    actions.recvIm(async (payload, peerId) => {
      if (!payload || typeof payload !== "object") return;
      const { sig, proof, ...rest } = payload as Partial<ImEnvelope>;
      if (!sig) return;
      const inner = rest as ImPayload;
      const list = senderCandidatesForPeer(
        peerId,
        selfPeerId(),
        getRoster(),
        currentIdentity(),
        isProxyPeerId,
      );
      if (!list.length) {
        traceChatSignatureReject("unbound-peer", "", "im");
        return;
      }
      const checked = await checkImEnvelope(
        payload,
        list.map((r) => r.pubkey),
      );
      if (!checked.ok) return;
      const rec = list.find((r) => r.pubkey === checked.pubkey) || {
        pubkey: checked.pubkey,
        screenName: "?",
      };
      // IMs addressed to a proxy guest identity are handled by chat-bridge.
      const me = currentIdentity();
      if (!me) throw new TypeError("Cannot receive a private message without a current identity");
      if (inner.toPubkey !== me.pubkey) return;
      log("im recv:", shortPub(rec.pubkey), "msgId=" + inner.msgId);
      // Verified above over the bytes the peer sent; only now reduce the body
      // to the fields Buzz draws (a malformed style drops, the text shows).
      const body = sanitizeMessageBody(inner.body);
      const { isNew } = await store.receiveIm({
        pubkey: rec.pubkey,
        screenName: rec.screenName || "?",
        msgId: inner.msgId,
        body,
        ts: inner.ts,
        proof,
      });
      busEmit("buzz.private", {
        chan: "",
        nick: rec.screenName ?? "",
        text: body.text ?? "",
        buddy: rec.pubkey,
      });
      // Auto-ack.
      const ackPayload = { msgId: inner.msgId, ts: Date.now() };
      const ackSig = await signAsMe(ackPayload);
      try {
        await actions.sendAck({ ...ackPayload, sig: ackSig }, peerId);
      } catch {}
      // Surface the window.
      const win = imWins.get(rec.pubkey);
      if (!win || isNew) {
        await openImWindow(rec.pubkey, { focus: false, front: false });
        const opened = imWins.get(rec.pubkey);
        if (!opened)
          throw new TypeError("Private message window disappeared before requesting attention");
        requestAttention(opened);
      } else if (!(win.isActive() && !win.isMinimized())) {
        requestAttention(win);
      }
      // No away message to ourselves (an IM this desktop sent itself).
      if (peerId !== selfPeerId()) await maybeAutoReplyAway(rec.pubkey, peerId);
    });

    actions.recvAck(async (payload, peerId) => {
      if (!payload || typeof payload !== "object") return;
      const { sig, ...rest } = payload as Partial<AckEnvelope>;
      if (!sig) return;
      const inner = rest as AckPayload;
      const rec = await senderFor(peerId, inner, sig, "ack");
      if (!rec) return;
      dbg("ack recv:", shortPub(rec.pubkey), "msgId=" + inner.msgId);
      await store.ackIm(rec.pubkey, inner.msgId);
    });

    actions.recvRead(async (payload, peerId) => {
      if (!payload || typeof payload !== "object") return;
      const { sig, ...rest } = payload as Partial<ReadEnvelope>;
      if (!sig) return;
      const inner = rest as Partial<ReadPayload>;
      const rec = await senderFor(peerId, inner, sig, "read");
      if (!rec) return;
      await store.readIm(rec.pubkey, inner.msgIds || []);
    });

    actions.recvInvite(async (envelope, peerId) => {
      if (typeof envelope !== "object" || envelope === null) return;
      // Try each identity on this peer — invite ECDH key is per-identity.
      const candidates = senderCandidatesForPeer(
        peerId,
        selfPeerId(),
        getRoster(),
        currentIdentity(),
        isProxyPeerId,
      );
      let signedByCandidate = false;
      for (const rec of candidates) {
        if (!rec.ecdhPubkey) continue;
        const { sig, ...signed } = envelope as Partial<InvitePayload & { sig: string }>;
        if (!sig || !(await verify(signed, sig, rec.pubkey, "invite"))) continue;
        signedByCandidate = true;
        let inner: unknown;
        try {
          inner = await decryptFromPeerAsMe(envelope as InvitePayload, rec.ecdhPubkey);
        } catch {
          continue;
        }
        if (!inner || typeof inner !== "object") continue;
        const parsed = inner as Partial<InviteInner>;
        if (!parsed.roomSlug) continue;
        await openInvite({
          fromName: rec.screenName || "?",
          roomSlug: parsed.roomSlug,
          password: parsed.password || null,
        });
        return;
      }
      if (!signedByCandidate)
        traceChatSignatureReject("bad-sig", candidates[0]?.pubkey || "", "invite");
    });

    actions.recvWarn(async (payload) => {
      await handleIncomingWarn(payload);
      store.refreshRoster();
    });

    actions.recvTyping(async (payload, peerId) => {
      if (!payload || typeof payload !== "object") return;
      const { sig, ...rest } = payload as Partial<TypingEnvelope>;
      if (!sig) return;
      const inner = rest as TypingPayload;
      const rec = await senderFor(peerId, inner, sig, "typing");
      if (!rec) return;
      store.typingPulse(rec.pubkey, rec.screenName);
    });
  }

  // ── presence subscription (roster + pending flush + tray + watchdog) ───────
  const onlineNow = new Set<string>();
  function onPresenceChanged(): void {
    store.refreshRoster();
    store.applyPresenceToIm();
    refreshTrayLabel();
    const roster = getRoster();
    if (roster.length > 0) {
      everSeenPeer = true;
      lastInboundTs = Date.now();
    }
    const myPub = currentIdentity()?.pubkey;
    const proven = new Set(roster.filter((p) => p.proven).map((p) => p.pubkey));
    // What waits for somebody goes out once their computer is proven to be theirs.
    for (const pk of proven) {
      if (pk === myPub || onlineNow.has(pk)) continue;
      onlineNow.add(pk);
      store.flushPendingFor(pk).catch(() => {});
    }
    for (const pk of onlineNow) if (!proven.has(pk)) onlineNow.delete(pk);
  }

  // ── sign-on / off lifecycle ────────────────────────────────────────────────
  let unsubPresence: (() => void) | null = null;
  let unsubSaver: (() => void) | null = null;

  async function handleSignedOn(): Promise<void> {
    signedOn = true;
    refreshTrayLabel();
    const lobby = getLobby();
    if (lobby && !signedOnSetupDone) onActionsReady();
    signedOnSetupDone = false;
    console.log("[Buzz] your signing pubkey is:", currentIdentity()?.pubkey);
    await broadcastPresence();
    if (!unsubPresence) unsubPresence = busOn(TOPIC_PRESENCE_CHANGED, onPresenceChanged);
    unsubSaver = screensaverActive.on((active: boolean, prev: boolean | undefined) => {
      if (prev === undefined) return;
      if (active)
        observeBuzzFailure(
          beginAutoAway("Away from keyboard (screen saver)."),
          "[buzz] auto-away failed",
        );
      else observeBuzzFailure(endAutoAway(), "[buzz] ending auto-away failed");
    });
    setupDisconnectionDetection();
    // Startup has no user gesture; browser audio may stay suspended until a click.
    // The sign-on chime must not hold the buddy list behind that audio promise.
    void doorOpen().catch(() => {});
    if (signonWin) hideWindowGroup(signonWin);
    await showBuddyList();
    store.refreshRoster();
  }

  async function handleSignOff({ reason = "" }: { reason?: string } = {}): Promise<void> {
    if (!signedOn || signingOff || disposed) return;
    signingOff = true;
    teardownDisconnectionDetection();
    if (unsubSaver) {
      unsubSaver();
      unsubSaver = null;
    }
    if (unsubPresence) {
      unsubPresence();
      unsubPresence = null;
    }
    void doorSlam().catch(() => {});
    await sleep(80);
    if (readDisposed()) return;
    // Refcounted — keeps the lobby up if a guest IRC/AIM proxy session is live.
    serviceHeld = false;
    serviceRelease = releaseBuzzService("app");
    await serviceRelease;
    serviceRelease = null;
    if (readDisposed()) return;
    closeAllConversationWindows();
    const roomWindowsRetired = revokeRoomWindowStartups();
    const roomsRetired = store.revokeAll();
    let primary: { reason: unknown } | undefined;
    try {
      signedOn = false;
      signingOff = false;
      refreshTrayLabel();
      if (buddyWin) hideWindowGroup(buddyWin);
      setTimeout(() => {
        if (disposed) return;
        observeBuzzFailure(
          showSignon().then(() => {
            if (readDisposed()) return;
            if (reason) signonHandle?.setError(reason);
          }),
          "[buzz] sign-on window failed",
        );
      }, 80);
    } catch (reason) {
      primary = { reason };
    }
    await settleBuzzCleanup([roomsRetired, roomWindowsRetired], primary);
  }

  function closeAllConversationWindows(): void {
    for (const [pubkey, win] of imWins) {
      try {
        imViews.get(pubkey)?.dispose();
        hideWindowGroup(win);
        win.detach();
      } catch {}
    }
    imWins.clear();
    imViews.clear();
    for (const [slug, win] of roomWins) {
      try {
        roomViews.get(slug)?.dispose();
        hideWindowGroup(win);
        win.detach();
      } catch {}
    }
    roomWins.clear();
    roomViews.clear();
  }

  // ── disconnection detection + reconnect ────────────────────────────────────
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let unsubInbound: (() => void) | null = null;
  let unsubOffline: (() => void) | null = null;
  let unsubVisibility: (() => void) | null = null;
  let lastInboundTs = 0;
  let everSeenPeer = false;
  let lastHiddenAt = 0;
  let signedOnAt = 0;
  let lonelyRejoinAttempts = 0;
  let silenceRejoinTried = false;
  let reconnectInFlight: Promise<void> | null = null;
  const WATCHDOG_INTERVAL_MS = 30_000;
  const SILENCE_THRESHOLD_MS = 3 * 60_000;
  const SUSPENSION_THRESHOLD_MS = 5 * 60_000;
  const ALONE_REJOIN_THRESHOLD_MS = 45_000;
  const MAX_LONELY_REJOINS = 3;

  function handleBrowserOffline(): void {
    console.warn("[Buzz] browser went offline");
    void handleSignOff({ reason: "You went offline. Sign on again to reconnect." });
  }
  function handleVisibilityChange(hidden: boolean): void {
    if (hidden) {
      lastHiddenAt = Date.now();
      return;
    }
    if (lastHiddenAt && Date.now() - lastHiddenAt > SUSPENSION_THRESHOLD_MS)
      observeBuzzFailure(broadcastPresence(), "[buzz] presence broadcast failed");
    lastHiddenAt = 0;
  }

  function setupDisconnectionDetection(): void {
    lastInboundTs = Date.now();
    signedOnAt = Date.now();
    lonelyRejoinAttempts = 0;
    silenceRejoinTried = false;
    everSeenPeer = false;
    unsubOffline = onBrowserOffline(handleBrowserOffline);
    unsubVisibility = onVisibilityChange(handleVisibilityChange);
    unsubInbound = busOn(TOPIC_PRESENCE_CHANGED, () => {
      if (getRoster().length > 0) {
        everSeenPeer = true;
        lastInboundTs = Date.now();
      }
    });
    watchdogTimer = setInterval(tickWatchdog, WATCHDOG_INTERVAL_MS);
  }
  function teardownDisconnectionDetection(): void {
    if (unsubOffline) {
      unsubOffline();
      unsubOffline = null;
    }
    if (unsubVisibility) {
      unsubVisibility();
      unsubVisibility = null;
    }
    if (unsubInbound) {
      unsubInbound();
      unsubInbound = null;
    }
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }
  function tickWatchdog(): void {
    if (!everSeenPeer) {
      const aloneFor = Date.now() - signedOnAt;
      if (aloneFor > ALONE_REJOIN_THRESHOLD_MS && lonelyRejoinAttempts < MAX_LONELY_REJOINS) {
        lonelyRejoinAttempts++;
        reconnect({ silent: true }).catch(() => {});
      }
      return;
    }
    const silentFor = Date.now() - lastInboundTs;
    if (silentFor > SILENCE_THRESHOLD_MS && !silenceRejoinTried) {
      silenceRejoinTried = true;
      reconnect({ silent: true })
        .then(() => {
          lastInboundTs = Date.now();
        })
        .catch(() => {
          void handleSignOff({
            reason: "Lost connection to the chat network. Sign on again to reconnect.",
          });
        });
    }
  }

  async function reconnect({ silent = false }: { silent?: boolean } = {}): Promise<void> {
    if (!signedOn) return;
    if (reconnectInFlight) return reconnectInFlight;
    if (!silent) buddyHandle?.showBanner("Reconnecting…", "info");
    reconnectInFlight = (async () => {
      try {
        await ensureOnline();
        await netRejoinLobby({
          onActionsReady: () => {
            wireLobbyHandlers();
            observeBuzzFailure(broadcastPresence(), "[buzz] presence broadcast failed");
          },
        });
        lastInboundTs = Date.now();
        signedOnAt = Date.now();
        if (!silent) buddyHandle?.showBanner("");
      } finally {
        reconnectInFlight = null;
      }
    })();
    return reconnectInFlight;
  }

  // ── activity → self-sharing line ────────────────────────────────────────────
  let previousMeeting = false;
  cleanups.push(
    activityProp.on(({ meeting }) => {
      store.refreshIdentity();
      const gained = !!meeting && !previousMeeting;
      previousMeeting = !!meeting;
      if (
        !gained ||
        !buzzFlag("shareMeetings") ||
        getMyStatus() === "invisible" ||
        getAppValue("buzz", "meetingNoticeShown")
      )
        return;
      const description = meetingText(meeting.until, null, now());
      notify(
        `Buzz is showing everyone on YoreNet that you're ${description.replace(/^In a meeting/, "in a meeting")}.`,
        { title: "Buzz", timeout: 0, actions: ["OK", "Stop Sharing"] },
        (action) => {
          setAppValue("buzz", "meetingNoticeShown", true);
          if (action === "Stop Sharing") {
            setBuzzFlag("shareMeetings", false);
            store.refreshIdentity();
            void updateMeetingAway();
            void broadcastPresence();
          }
        },
      );
    }),
  );

  // ── network state watch ─────────────────────────────────────────────────────
  cleanups.push(
    networkState.on((next: string, prev: string | undefined) => {
      if (prev === undefined) return;
      if (prev === "online" && next !== "online" && signedOn) {
        void handleSignOff({ reason: "YoreNet disconnected. Sign on again to reconnect." });
      }
    }),
  );

  // ── public surface ──────────────────────────────────────────────────────────
  function isVisible(): boolean {
    const shown = (w: WinHandle | null): boolean => !!(w && !w.isMinimized() && !w.isClosed());
    return shown(signonWin) || shown(buddyWin);
  }

  function hide(): void {
    if (signedOn) {
      if (buddyWin) hideWindowGroup(buddyWin);
    } else if (signonWin) {
      hideWindowGroup(signonWin);
    }
  }

  async function show(): Promise<void> {
    ensureTrayIcon();
    void buzzScripts.init(createScriptsStorage(), requestAttentionForChannel);
    const id = await loadIdentity();
    if (disposed || signingOn) return;
    if (signedOn) await showBuddyList();
    else {
      const autoConnect = !autoConnectAttempted && buzzFlag("autoConnect");
      autoConnectAttempted = true;
      await showSignon();
      if (autoConnect) await doSignOn(id.screenName || autogenScreenName());
    }
  }

  function openIm(arg: string | { pubkey?: string } | null | undefined): void {
    const pubkey = typeof arg === "string" ? arg : arg?.pubkey;
    if (pubkey) observeBuzzFailure(openImWindow(pubkey), "[buzz] opening private message failed");
  }

  async function onQuit(): Promise<void> {
    disposed = true;
    const releaseService = serviceHeld ? releaseBuzzService("app") : serviceRelease;
    serviceHeld = false;
    signedOn = false;
    teardownDisconnectionDetection();
    if (unsubPresence) {
      unsubPresence();
      unsubPresence = null;
    }
    if (unsubSaver) {
      unsubSaver();
      unsubSaver = null;
    }
    for (const fn of cleanups) {
      try {
        fn();
      } catch {}
    }
    cleanups.length = 0;
    closeAllConversationWindows();
    signonHandle?.dispose();
    signonHandle = null;
    buddyHandle?.dispose();
    buddyHandle = null;
    prefsHandle?.dispose();
    prefsHandle = null;
    awayHandle?.dispose();
    awayHandle = null;
    joinHandle?.dispose();
    joinHandle = null;
    if (buddyWin) {
      try {
        hideWindowGroup(buddyWin);
      } catch {}
    }
    if (signonWin) {
      try {
        hideWindowGroup(signonWin);
      } catch {}
    }
    const roomWindowsRetired = revokeRoomWindowStartups();
    const roomsRetired = store.revokeAll();
    let scriptsRetired: ReturnType<typeof buzzScripts.dispose> | undefined;
    let primary: { reason: unknown } | undefined;
    try {
      scriptsRetired = buzzScripts.dispose();
      removeTray("buzz");
    } catch (reason) {
      primary = { reason };
    }
    await settleBuzzCleanup(
      [scriptsRetired, releaseService, roomsRetired, roomWindowsRetired],
      primary,
    );
  }

  return { show, hide, isVisible, onQuit, openIm, openRoom };
}
