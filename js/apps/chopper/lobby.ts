// Net Battle lobby — HTML overlay. openLobby(rootEl, statusEl) returns
// a Promise that resolves with one of:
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

export type LobbyResult = { kind: "host" } | { kind: "join"; matchId: string } | { kind: "cancel" };

export async function openLobby(rootEl: HTMLElement, statusEl: HTMLElement): Promise<LobbyResult> {
  rootEl.classList.add("is-visible");
  rootEl.hidden = false;
  statusEl.textContent = "Connecting…";

  // ensureOnline() / joinRoom may throw (user cancels the dial-up modal,
  // network is genuinely unreachable). Surface the failure in the status
  // line so the user can read it, and resolve to 'cancel' so the caller
  // restores the menu without further error handling.
  try {
    await joinLobby();
  } catch (e) {
    console.warn("[chopper-lobby] joinLobby failed:", e);
    statusEl.textContent = "Network unavailable";
    // Give the user a moment to read the message before bouncing back.
    await new Promise((res) => setTimeout(res, 1200));
    rootEl.classList.remove("is-visible");
    rootEl.hidden = true;
    return { kind: "cancel" };
  }

  statusEl.textContent = "Waiting for players…";

  const peersUl = rootEl.querySelector(".chopper-lobby-peers")!;
  const matchesUl = rootEl.querySelector(".chopper-lobby-matches")!;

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
    peersUl.replaceChildren();
    for (const p of snap.peers) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      const tag = document.createElement("span");
      name.textContent = p.screenName || "(anon)";
      tag.textContent = p.inMatch ? "— in match" : "";
      li.append(name, tag);
      peersUl.appendChild(li);
    }
    matchesUl.replaceChildren();
    for (const m of snap.matches) {
      const li = document.createElement("li");
      const label = document.createElement("span");
      // Match labels are derived from a peer's screen name — same
      // story. textContent guards against angle brackets etc.
      label.textContent = m.label || m.matchId;
      const join = document.createElement("button");
      join.textContent = "Join";
      join.addEventListener("click", () => {
        cleanup();
        resolveFn({ kind: "join", matchId: m.matchId });
      });
      li.append(label, join);
      matchesUl.appendChild(li);
    }
  }

  interval = setInterval(refresh, 500);
  refresh();

  // { once: true } so each button can only resolve the Promise a single
  // time. cleanup() also cancels the refresh interval and hides the
  // overlay before the caller takes over.
  rootEl.querySelector('[data-act="host"]')!.addEventListener(
    "click",
    () => {
      cleanup();
      resolveFn({ kind: "host" });
    },
    { once: true },
  );
  rootEl.querySelector('[data-act="leave"]')!.addEventListener(
    "click",
    () => {
      cleanup();
      resolveFn({ kind: "cancel" });
    },
    { once: true },
  );

  function cleanup() {
    if (interval !== null) {
      clearInterval(interval);
      interval = null;
    }
    rootEl.classList.remove("is-visible");
    rootEl.hidden = true;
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
