// Buzz chat app. Registry entry point: exports a create() factory that
// returns the lifecycle handles for the app-registry contract, plus
// wires the sign-on flow → buddy list → IM / chat-room windows, and
// routes incoming network actions to the right view modules.
//
// Real pc-ui port: every cb-window-mounting view (signon, buddy-list,
// im-window, chat-room, join-chat, prefs, away, invite, getinfo) now
// builds its body declaratively via the pc-ui widget catalog
// (Container/Span/Button/TextField/TextArea/Select/etc.) — see the
// per-view files. This index.js stays imperative because it
// doesn't mount windows itself; it's the orchestrator that wires the
// network actions, presence subscriptions, sign-on/off lifecycle, the
// tray icon, and the screensaver bridge.
//
// All per-process state lives in the create() closure (no module-level
// `let` state). The view modules expose imperative setOnX() / setCallbacks
// hooks for orchestrator → view handoff; create() wires those once per
// instance.

import { injectGlobalCss } from "../../lib/pc-ui-dom/inject-global.js";

// All per-window chat-app styling has moved to inline style: bags at
// the widget call sites (see js/apps/buddies/styled-helpers.js for
// repeated shapes — TalkButton, Tool, ActionBtn, Field, DialogBody,
// DialogTitle, …) and to per-window emotion-minted classes for the
// imperative row builders (renderBuddyRow / rowFor / appendLine /
// renderMembers). The former BUDDIES_BODY_CSS constant + the exported
// styleSheet are both gone now; views no longer import a sheet from
// here. Only BUDDIES_POPOVER_CSS below survives because it styles
// body-mounted floaters (context menu, smiley picker, @-mention
// autocomplete) which live outside every window's shadow root and
// can't reach an adopted sheet.


// Popover / context-menu / autocomplete styles — GLOBAL document scope.
// Unlike the body sheet above (adopted into each window's shadow root),
// these rules style content that js/apps/buddies/popover.js appends to
// document.body: right-click context menus, the smiley picker, and the
// @-mention autocomplete. Those floaters live OUTSIDE every window's
// shadow, so a shadow-scoped sheet can't reach them. Same global-by-design
// exception other apps use for body-mounted floaters. Inlined from the
// former js/apps/buddies/popover-styles.css (deleted in the Phase 2 sweep).
const BUDDIES_POPOVER_CSS = `
/* ── context menu ────────────────────────────────────────────────────── */
.cb-talk-context-menu {
  position: fixed;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.55);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  z-index: 9999;
  font-family: 'VT323', monospace;
  font-size: 14px;
  min-width: 180px;
  padding: 2px 0;
}
.cb-talk-context-item {
  padding: 3px 14px;
  color: rgb(var(--c-fg) / 0.85);
  cursor: var(--cursor-pointer);
}
.cb-talk-context-item:hover {
  background: rgb(var(--c-accent) / 0.2);
  color: rgb(var(--c-fg) / 1);
}

/* ── smiley picker popover ───────────────────────────────────────────── */
.cb-talk-smiley-popover {
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.55);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  padding: 4px;
  display: grid;
  grid-template-columns: repeat(4, 28px);
  gap: 2px;
  z-index: 10000;
}
.cb-talk-smiley-choice {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  background: transparent;
  padding: 0;
  cursor: var(--cursor-pointer);
}
.cb-talk-smiley-choice:hover {
  background: rgb(var(--c-accent) / 0.12);
  border-color: rgb(var(--c-accent) / 0.4);
}
.cb-talk-smiley-choice img {
  width: 16px;
  height: 16px;
  image-rendering: pixelated;
  pointer-events: none;
}

/* ── @-mention autocomplete popover ──────────────────────────────────────
   Anchored above the composer textarea, shows up to ~8 candidate members.
   Keyboard nav uses .active for the currently-highlighted row. */
.cb-talk-mention-popover {
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.55);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  padding: 2px;
  z-index: 10000;
  min-width: 160px;
  max-height: 200px;
  overflow-y: auto;
}
.cb-talk-mention-menu {
  list-style: none;
  margin: 0;
  padding: 0;
}
.cb-talk-mention-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  font-family: 'VT323', monospace;
  font-size: 14px;
  color: rgb(var(--c-fg) / 0.9);
  cursor: var(--cursor-pointer);
}
.cb-talk-mention-item:hover,
.cb-talk-mention-item.active {
  background: rgb(var(--c-accent) / 0.18);
  color: rgb(var(--c-fg) / 1);
}
.cb-talk-mention-item img {
  width: 16px;
  height: 16px;
  image-rendering: pixelated;
  flex: 0 0 auto;
}
`;

injectGlobalCss(BUDDIES_POPOVER_CSS);

import * as signon from "./signon-view.js";
import * as buddyList from "./buddy-list-view.js";
import * as imView from "./im-window-view.js";
import * as roomView from "./chat-room-view.js";
import * as joinChat from "./join-chat-view.js";
import * as prefs from "./prefs-view.js";
import * as invite from "./invite-view.js";
import * as getinfo from "./getinfo-view.js";

import { loadOrCreate as loadIdentity, current as currentIdentity } from "../../identity.js";
import { ensureOnline, networkState, SELF } from "../../network/index.js";
import {
  getLobby,
  getLobbyActions,
  signOff as netSignOff,
  rejoinLobby as netRejoinLobby,
  sign,
  newMsgId,
} from "../../buddies/net.js";
import {
  start as startPresence,
  stop as stopPresence,
  announceGoodbye,
  findPeerByPubkey,
  getRecord,
  broadcastPresence,
  TOPIC_PRESENCE_CHANGED,
} from "../../buddies/presence.js";
import { on as busOn } from "../../bus.js";
import { verify, encryptForPeer, decryptFromPeer } from "../../buddies/protocol.js";
import { issueWarn, handleIncomingWarn } from "./warnings.js";
import { doorOpen, doorSlam } from "../../buddies/sounds.js";
import { isInRoom } from "./rooms.js";
import { beginAutoAway, endAutoAway, getStatus as getMyStatus } from "../../buddies/presence.js";
import { screensaverActive } from "../../screensaver-orchestrator.js";
import { log, dbg, warn, shortPub, installDumper } from "../../buddies/debug.js";
import { getRoster as rosterDump } from "../../buddies/presence.js";
import { listJoinedRooms } from "../../buddies/net.js";
import { add as addTray, remove as removeTray, update as updateTray } from "../../taskbar/tray.js";
import { openContextMenu } from "../../context-menu.js";
import { alertDialog, confirmDialog, promptDialog } from "../../dialog.js";
import { toggleAppVisibility, quitApp } from "../../app-registry.js";

const STATUS_LABEL = {
  available: "Available",
  away: "Away",
  idle: "Idle",
  invisible: "Invisible",
  offline: "Offline",
};

const ALONE_REJOIN_THRESHOLD_MS = 45_000;
const MAX_LONELY_REJOINS = 3;
const WATCHDOG_INTERVAL_MS = 30_000;
const SILENCE_THRESHOLD_MS = 3 * 60_000;
const SUSPENSION_THRESHOLD_MS = 5 * 60_000;

export function create() {
  return buildInstance();
}

function buildInstance() {
  // ── Per-process state. Replaces every module-level let that used to
  // hold cross-window state. Lives in this closure for the lifetime of
  // the Buzz instance; the registry releases it during maybeQuit and
  // a fresh launch builds a new bag.
  const ctx = {
    signedOn: false,
    /** @type {(() => void) | null} */
    unsubTrayPresence: null,
    /** @type {(() => void) | null} */
    unsubSaver: null,
    /** @type {Promise<(() => void) | null> | null} */
    unsubPendingFlush: null,
    onlineNow: /** @type {Set<string>} */ (new Set()),
    signedOnSetupDone: false,
    // Disconnection-detection state.
    /** @type {ReturnType<typeof setInterval> | null} */
    watchdogTimer: null,
    lastInboundTs: 0,
    /** @type {(() => void) | null} */
    unsubInbound: null,
    everSeenPeer: false,
    lastHiddenAt: 0,
    lonelyRejoinAttempts: 0,
    silenceRejoinTried: false,
    signedOnAt: 0,
    /** @type {Promise<void> | null} */
    reconnectInFlight: null,
    autoRepliedThisSession: /** @type {Set<string>} */ (new Set()),
  };

  function trayLabel() {
    if (!ctx.signedOn) return "Buzz — Offline";
    return "Buzz — " + (STATUS_LABEL[getMyStatus()] || "Available");
  }

  function refreshTrayLabel() {
    // tray.update silently no-ops when the id isn't registered.
    updateTray("buddies", { label: trayLabel() });
  }

  function ensureTrayIcon() {
    // tray.add is idempotent.
    addTray({
      id: "buddies",
      label: trayLabel(),
      icon: "px-users",
      onClick: () => toggleAppVisibility("buddies"),
      onContextMenu: (e) =>
        openContextMenu(e.clientX, e.clientY, [{ label: "Quit", action: () => quitApp("buddies") }]),
    });
    if (!ctx.unsubTrayPresence)
      ctx.unsubTrayPresence = busOn(TOPIC_PRESENCE_CHANGED, refreshTrayLabel);
  }

  function isVisible() {
    return signon.isVisible() || buddyList.isVisible();
  }

  function openIm(pubkey) {
    if (!pubkey) return;
    imView.openFor(pubkey);
  }

  async function mount() {
    await signon.mount();
  }

  async function show() {
    ensureTrayIcon();
    await loadIdentity();
    if (!ctx.signedOn) {
      await signon.show();
    } else {
      await buddyList.show();
    }
  }

  function hide() {
    if (ctx.signedOn) {
      buddyList.hide();
    } else {
      signon.hide();
    }
  }

  // Full teardown. Sign off the network (if signed on), hide any open
  // view, drop the tray icon. The registry's loaded-map eviction means
  // the next launch re-imports cleanly.
  function onQuit() {
    if (ctx.signedOn) {
      try {
        netSignOff();
      } catch {
        /* ignore */
      }
      ctx.signedOn = false;
    }
    try {
      buddyList.hide();
    } catch {
      /* ignore */
    }
    try {
      signon.hide();
    } catch {
      /* ignore */
    }
    if (ctx.unsubTrayPresence) {
      ctx.unsubTrayPresence();
      ctx.unsubTrayPresence = null;
    }
    removeTray("buddies");
  }

  // Runs the moment the Trystero room exists and actions are registered.
  // Wiring recv handlers HERE — before the stabilization wait + WebRTC
  // probe — means initial presence broadcasts from already-connected peers
  // land in our roster instead of getting dropped.
  function handleActionsReady(room) {
    startPresence(room);
    wireLobbyHandlers();
    imView.startWatchingPresence();
    // Broadcast our presence as soon as recv is wired so other peers see
    // us immediately, even before the WebRTC probe finishes locally.
    broadcastPresence();
  }

  async function handleSignedOn() {
    ctx.signedOn = true;
    refreshTrayLabel();
    const lobby = getLobby();
    if (!lobby) return;
    // Defensive: if for some reason onActionsReady wasn't called (e.g.
    // future refactor breaks it), make sure handlers + presence are wired.
    if (!ctx.signedOnSetupDone) handleActionsReady(lobby);
    ctx.signedOnSetupDone = false;
    // First-run hint: print pubkey to console so the user can paste it into
    // curated-rooms.js if they want to own the curated lobby.
    const id = currentIdentity();
    console.log("[Buddies] your signing pubkey is:", id.signingPubkey);
    // Re-broadcast presence now that the WebRTC channel is fully proven.
    await broadcastPresence();
    // Bridge the screensaver state to presence: flip to Away while a saver
    // runs, restore on dismiss. beginAutoAway / endAutoAway are no-ops if
    // the user has manually changed status in the meantime.
    ctx.unsubSaver = screensaverActive.on((active, prev) => {
      if (prev === undefined) return;
      if (active) beginAutoAway("Away from keyboard (screen saver).");
      else endAutoAway();
    });
    setupPendingFlush();
    setupDisconnectionDetection();
    await doorOpen();
    signon.hide();
    await buddyList.show();
  }

  async function handleSignOff({ reason = "" } = {}) {
    if (!ctx.signedOn) return;
    teardownDisconnectionDetection();
    if (ctx.unsubSaver) {
      ctx.unsubSaver();
      ctx.unsubSaver = null;
    }
    if (ctx.unsubPendingFlush) {
      Promise.resolve(ctx.unsubPendingFlush).then((fn) => fn && fn());
      ctx.unsubPendingFlush = null;
    }
    // Sound is best-effort — don't let an audio failure block sign-off.
    try {
      await doorSlam();
    } catch (e) {
      console.warn("[Buddies] doorSlam failed", e);
    }
    try {
      await announceGoodbye();
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
    netSignOff();
    stopPresence();
    imView.closeAll();
    imView.stopWatchingPresence();
    roomView.closeAll();
    ctx.signedOn = false;
    refreshTrayLabel();
    buddyList.hide();
    setTimeout(() => {
      signon.show().then(() => {
        if (reason) signon.setError(reason);
      });
    }, 80);
  }

  // ── Pending message flush on buddy-online transition ─────────────────
  // We need to detect the EDGE from offline→online for each buddy, not just
  // "have we ever seen this pubkey." A buddy who was online, then went
  // offline, then comes back must trigger another flush.
  function setupPendingFlush() {
    ctx.onlineNow.clear();
    ctx.unsubPendingFlush = (async () => {
      const { getRoster } = await import("../../buddies/presence.js");
      return busOn(TOPIC_PRESENCE_CHANGED, () => {
        const myPub = currentIdentity().signingPubkey;
        const current = new Set(
          getRoster()
            .map((p) => p.pubkey)
            .filter(Boolean),
        );
        // Newly online → flush any pending DMs.
        for (const pk of current) {
          if (pk === myPub) continue;
          if (ctx.onlineNow.has(pk)) continue;
          ctx.onlineNow.add(pk);
          imView
            .flushPendingFor(pk)
            .catch((e) => console.warn("[Buddies] flushPendingFor failed", e));
        }
        // Newly offline → drop from set so a future return triggers flush.
        for (const pk of ctx.onlineNow) {
          if (!current.has(pk)) ctx.onlineNow.delete(pk);
        }
      });
    })();
  }

  // ── Disconnection detection ──────────────────────────────────────────
  // Trystero doesn't expose a single "transport disconnected" event we can
  // rely on. We detect it three ways:
  //   1. window 'offline' event — laptop wifi drops, etc.
  //   2. Watchdog: if we used to have peers and now there's been no peer
  //      presence traffic for 3× the heartbeat interval (~3 min), assume
  //      the WebRTC channel rotted. Heartbeats from peers should arrive
  //      every 60s; missing 3 in a row is decisive.
  //   3. Page becoming visible after being hidden for >5 min — the OS may
  //      have suspended all networking; safer to force a clean reconnect.
  function noteInbound() {
    ctx.lastInboundTs = Date.now();
  }

  function setupDisconnectionDetection() {
    ctx.lastInboundTs = Date.now();
    ctx.signedOnAt = Date.now();
    ctx.lonelyRejoinAttempts = 0;
    ctx.silenceRejoinTried = false;
    ctx.everSeenPeer = false;
    window.addEventListener("offline", onBrowserOffline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // Watch presence: any verified inbound presence updates lastInboundTs.
    // Also note when we first see a peer in the roster.
    import("../../buddies/presence.js").then(({ getRoster }) => {
      ctx.unsubInbound = busOn(TOPIC_PRESENCE_CHANGED, () => {
        const r = getRoster();
        if (r.length > 0) {
          ctx.everSeenPeer = true;
          noteInbound();
        }
      });
    });
    ctx.watchdogTimer = setInterval(tickWatchdog, WATCHDOG_INTERVAL_MS);
  }

  function teardownDisconnectionDetection() {
    window.removeEventListener("offline", onBrowserOffline);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (ctx.unsubInbound) {
      ctx.unsubInbound();
      ctx.unsubInbound = null;
    }
    if (ctx.watchdogTimer) {
      clearInterval(ctx.watchdogTimer);
      ctx.watchdogTimer = null;
    }
  }

  function onBrowserOffline() {
    console.warn("[Buddies] browser went offline");
    handleSignOff({ reason: "You went offline. Sign on again to reconnect." });
  }

  function onVisibilityChange() {
    if (document.hidden) {
      ctx.lastHiddenAt = Date.now();
      return;
    }
    // Just became visible after being hidden for a while. Re-broadcast
    // presence so peers (who may have given up on us) re-pair, and let
    // the silence watchdog catch a *real* dead-channel disconnect on its
    // own 3-minute timer. The previous behavior forced a sign-off here,
    // which was noisy — Trystero's torrent strategy re-announces on its
    // own and usually recovers without ceremony.
    if (ctx.lastHiddenAt && Date.now() - ctx.lastHiddenAt > SUSPENSION_THRESHOLD_MS) {
      log(
        "tab visible after >" +
          SUSPENSION_THRESHOLD_MS / 60000 +
          "min hidden — re-broadcasting presence",
      );
      broadcastPresence();
    }
    ctx.lastHiddenAt = 0;
  }

  function tickWatchdog() {
    // Have we seen anyone yet this session? If not, try a silent rejoin
    // a few times — sometimes BitTorrent trackers don't pair the two
    // peers up on the first announce, and a fresh announce fixes it.
    if (!ctx.everSeenPeer) {
      const aloneFor = Date.now() - ctx.signedOnAt;
      if (aloneFor > ALONE_REJOIN_THRESHOLD_MS && ctx.lonelyRejoinAttempts < MAX_LONELY_REJOINS) {
        ctx.lonelyRejoinAttempts++;
        log(
          "alone for",
          Math.round(aloneFor / 1000),
          "sec — silent rejoin attempt",
          ctx.lonelyRejoinAttempts,
        );
        reconnect({ silent: true }).catch((e) => console.warn("[Buddies] silent rejoin failed", e));
      }
      return;
    }
    // We've seen peers before but it's gone quiet for too long. Try one
    // silent rejoin before escalating to a forced sign-off — usually
    // recovers without ever showing the Sign On dialog.
    const silentFor = Date.now() - ctx.lastInboundTs;
    if (silentFor > SILENCE_THRESHOLD_MS) {
      if (!ctx.silenceRejoinTried) {
        ctx.silenceRejoinTried = true;
        log("silent for", Math.round(silentFor / 1000), "sec — attempting silent rejoin");
        reconnect({ silent: true })
          .then(() => {
            ctx.lastInboundTs = Date.now();
          })
          .catch(() => {
            console.warn("[Buddies] silent rejoin failed, forcing sign-off");
            handleSignOff({
              reason: "Lost connection to the chat network. Sign on again to reconnect.",
            });
          });
      }
    }
  }

  // Reconnect the lobby without showing Sign On. Reuses the same handler-
  // wiring path as initial sign-on (`handleActionsReady`) so behavior on
  // the new room is identical to fresh sign-on.
  async function reconnect({ silent = false } = {}) {
    if (!ctx.signedOn) return;
    if (ctx.reconnectInFlight) return ctx.reconnectInFlight;
    if (!silent) {
      const banner = buddyList.showBanner || (() => {});
      banner("Reconnecting…", "info");
    }
    // Tear down any state attached to the old room before swapping it.
    stopPresence();
    imView.stopWatchingPresence();
    ctx.reconnectInFlight = (async () => {
      try {
        // No-op if the network is already up; otherwise dials before
        // attempting to rejoin the lobby. Lets reconnect survive a
        // network disconnect that happened underneath us.
        await ensureOnline();
        await netRejoinLobby({
          onActionsReady: (room) => {
            startPresence(room);
            wireLobbyHandlers();
            imView.startWatchingPresence();
            broadcastPresence();
          },
        });
        ctx.lastInboundTs = Date.now();
        ctx.signedOnAt = Date.now();
        log("reconnect: completed");
        if (!silent) (buddyList.showBanner || (() => {}))("");
      } finally {
        ctx.reconnectInFlight = null;
      }
    })();
    return ctx.reconnectInFlight;
  }

  function wireLobbyHandlers() {
    const actions = getLobbyActions();
    if (!actions) return;

    // Map a peerId to a roster record; the SELF loopback target (used when
    // you message yourself) resolves to our own identity, since we're never
    // in our own roster.
    function recordFor(peerId) {
      if (peerId === SELF) {
        const me = currentIdentity();
        return { pubkey: me.signingPubkey, screenName: me.screenName };
      }
      return getRecord(peerId);
    }

    actions.recvIm(async (payload, peerId) => {
      if (!payload || !payload.sig) {
        warn("im: dropped malformed payload from", peerId);
        return;
      }
      const rec = recordFor(peerId);
      if (!rec) {
        warn("im: no roster record for peerId", peerId, "— peer arrived before presence?");
        return;
      }
      const { sig, ...inner } = payload;
      const ok = await verify(inner, sig, rec.pubkey);
      if (!ok) {
        warn("im: signature FAILED from", shortPub(rec.pubkey));
        return;
      }
      log("im recv:", shortPub(rec.pubkey), "msgId=" + inner.msgId);
      // Render + persist via im-view.
      await imView.onIncoming({
        pubkey: rec.pubkey,
        screenName: rec.screenName,
        msgId: inner.msgId,
        body: inner.body,
        ts: inner.ts,
      });
      // Auto-ack.
      const id = currentIdentity();
      const ackPayload = { msgId: inner.msgId, ts: Date.now() };
      const ackSig = await sign(ackPayload, id.signingPrivateKey);
      try {
        await actions.sendAck({ ...ackPayload, sig: ackSig }, peerId);
      } catch {}
      // Auto-reply if away (once per away session per buddy) — never to self.
      if (peerId !== SELF) await maybeAutoReplyAway(rec.pubkey, peerId);
    });

    actions.recvAck(async (payload, peerId) => {
      if (!payload || !payload.sig) return;
      const rec = recordFor(peerId);
      if (!rec) return;
      const { sig, ...inner } = payload;
      const ok = await verify(inner, sig, rec.pubkey);
      if (!ok) {
        warn("ack: sig FAILED from", shortPub(rec.pubkey));
        return;
      }
      dbg("ack recv:", shortPub(rec.pubkey), "msgId=" + inner.msgId);
      await imView.onAck(rec.pubkey, inner.msgId);
    });

    actions.recvRead(async (payload, peerId) => {
      if (!payload || !payload.sig) return;
      const rec = recordFor(peerId);
      if (!rec) return;
      const { sig, ...inner } = payload;
      const ok = await verify(inner, sig, rec.pubkey);
      if (!ok) {
        warn("read: sig FAILED from", shortPub(rec.pubkey));
        return;
      }
      dbg("read recv:", shortPub(rec.pubkey), "count=" + (inner.msgIds || []).length);
      await imView.onRead(rec.pubkey, inner.msgIds || []);
    });

    actions.recvInvite(async (envelope, peerId) => {
      if (!envelope) return;
      const rec = getRecord(peerId);
      if (!rec || !rec.ecdhPubkey) return;
      const id = currentIdentity();
      let inner;
      try {
        inner = await decryptFromPeer(envelope, id.ecdhPrivateKey, rec.ecdhPubkey);
      } catch {
        return;
      }
      if (!inner || !inner.roomSlug) return;
      await invite.showInvite({
        fromName: rec.screenName,
        fromPubkey: rec.pubkey,
        roomSlug: inner.roomSlug,
        password: inner.password || null,
      });
    });

    actions.recvWarn(async (payload) => {
      await handleIncomingWarn(payload);
      buddyList.render();
    });

    actions.recvTyping(async (payload, peerId) => {
      if (!payload || !payload.sig) return;
      const rec = getRecord(peerId);
      if (!rec) return;
      const { sig, ...inner } = payload;
      const ok = await verify(inner, sig, rec.pubkey);
      if (!ok) {
        warn("typing: sig FAILED from", shortPub(rec.pubkey));
        return;
      }
      imView.onTypingPulse(rec.pubkey, rec.screenName);
    });
  }

  async function maybeAutoReplyAway(targetPubkey, peerId) {
    // Need an away status + a non-empty away message.
    const id = currentIdentity();
    // Read live status from presence.
    const myStatus = (await import("../../buddies/presence.js")).getStatus();
    const myAwayMsg = (await import("../../buddies/presence.js")).getAwayMessage();
    if (myStatus !== "away") return;
    if (!myAwayMsg) return;
    if (ctx.autoRepliedThisSession.has(targetPubkey)) return;
    ctx.autoRepliedThisSession.add(targetPubkey);

    const actions = getLobbyActions();
    const msgId = newMsgId();
    const ts = Date.now();
    const body = { text: "[Auto-reply] " + myAwayMsg };
    const payload = { msgId, body, ts };
    const sig = await sign(payload, id.signingPrivateKey);
    try {
      await actions.sendIm({ ...payload, sig }, peerId);
    } catch {}
  }

  async function warnAction(pubkey) {
    const rec = getRecord(findPeerByPubkey(pubkey));
    const name = rec?.screenName || "this user";
    if (
      !(await confirmDialog(`Warn ${name}? This will publicly raise their warning level by 10%.`, {
        title: "Warn",
        okLabel: "Warn",
      }))
    )
      return;
    const ok = await issueWarn(pubkey);
    if (!ok) await alertDialog("You've already warned this user recently.");
    else buddyList.render();
  }

  async function blockAction(pubkey) {
    const rec = getRecord(findPeerByPubkey(pubkey));
    if (
      !(await confirmDialog(
        `Block ${rec?.screenName || "this user"}? Their messages will be hidden from your view.`,
        {
          title: "Block",
          okLabel: "Block",
        },
      ))
    )
      return;
    const { setBuddy } = await import("./storage.js");
    await setBuddy(pubkey, {
      screenName: rec?.screenName || "",
      addedTs: Date.now(),
      notes: "",
      blocked: true,
    });
    buddyList.render();
  }

  // ── One-time wiring on instance build ───────────────────────────────
  invite.setOnAccept(async ({ roomSlug, password }) => {
    await roomView.openFor(roomSlug, password);
  });

  joinChat.setOnJoin(async (slug, password) => {
    await roomView.openFor(slug, password);
  });

  buddyList.setCallbacks({
    onSignOff: handleSignOff,
    onOpenIm: (pubkey) => imView.openFor(pubkey),
    onOpenRoom: (slug) => roomView.openFor(slug),
    onOpenJoinChat: () => joinChat.open(),
    onOpenPrefs: () => prefs.open(),
    onOpenGetInfo: (pubkey) => getinfo.open(pubkey),
    onWarn: warnAction,
  });

  imView.setCallbacks({
    onWarn: warnAction,
    onBlock: blockAction,
    onGetInfo: (pubkey) => getinfo.open(pubkey),
  });

  roomView.setCallbacks({
    onOpenIm: (pubkey) => imView.openFor(pubkey),
    onOpenGetInfo: (pubkey) => getinfo.open(pubkey),
    onSendInvite: async (recipientPubkey) => {
      const slug = await promptDialog("Invite to which room? (e.g. cool-lounge)", {
        title: "Send invite",
        okLabel: "Next",
      });
      if (!slug) return;
      let password = null;
      if (!isInRoom(slug)) {
        password =
          (await promptDialog("Room password (if any):", {
            title: "Send invite",
            okLabel: "Send",
          })) || null;
      }
      const peerId = findPeerByPubkey(recipientPubkey);
      if (!peerId) {
        await alertDialog("Can't reach that user.");
        return;
      }
      const rec = getRecord(peerId);
      if (!rec?.ecdhPubkey) {
        await alertDialog("That user is missing encryption key.");
        return;
      }
      const id = currentIdentity();
      const inner = { roomSlug: slug, fromName: id.screenName, password, ts: Date.now() };
      const envelope = await encryptForPeer(inner, id.ecdhPrivateKey, rec.ecdhPubkey);
      const sig = await sign(envelope, id.signingPrivateKey);
      const actions = getLobbyActions();
      try {
        await actions.sendInvite({ ...envelope, sig }, peerId);
      } catch {}
    },
  });

  signon.setOnSignedOn(handleSignedOn);
  signon.setOnActionsReady((room) => {
    handleActionsReady(room);
    ctx.signedOnSetupDone = true;
  });

  // If the network service disconnects out from under us (user clicked
  // Disconnect in the tray, or a future feature dropped the link), tear
  // down the session and surface the sign-on view with a banner. Going
  // the other way (offline → online) doesn't auto-sign back on — the
  // user has to click Sign On again, which is symmetric with dial-up.
  networkState.on((next, prev) => {
    if (prev === undefined) return;
    if (prev === "online" && next !== "online" && ctx.signedOn) {
      handleSignOff({ reason: "Network disconnected. Sign on again to reconnect." });
    }
  });

  // Diagnostic dumper. Type __talkDiag() in DevTools to see live state.
  installDumper(() => ({
    signedOn: ctx.signedOn,
    myPubkey: currentIdentity()?.signingPubkey,
    myScreenName: currentIdentity()?.screenName,
    myStatus: getMyStatus(),
    rosterSize: rosterDump().length,
    roster: rosterDump().map((r) => ({
      pubkey: shortPub(r.pubkey),
      fullPubkey: r.pubkey,
      screenName: r.screenName,
      status: r.status,
      peerId: r.peerId,
      rooms: r.rooms,
      ts: r.ts,
    })),
    joinedRooms: listJoinedRooms(),
  }));

  return {
    show,
    hide,
    isVisible,
    mount,
    onQuit,
    openIm,
  };
}
