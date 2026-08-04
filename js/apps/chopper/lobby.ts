// Net Battle lobby — opaque overlay interface. openLobby accepts callbacks
// for all DOM operations and returns a Promise that resolves with one of:
//   { kind: 'host' }
//   { kind: 'join', matchId }
//   { kind: 'cancel' }
// when the user has picked an action.
//
// While open, the lobby polls getLobbySnapshot() every 500ms to refresh
// the PLAYERS ONLINE + OPEN MATCHES lists. The poll interval is cleared
// on every exit path (host, join, cancel).

import { joinLobby, getLobbySnapshot } from "./net.ts";

export type LobbyResult = { kind: "host" } | { kind: "join"; matchId: string } | { kind: "cancel" };

export interface LobbyCallbacks {
  setStatusText(text: string): void;
  setPeersList(peers: Array<{ screenName: string | null; inMatch: boolean }>): void;
  setMatchesList(
    matches: Array<{ matchId: string; label: string | null; onJoin: () => void }>,
  ): void;
  setHostButtonHandler(fn: () => void): void;
  setLeaveButtonHandler(fn: () => void): void;
  show(): void;
  hide(): void;
}

export async function openLobby(callbacks: LobbyCallbacks): Promise<LobbyResult> {
  callbacks.show();
  callbacks.setStatusText("Connecting…");

  // ensureOnline() / joinRoom may throw (user cancels the dial-up modal,
  // network is genuinely unreachable). Surface the failure in the status
  // line so the user can read it, and resolve to 'cancel' so the caller
  // restores the menu without further error handling.
  try {
    await joinLobby();
  } catch (e) {
    console.warn("[chopper-lobby] joinLobby failed:", e);
    callbacks.setStatusText("Network unavailable");
    // Give the user a moment to read the message before bouncing back.
    await new Promise((res) => setTimeout(res, 1200));
    callbacks.hide();
    return { kind: "cancel" };
  }

  callbacks.setStatusText("Waiting for players…");

  let interval: number | null = null;
  let resolveFn: (r: LobbyResult) => void = () => {};
  const result = new Promise<LobbyResult>((res) => {
    resolveFn = res;
  });

  function refresh() {
    const snap = getLobbySnapshot();
    const peers = snap.peers.map((p) => ({
      screenName: p.screenName ?? null,
      inMatch: p.inMatch ?? false,
    }));
    callbacks.setPeersList(peers);

    const matchesWithHandlers = snap.matches.map((m) => ({
      matchId: m.matchId,
      label: m.label ?? null,
      onJoin: () => {
        cleanup();
        resolveFn({ kind: "join", matchId: m.matchId });
      },
    }));
    callbacks.setMatchesList(matchesWithHandlers);
  }

  interval = setInterval(refresh, 500);
  refresh();

  let hostClicked = false;
  let leaveClicked = false;

  callbacks.setHostButtonHandler(() => {
    if (hostClicked) return;
    hostClicked = true;
    cleanup();
    resolveFn({ kind: "host" });
  });

  callbacks.setLeaveButtonHandler(() => {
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
    callbacks.hide();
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
