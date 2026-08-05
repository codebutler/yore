// Net Battle lobby — HTML overlay. openLobby(els) takes the overlay's
// six opaque element handles from the driver — { root, status, peers,
// matches, hostBtn, leaveBtn } (LobbyElements below) — rather than
// querying for them itself, and returns a Promise that resolves with
// one of:
//   { kind: 'host' }
//   { kind: 'join', matchId }
//   { kind: 'cancel' }
// when the user has picked an action. The caller takes it from there:
// hostMatch() / joinMatch() / reopen menu — index.js Task 26 wires this.
//
// While open, the lobby polls getLobbySnapshot() every 500ms to refresh
// the PLAYERS ONLINE + OPEN MATCHES lists. The poll interval is cleared
// on every exit path (host, join, cancel).

import { joinLobby, getLobbySnapshot } from "./net.ts";
import { createEl, wrapUnknown } from "../../../sdk/platform/dom.ts";

export type LobbyResult = { kind: "host" } | { kind: "join"; matchId: string } | { kind: "cancel" };

export interface LobbyElements {
  root: unknown;
  status: unknown;
  peers: unknown;
  matches: unknown;
  hostBtn: unknown;
  leaveBtn: unknown;
}

export async function openLobby(els: LobbyElements): Promise<LobbyResult> {
  const root = wrapUnknown(els.root);
  const status = wrapUnknown(els.status);
  const peersUl = wrapUnknown(els.peers);
  const matchesUl = wrapUnknown(els.matches);
  const hostBtn = wrapUnknown(els.hostBtn);
  const leaveBtn = wrapUnknown(els.leaveBtn);

  root.addClass("is-visible");
  root.setHidden(false);
  status.text("Connecting…");

  // ensureOnline() / joinRoom may throw (user cancels the dial-up modal,
  // network is genuinely unreachable). Surface the failure in the status
  // line so the user can read it, and resolve to 'cancel' so the caller
  // restores the menu without further error handling.
  try {
    await joinLobby();
  } catch (e) {
    console.warn("[chopper-lobby] joinLobby failed:", e);
    status.text("Network unavailable");
    // Give the user a moment to read the message before bouncing back.
    await new Promise((res) => setTimeout(res, 1200));
    root.removeClass("is-visible");
    root.setHidden(true);
    return { kind: "cancel" };
  }

  status.text("Waiting for players…");

  let interval: number | null = null;
  let resolveFn: (r: LobbyResult) => void = () => {};
  const result = new Promise<LobbyResult>((res) => {
    resolveFn = res;
  });

  function refresh() {
    const snap = getLobbySnapshot();
    // textContent + appendChild only — peer screen names are user-
    // controlled and must never reach innerHTML. The escapeHtml() helper
    // below is kept for any future call sites that need it.
    peersUl.clearChildren();
    for (const p of snap.peers) {
      const li = createEl("li");
      const name = createEl("span");
      const tag = createEl("span");
      name.text(p.screenName || "(anon)");
      tag.text(p.inMatch ? "— in match" : "");
      li.append(name);
      li.append(tag);
      peersUl.append(li);
    }
    matchesUl.clearChildren();
    for (const m of snap.matches) {
      const li = createEl("li");
      const label = createEl("span");
      // Match labels are derived from a peer's screen name — same
      // story. textContent guards against angle brackets etc.
      label.text(m.label || m.matchId);
      const join = createEl("button");
      join.text("Join");
      join.on("click", () => {
        cleanup();
        resolveFn({ kind: "join", matchId: m.matchId });
      });
      li.append(label);
      li.append(join);
      matchesUl.append(li);
    }
  }

  interval = setInterval(refresh, 500);
  refresh();

  // Button clicks resolve the Promise a single time. cleanup() also
  // cancels the refresh interval and hides the overlay before the caller
  // takes over.
  let hostClicked = false;
  let leaveClicked = false;
  hostBtn.on("click", () => {
    if (hostClicked) return;
    hostClicked = true;
    cleanup();
    resolveFn({ kind: "host" });
  });
  leaveBtn.on("click", () => {
    if (leaveClicked) return;
    leaveClicked = true;
    cleanup();
    resolveFn({ kind: "cancel" });
  });

  function cleanup() {
    if (interval !== null) {
      clearInterval(interval);
      interval = null;
    }
    root.removeClass("is-visible");
    root.setHidden(true);
  }

  return result;
}

// Kept for any future string-concat caller; the live refresh path uses
// textContent + DOM nodes so it can't inject markup.
// eslint-disable-next-line no-unused-vars
function escapeHtml(s: unknown) {
  const map: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
  return String(s ?? "").replace(/[&<>"]/g, (c) => map[c]);
}
