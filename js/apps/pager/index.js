// Pager chat app. Registry entry point: exports show/hide/isVisible
// for the app-registry contract, plus wires the sign-on flow → buddy
// list → IM / chat-room windows, and routes incoming network actions
// to the right view modules.

import { importCss } from "../../css-import.js";
// Per-window content styles are adopted into each window's shadow root by
// mountWindow (manifest `styles`), not the global document — every pager
// window is isolated. Kept as a promise; resolveAppSheets awaits it. The
// view modules import this same promise so all windows share one sheet.
export const styleSheet = importCss(import.meta.url, "./style.css");
// Popover/context-menu styles, on the other hand, are appended to
// document.body by js/apps/pager/popover.js (right-click menus, the
// smiley picker, @-mention autocomplete) — they live OUTSIDE every
// window's shadow, so their CSS must stay on the global document. This is
// the same "global-by-design" exception other apps use for body-mounted
// floaters. Push once at module load.
const popoverStyles = await importCss(import.meta.url, "./popover-styles.css");
document.adoptedStyleSheets.push(popoverStyles);

import * as signon from "./signon-view.js";
import * as buddyList from "./buddy-list-view.js";
import * as imView from "./im-window-view.js";
import * as roomView from "./chat-room-view.js";
import * as joinChat from "./join-chat-view.js";
import * as prefs from "./prefs-view.js";
import * as invite from "./invite-view.js";
import * as getinfo from "./getinfo-view.js";
import * as pagerScripts from "./scripts/index.js";

import { loadOrCreate as loadIdentity, current as currentIdentity } from "../../identity.js";
import { ensureOnline, networkState, SELF } from "../../network/index.js";
import {
  getLobby,
  getLobbyActions,
  signOff as netSignOff,
  rejoinLobby as netRejoinLobby,
  sign,
  newMsgId,
} from "../../pager/net.js";
import {
  start as startPresence,
  stop as stopPresence,
  announceGoodbye,
  findPeerByPubkey,
  getRecord,
  broadcastPresence,
  TOPIC_PRESENCE_CHANGED,
} from "../../pager/presence.js";
import { on as busOn, emit as busEmit } from "../../bus.js";
import { verify, encryptForPeer, decryptFromPeer } from "../../pager/protocol.js";
import { issueWarn, handleIncomingWarn } from "./warnings.js";
import { doorOpen, doorSlam } from "../../pager/sounds.js";
import { isInRoom } from "./rooms.js";
import { beginAutoAway, endAutoAway, getStatus as getMyStatus } from "../../pager/presence.js";
import { screensaverActive } from "../../screensaver-orchestrator.js";
import { log, dbg, warn, shortPub, installDumper } from "../../pager/debug.js";
import { getRoster as rosterDump } from "../../pager/presence.js";
import { listJoinedRooms } from "../../pager/net.js";
import { add as addTray, remove as removeTray, update as updateTray } from "../../taskbar/tray.js";
import { openContextMenu } from "../../context-menu.js";
import { alertDialog, confirmDialog, promptDialog } from "../../dialog.js";
import { toggleAppVisibility, quitApp } from "../../app-registry.js";

let signedOn = false;

const STATUS_LABEL = {
  available: "Available",
  away: "Away",
  idle: "Idle",
  invisible: "Invisible",
  offline: "Offline",
};

function trayLabel() {
  if (!signedOn) return "Pager — Offline";
  return "Pager — " + (STATUS_LABEL[getMyStatus()] || "Available");
}

function refreshTrayLabel() {
  // tray.update silently no-ops when the id isn't registered.
  updateTray("pager", { label: trayLabel() });
}

let unsubTrayPresence = null;
function ensureTrayIcon() {
  // tray.add is idempotent.
  addTray({
    id: "pager",
    label: trayLabel(),
    icon: "px-users",
    onClick: () => toggleAppVisibility("pager"),
    onContextMenu: (e) =>
      openContextMenu(e.clientX, e.clientY, [{ label: "Quit", action: () => quitApp("pager") }]),
  });
  if (!unsubTrayPresence) unsubTrayPresence = busOn(TOPIC_PRESENCE_CHANGED, refreshTrayLabel);
}

export function isVisible() {
  return signon.isVisible() || buddyList.isVisible();
}

// Accepts either a bare pubkey string (legacy intra-OS callers — Cards,
// Wire) OR the {pubkey} object the cross-app scripting dispatcher passes
// when invoking the declared verb. See manifest.verbs.openIm.
export function openIm(arg) {
  const pubkey = typeof arg === "string" ? arg : arg?.pubkey;
  if (!pubkey) return;
  imView.openFor(pubkey);
}

export async function mount() {
  await signon.mount();
}

export async function show() {
  ensureTrayIcon();
  pagerScripts.init();
  await loadIdentity();
  if (!signedOn) {
    await signon.show();
  } else {
    await buddyList.show();
  }
}

export function hide() {
  if (signedOn) {
    buddyList.hide();
  } else {
    signon.hide();
  }
}

// Full teardown. Sign off the network (if signed on), hide any open
// view, drop the tray icon. The registry's loaded-map eviction means
// the next launch re-imports cleanly.
export function onQuit() {
  if (signedOn) {
    try {
      netSignOff();
    } catch {
      /* ignore */
    }
    signedOn = false;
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
  if (unsubTrayPresence) {
    unsubTrayPresence();
    unsubTrayPresence = null;
  }
  pagerScripts.dispose();
  removeTray("pager");
}

let unsubSaver = null;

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
  signedOn = true;
  refreshTrayLabel();
  const lobby = getLobby();
  if (!lobby) return;
  // Defensive: if for some reason onActionsReady wasn't called (e.g.
  // future refactor breaks it), make sure handlers + presence are wired.
  if (!signedOnSetupDone) handleActionsReady(lobby);
  signedOnSetupDone = false;
  // First-run hint: print pubkey to console so the user can paste it into
  // curated-rooms.js if they want to own the curated lobby.
  const id = currentIdentity();
  console.log("[Pager] your signing pubkey is:", id.signingPubkey);
  // Re-broadcast presence now that the WebRTC channel is fully proven.
  await broadcastPresence();
  // Bridge the screensaver state to presence: flip to Away while a saver
  // runs, restore on dismiss. beginAutoAway / endAutoAway are no-ops if
  // the user has manually changed status in the meantime.
  unsubSaver = screensaverActive.on((active, prev) => {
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

let signedOnSetupDone = false;

async function handleSignOff({ reason = "" } = {}) {
  if (!signedOn) return;
  teardownDisconnectionDetection();
  if (unsubSaver) {
    unsubSaver();
    unsubSaver = null;
  }
  if (unsubPendingFlush) {
    Promise.resolve(unsubPendingFlush).then((fn) => fn && fn());
    unsubPendingFlush = null;
  }
  // Sound is best-effort — don't let an audio failure block sign-off.
  try {
    await doorSlam();
  } catch (e) {
    console.warn("[Pager] doorSlam failed", e);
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
  signedOn = false;
  refreshTrayLabel();
  buddyList.hide();
  setTimeout(() => {
    signon.show().then(() => {
      if (reason) signon.setError(reason);
    });
  }, 80);
}

// ── Pending message flush on buddy-online transition ────────────────────
// We need to detect the EDGE from offline→online for each buddy, not just
// "have we ever seen this pubkey." A buddy who was online, then went
// offline, then comes back must trigger another flush.
let unsubPendingFlush = null;
const onlineNow = new Set();
function setupPendingFlush() {
  onlineNow.clear();
  unsubPendingFlush = (async () => {
    const { getRoster } = await import("../../pager/presence.js");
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
        if (onlineNow.has(pk)) continue;
        onlineNow.add(pk);
        imView.flushPendingFor(pk).catch((e) => console.warn("[Pager] flushPendingFor failed", e));
      }
      // Newly offline → drop from set so a future return triggers flush.
      for (const pk of onlineNow) {
        if (!current.has(pk)) onlineNow.delete(pk);
      }
    });
  })();
}

// ── Disconnection detection ─────────────────────────────────────────────
// Trystero doesn't expose a single "transport disconnected" event we can
// rely on. We detect it three ways:
//   1. window 'offline' event — laptop wifi drops, etc.
//   2. Watchdog: if we used to have peers and now there's been no peer
//      presence traffic for 3× the heartbeat interval (~3 min), assume
//      the WebRTC channel rotted. Heartbeats from peers should arrive
//      every 60s; missing 3 in a row is decisive.
//   3. Page becoming visible after being hidden for >5 min — the OS may
//      have suspended all networking; safer to force a clean reconnect.
let watchdogTimer = null;
let lastInboundTs = 0;
let unsubInbound = null;
let everSeenPeer = false;
let lastHiddenAt = 0;
const WATCHDOG_INTERVAL_MS = 30_000;
const SILENCE_THRESHOLD_MS = 3 * 60_000;
const SUSPENSION_THRESHOLD_MS = 5 * 60_000;

function noteInbound() {
  lastInboundTs = Date.now();
}

function setupDisconnectionDetection() {
  lastInboundTs = Date.now();
  signedOnAt = Date.now();
  lonelyRejoinAttempts = 0;
  silenceRejoinTried = false;
  everSeenPeer = false;
  window.addEventListener("offline", onBrowserOffline);
  document.addEventListener("visibilitychange", onVisibilityChange);
  // Watch presence: any verified inbound presence updates lastInboundTs.
  // Also note when we first see a peer in the roster.
  import("../../pager/presence.js").then(({ getRoster }) => {
    unsubInbound = busOn(TOPIC_PRESENCE_CHANGED, () => {
      const r = getRoster();
      if (r.length > 0) {
        everSeenPeer = true;
        noteInbound();
      }
    });
  });
  watchdogTimer = setInterval(tickWatchdog, WATCHDOG_INTERVAL_MS);
}

function teardownDisconnectionDetection() {
  window.removeEventListener("offline", onBrowserOffline);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  if (unsubInbound) {
    unsubInbound();
    unsubInbound = null;
  }
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}

function onBrowserOffline() {
  console.warn("[Pager] browser went offline");
  handleSignOff({ reason: "You went offline. Sign on again to reconnect." });
}

function onVisibilityChange() {
  if (document.hidden) {
    lastHiddenAt = Date.now();
    return;
  }
  // Just became visible after being hidden for a while. Re-broadcast
  // presence so peers (who may have given up on us) re-pair, and let
  // the silence watchdog catch a *real* dead-channel disconnect on its
  // own 3-minute timer. The previous behavior forced a sign-off here,
  // which was noisy — Trystero's torrent strategy re-announces on its
  // own and usually recovers without ceremony.
  if (lastHiddenAt && Date.now() - lastHiddenAt > SUSPENSION_THRESHOLD_MS) {
    log(
      "tab visible after >" +
        SUSPENSION_THRESHOLD_MS / 60000 +
        "min hidden — re-broadcasting presence",
    );
    broadcastPresence();
  }
  lastHiddenAt = 0;
}

function tickWatchdog() {
  // Have we seen anyone yet this session? If not, try a silent rejoin
  // a few times — sometimes BitTorrent trackers don't pair the two
  // peers up on the first announce, and a fresh announce fixes it.
  if (!everSeenPeer) {
    const aloneFor = Date.now() - signedOnAt;
    if (aloneFor > ALONE_REJOIN_THRESHOLD_MS && lonelyRejoinAttempts < MAX_LONELY_REJOINS) {
      lonelyRejoinAttempts++;
      log(
        "alone for",
        Math.round(aloneFor / 1000),
        "sec — silent rejoin attempt",
        lonelyRejoinAttempts,
      );
      reconnect({ silent: true }).catch((e) => console.warn("[Pager] silent rejoin failed", e));
    }
    return;
  }
  // We've seen peers before but it's gone quiet for too long. Try one
  // silent rejoin before escalating to a forced sign-off — usually
  // recovers without ever showing the Sign On dialog.
  const silentFor = Date.now() - lastInboundTs;
  if (silentFor > SILENCE_THRESHOLD_MS) {
    if (!silenceRejoinTried) {
      silenceRejoinTried = true;
      log("silent for", Math.round(silentFor / 1000), "sec — attempting silent rejoin");
      reconnect({ silent: true })
        .then(() => {
          lastInboundTs = Date.now();
        })
        .catch(() => {
          console.warn("[Pager] silent rejoin failed, forcing sign-off");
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
const ALONE_REJOIN_THRESHOLD_MS = 45_000;
const MAX_LONELY_REJOINS = 3;
let lonelyRejoinAttempts = 0;
let silenceRejoinTried = false;
let signedOnAt = 0;
let reconnectInFlight = null;
async function reconnect({ silent = false } = {}) {
  if (!signedOn) return;
  if (reconnectInFlight) return reconnectInFlight;
  if (!silent) {
    const banner = buddyList.showBanner || (() => {});
    banner("Reconnecting…", "info");
  }
  // Tear down any state attached to the old room before swapping it.
  stopPresence();
  imView.stopWatchingPresence();
  reconnectInFlight = (async () => {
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
      lastInboundTs = Date.now();
      signedOnAt = Date.now();
      log("reconnect: completed");
      if (!silent) (buddyList.showBanner || (() => {}))("");
    } finally {
      reconnectInFlight = null;
    }
  })();
  return reconnectInFlight;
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
    // Mirror onto the bus for scripts (mIRC private/query). chan is empty
    // for a DM; buddy carries the stable sender pubkey.
    busEmit("pager.private", {
      chan: "",
      nick: rec.screenName ?? "",
      text: inner.body?.text ?? "",
      buddy: rec.pubkey,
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

const autoRepliedThisSession = new Set();
async function maybeAutoReplyAway(targetPubkey, peerId) {
  // Need an away status + a non-empty away message.
  const id = currentIdentity();
  // Read live status from presence.
  const myStatus = (await import("../../pager/presence.js")).getStatus();
  const myAwayMsg = (await import("../../pager/presence.js")).getAwayMessage();
  if (myStatus !== "away") return;
  if (!myAwayMsg) return;
  if (autoRepliedThisSession.has(targetPubkey)) return;
  autoRepliedThisSession.add(targetPubkey);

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

invite.setOnAccept(async ({ roomSlug, password }) => {
  await roomView.openFor(roomSlug, password);
});

joinChat.setOnJoin(async (slug, password) => {
  await roomView.openFor(slug, password);
});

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
  signedOnSetupDone = true;
});

// If the network service disconnects out from under us (user clicked
// Disconnect in the tray, or a future feature dropped the link), tear
// down the session and surface the sign-on view with a banner. Going
// the other way (offline → online) doesn't auto-sign back on — the
// user has to click Sign On again, which is symmetric with dial-up.
networkState.on((next, prev) => {
  if (prev === undefined) return;
  if (prev === "online" && next !== "online" && signedOn) {
    handleSignOff({ reason: "Network disconnected. Sign on again to reconnect." });
  }
});

// Diagnostic dumper. Type __pagerDiag() in DevTools to see live state.
installDumper(() => ({
  signedOn,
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
