// Net Battle lobby — host/server model. openLobby(host) takes a LobbyHost
// interface providing DOM operations, rather than querying for elements or
// wrapping them itself, and returns a Promise that resolves with one of:
//   { kind: 'host' }
//   { kind: 'join', matchId }
//   { kind: 'cancel' }
// when the user has picked an action. The caller takes it from there:
// hostMatch() / joinMatch() / reopen menu — chopper-window.ts wires this.
//
// While open, the lobby polls getLobbySnapshot() every 500ms to refresh
// the PLAYERS ONLINE + OPEN MATCHES lists. The poll interval is cleared
// on every exit path (host, join, cancel).

import { joinLobby, getLobbySnapshot } from "./net.ts";

export type LobbyResult = { kind: "host" } | { kind: "join"; matchId: string } | { kind: "cancel" };

export interface LobbyHost {
  setVisible(v: boolean): void;
  setStatus(text: string): void;
  setPeers(rows: Array<{ name: string; tag: string }>): void;
  setMatches(rows: Array<{ matchId: string; label: string }>, onJoin: (id: string) => void): void;
  onHost(fn: () => void): void;
  onLeave(fn: () => void): void;
}

export async function openLobby(host: LobbyHost): Promise<LobbyResult> {
  host.setVisible(true);
  host.setStatus("Connecting…");

  // ensureOnline() / joinRoom may throw (user cancels the dial-up modal,
  // network is genuinely unreachable). Surface the failure in the status
  // line so the user can read it, and resolve to 'cancel' so the caller
  // restores the menu without further error handling.
  try {
    await joinLobby();
  } catch (e) {
    console.warn("[chopper-lobby] joinLobby failed:", e);
    host.setStatus("YoreNet unavailable");
    // Give the user a moment to read the message before bouncing back.
    await new Promise((res) => setTimeout(res, 1200));
    host.setVisible(false);
    return { kind: "cancel" };
  }

  host.setStatus("Waiting for players…");

  let interval: number | null = null;
  let resolveFn: (r: LobbyResult) => void = () => {};
  const result = new Promise<LobbyResult>((res) => {
    resolveFn = res;
  });

  function refresh() {
    const snap = getLobbySnapshot();
    host.setPeers(
      snap.peers.map((p) => ({
        name: p.screenName || "(anon)",
        tag: p.inMatch ? "— in match" : "",
      })),
    );
    host.setMatches(
      snap.matches.map((m) => ({
        matchId: m.matchId,
        label: m.label || m.matchId,
      })),
      (matchId: string) => {
        cleanup();
        resolveFn({ kind: "join", matchId });
      },
    );
  }

  interval = setInterval(refresh, 500);
  refresh();

  // Button clicks resolve the Promise a single time. cleanup() also
  // cancels the refresh interval and hides the overlay before the caller
  // takes over.
  let hostClicked = false;
  let leaveClicked = false;
  host.onHost(() => {
    if (hostClicked) return;
    hostClicked = true;
    cleanup();
    resolveFn({ kind: "host" });
  });
  host.onLeave(() => {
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
    host.setVisible(false);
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
