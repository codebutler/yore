// Chopper — faithful Armor Alley homage. Side-scrolling 2D RTS with
// player-flown helicopter, autonomous ground armies, three difficulty
// levels, and P2P multiplayer.
//
// This module is the public surface (show/hide/onQuit/isVisible) and
// owns the cb-window mount. Game simulation lives in game.js;
// rendering in render.js; input in input.js. Lifecycle mirrors the
// pinball pattern: the window stays in DOM across hide/show, so a
// paused match is resumed instead of restarted.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { getProc } from "../../app-registry.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { createGame, WORLD_H, WORLD_W } from "./game.js";
import { createAI } from "./ai.js";
import { renderFrame, readTheme, renderRadar } from "./render.js";
import { attachInput } from "./input.js";
import { createAlerts } from "./alerts.js";
import * as sound from "./sound.js";
import { openLobby } from "./lobby.js";
import {
  hostMatch,
  joinMatch,
  leaveLobby,
  leaveMatch,
  sendState,
  sendInput,
  onState,
  onInput,
  onPeerJoined,
  onPeerLeft,
} from "./net.js";

const TITLE = "Chopper";
const STATE_HZ = 20;

export function create() {
  // Process record — the registry tracks RAFs, observers, and teardowns
  // so `killApp('chopper')` can clean up even if onQuit() is bypassed.
  const proc = getProc("chopper");

  let win = null;
  let root = null;
  let canvas = null;
  let ctx = null;
  let game = null;
  let ai = null;
  let rafId = null;
  let lastT = 0;
  const camera = { x: 0, y: 0, w: 640, h: WORLD_H };
  let theme = null;
  let input = null;
  let radarCanvas = null;
  let radarCtx = null;
  let overlayEl = null;
  let orderPanelEl = null;
  // Statusbar element refs — cached once after the template mounts so we
  // don't querySelector on every frame.
  let hpBarFill = null;
  let fuelBarFill = null;
  let ammoEl = null;
  let baseHpEl = null;
  let fundsEl = null;
  let alertBarEl = null;
  let alerts = null;
  let menuEl = null;
  let lobbyEl = null;
  let paused = false;
  // Last-selected difficulty drives restart() from the game-over overlay.
  // Updated whenever the user picks a New Game option from the menu.
  let currentDifficulty = "armor-alley";

  // ── Multiplayer ────────────────────────────────────────────────────
  // When `mp` is null we're in single-player; ai.tick + game.tick run
  // locally as usual. When `mp` is set, the RAF loop branches:
  //   - host:   feeds local player input, ticks the sim, broadcasts at
  //             STATE_HZ. The joiner's input arrives via onInput() and is
  //             fed into the 'enemy' side.
  //   - joiner: sends local input to the host each frame and does NOT
  //             tick the sim — the most recent applySnapshot() drives the
  //             renderer. Camera + colors flip via viewSide='enemy'.
  let mp = null; // null | { role: 'host'|'joiner' }
  let mpInputOff = null; // unsubscribe from onInput  (host only)
  let mpStateOff = null; // unsubscribe from onState  (joiner only)
  let mpPeerLeftOff = null; // unsubscribe from onPeerLeft

  let lastStateSentMs = 0;

  // Countdown gate: game.tick is skipped until performance.now() reaches
  // this timestamp. Set by runCountdown() at the start of every match
  // (host + joiner each run their own 3·2·1·GO! lead-in; the clocks
  // don't need to be synced for a 3-second cosmetic intro).
  let gameStartAt = 0;

  // Rematch vote-watch timeout (Net Battle). Cleared on EXIT or when both
  // peers vote. After 10s with mismatched votes, the timeout clears the
  // watcher but the EXIT button still works.
  let rematchTimeoutId = null;
  let rematchWatchId = null;

  function isVisible() {
    const w = win || getSingletonWindow("chopper");
    return !!(w && !w.classList.contains("minimized") && !w.dataset.closed);
  }

  async function show() {
    const mountedWin = await mountWindow({
      app: "chopper",
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [styleSheet],
      minWidth: 720,
      minHeight: 440,
      width: 960,
      height: 480,
      body: () => loadTemplate("js/apps/chopper/template.html", "tpl-chopper"),
      setup: wireUp,
    });
    showWindowGroup(mountedWin);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    stopLoop();
    sound.stopRotor();
    if (input) {
      input.teardown();
      input = null;
    }
    // If we were in a match, leave it so the peer's onPeerLeave handler
    // fires and they get a forfeit win instead of a hung match.
    if (mp) endMatch();
    // Reset cached refs so the next launch creates a fresh instance.
    win = null;
    root = null;
    canvas = null;
    ctx = null;
    game = null;
    ai = null;
  }

  function wireUp(mountedWin, contentRoot) {
    win = mountedWin;
    root = contentRoot;

    canvas = root.querySelector(".chopper-canvas");
    ctx = canvas.getContext("2d");
    radarCanvas = root.querySelector(".chopper-radar-canvas");
    radarCtx = radarCanvas.getContext("2d");
    overlayEl = root.querySelector(".chopper-overlay");
    orderPanelEl = root.querySelector(".chopper-order-panel");
    for (const btn of orderPanelEl.querySelectorAll(".chopper-order-row")) {
      btn.addEventListener("click", () => {
        game.queueOrder("player", btn.dataset.unit);
        refreshOrderPanel();
      });
    }
    cacheStatusEls();
    alertBarEl = root.querySelector(".chopper-alert-bar");
    alerts = createAlerts(alertBarEl, { onPush: () => sound.pip() });
    lobbyEl = root.querySelector(".chopper-lobby");
    wireMuteButton();
    wireMenu();
    sizeCanvas();
    sizeRadar();

    const ro = new ResizeObserver(() => {
      sizeCanvas();
      sizeRadar();
    });
    proc.observe(ro);
    ro.observe(canvas);
    ro.observe(radarCanvas);

    game = createGame({ difficulty: currentDifficulty });
    ai = createAI(game, currentDifficulty);
    theme = readTheme(win);

    // Initial camera; sizeCanvas() above has already set camera.w/h, but
    // re-initialize x/y here so a fresh game starts at the left edge.
    // updateCamera() will pan it to follow the player chopper each frame.
    camera.x = 0;
    camera.y = 0;

    input = attachInput(win, canvas, {
      getCamera: () => camera,
      getCanvasSize: () => ({ cw: canvas.width, ch: canvas.height }),
      onMissileLaunch: () => game.launchSmartMissile("player"),
      onOrderToggle: (open) => {
        orderPanelEl.hidden = !open;
        if (open) refreshOrderPanel();
      },
      onOrderUnit: (id) => {
        game.queueOrder("player", id);
        refreshOrderPanel();
      },
      // P-key (and Escape in future) toggles the pause menu. Routed
      // through the same togglePause() that the toolbar Pause button
      // calls, so the two paths stay in sync.
      onPauseToggle: () => togglePause(),
    });

    // Open the menu the first time the window mounts. The user picks a
    // difficulty (or Resume on subsequent opens) before the sim runs.
    openMenu(true);

    // Belt-and-suspenders teardowns for `killApp('chopper')`. onQuit()
    // still runs first on a normal close; these only fire if onQuit was
    // skipped or threw. Each guards against re-entry so a partial
    // teardown is safe to call after quit().
    proc.registerTeardown(() => sound.stopRotor());
    proc.registerTeardown(() => {
      if (mp) {
        leaveMatch();
        leaveLobby();
      }
    });
    proc.registerTeardown(() => {
      if (input) {
        input.teardown();
        input = null;
      }
    });

    startLoop();
  }

  // Install the pause-menu click listener exactly once. Subsequent
  // open/close calls only flip visibility — no extra listeners.
  function wireMenu() {
    menuEl = root.querySelector(".chopper-pause-menu");
    // Async handler: Net Battle awaits the lobby Promise. Other branches
    // are synchronous but inherit the async wrapper so we don't need two
    // separate listeners.
    menuEl.addEventListener("click", async (e) => {
      const act = e.target.closest("button")?.dataset.act;
      if (!act) return;
      if (act === "resume") {
        closeMenu();
        return;
      }
      if (act === "quit") {
        closeMenu();
        hide();
        return;
      }
      if (act.startsWith("new-")) {
        const diff = act.slice(4);
        if (diff === "net-battle") {
          // If a prior match is still wired up (e.g. user opens New Game
          // mid-match), tear it down before entering the lobby flow.
          if (mp) endMatch();
          closeMenu();
          const statusEl = lobbyEl.querySelector(".chopper-lobby-status");
          const result = await openLobby(lobbyEl, statusEl);
          if (result.kind === "cancel") {
            leaveLobby();
            openMenu(true);
            return;
          }
          if (result.kind === "host") {
            const m = await hostMatch();
            // The lobby is hidden by openLobby's cleanup; show a banner
            // via the pause menu title until the joiner arrives.
            menuEl.querySelector(".chopper-menu-title").textContent =
              `Hosting ${m.matchId} — waiting for opponent…`;
            menuEl.querySelector('[data-act="resume"]').hidden = true;
            menuEl.classList.add("is-visible");
            menuEl.hidden = false;
            paused = true;
            // When the joiner connects, swap into match mode.
            const off = onPeerJoined(async () => {
              off();
              menuEl.classList.remove("is-visible");
              menuEl.hidden = true;
              lobbyEl.classList.remove("is-visible");
              lobbyEl.hidden = true;
              paused = false;
              await startMatchGame("host");
            });
            return;
          }
          if (result.kind === "join") {
            await joinMatch(result.matchId);
            lobbyEl.classList.remove("is-visible");
            lobbyEl.hidden = true;
            await startMatchGame("joiner");
            return;
          }
          return;
        }
        closeMenu();
        // Switching to a single-player difficulty mid-match: tear down
        // the MP state so the RAF loop reverts to the SP branch.
        if (mp) endMatch();
        currentDifficulty = diff;
        // Clear any lingering game-over overlay from the previous match
        // so the new game's frames render unobscured.
        if (overlayEl) overlayEl.classList.remove("is-visible");
        game = createGame({ difficulty: diff });
        ai = createAI(game, diff);
      }
    });

    // Toolbar New Game button always reopens the menu (initial=true so
    // Resume is hidden — picking a difficulty starts a fresh match).
    const newBtn = root.querySelector('[data-act="new-game"]');
    if (newBtn) newBtn.addEventListener("click", () => openMenu(true));

    // Toolbar Pause button mirrors P-key + Escape behavior.
    const pauseBtn = root.querySelector('[data-act="pause"]');
    if (pauseBtn) {
      pauseBtn.hidden = false;
      pauseBtn.addEventListener("click", () => togglePause());
    }
  }

  function openMenu(initial = false) {
    if (!menuEl) return;
    menuEl.querySelector(".chopper-menu-title").textContent = initial ? "CHOPPER" : "PAUSED";
    menuEl.querySelector('[data-act="resume"]').hidden = initial;
    menuEl.classList.add("is-visible");
    menuEl.hidden = false;
    paused = true;
  }

  function closeMenu() {
    if (!menuEl) return;
    menuEl.classList.remove("is-visible");
    menuEl.hidden = true;
    paused = false;
  }

  function togglePause() {
    // Pause is single-player only. In Net Battle the sim is host-
    // authoritative and runs on the host's wall clock — pausing one peer
    // would desync them, so we short-circuit here. The toolbar Pause
    // button is also hidden via setPauseButtonVisibility() whenever a
    // match starts/ends. Escape still releases pointer lock (input.js
    // handles that path on its own).
    if (mp) return;
    if (paused) closeMenu();
    else openMenu(false);
  }

  // Show/hide the toolbar Pause button based on MP state. Called from
  // startMatchGame, endMatch, and wireUp so the button never lingers
  // visible during a match.
  function setPauseButtonVisibility() {
    if (!root) return;
    const pauseBtn = root.querySelector('[data-act="pause"]');
    if (pauseBtn) pauseBtn.hidden = !!mp;
  }

  function sizeCanvas() {
    const r = canvas.getBoundingClientRect();
    // Use CSS pixels for the canvas backing store; the world→screen
    // transform in render.js scales world coords to whatever size we set.
    canvas.width = Math.max(1, Math.round(r.width));
    canvas.height = Math.max(1, Math.round(r.height));
    camera.w = canvas.width;
    camera.h = canvas.height * (WORLD_H / 360);
  }

  function sizeRadar() {
    if (!radarCanvas) return;
    const r = radarCanvas.getBoundingClientRect();
    radarCanvas.width = Math.max(1, Math.round(r.width));
    radarCanvas.height = 28;
  }

  // Wire the toolbar mute button: glyph + click handler. The icon set
  // (pixelarticons) ships volume-2 (sound) and volume-x (muted) — we
  // swap the span class on each toggle. Per project convention we
  // never use a unicode glyph for UI; this stays an SVG icon font.
  function wireMuteButton() {
    const btn = root.querySelector(".chopper-mute");
    if (!btn) return;
    const render = () => {
      const cls = sound.isMuted() ? "px-volume-x" : "px-volume-2";
      btn.innerHTML = `<span class="px-icon ${cls}"></span>`;
    };
    render();
    btn.addEventListener("click", () => {
      sound.setMuted(!sound.isMuted());
      render();
    });
  }

  // Stash statusbar element refs once. The template never re-renders these
  // across hide/show, so a single cache lives for the window's lifetime.
  function cacheStatusEls() {
    hpBarFill = root.querySelector('.chopper-bar-fill[data-bar="hp"]');
    fuelBarFill = root.querySelector('.chopper-bar-fill[data-bar="fuel"]');
    ammoEl = root.querySelector('.chopper-stat-val[data-stat="ammo"]');
    baseHpEl = root.querySelector('.chopper-stat-val[data-stat="base-hp"]');
    fundsEl = root.querySelector(".chopper-funds-val");
  }

  // Push current game state into the statusbar each frame. Bails out
  // silently if the local heli is gone (e.g. mid-rebuild) — bars hold
  // their last value. `viewSide` is the side the local peer plays
  // ('player' for host/SP, 'enemy' for joiner) so MP joiners see their
  // own fuel/ammo/funds in the bar, not the host's.
  function updateStatusbar(viewSide = "player") {
    const h = game.state.helicopters.find((x) => x.side === viewSide);
    if (!h) return;
    hpBarFill.style.width = Math.max(0, h.hp / 25) * 100 + "%";
    fuelBarFill.style.width = Math.max(0, h.fuel) * 100 + "%";
    ammoEl.textContent = `${Math.floor(h.ammo.gun)} / ${Math.floor(h.ammo.bomb)} / ${Math.floor(h.ammo.missile)}`;
    const myBase = game.state.bases.find((b) => b.side === viewSide);
    baseHpEl.textContent = String(Math.max(0, Math.floor(myBase?.hp ?? 0)));
    fundsEl.textContent = String(game.state.funds[viewSide] ?? 0);
    refreshOrderPanel(viewSide);
  }

  // Disable order-panel buttons the player can't afford. Costs live in
  // the markup (.cost span) so this stays in sync with template.html
  // without re-importing UNITS here. In MP the joiner's "side" for
  // funds is 'enemy'; in SP/host it's 'player'.
  function refreshOrderPanel(viewSide = "player") {
    if (!orderPanelEl) return;
    const funds = game.state.funds[viewSide] ?? 0;
    for (const btn of orderPanelEl.querySelectorAll(".chopper-order-row")) {
      const cost = +btn.querySelector(".cost").textContent;
      btn.disabled = funds < cost;
    }
  }

  function startLoop() {
    if (rafId !== null) return;
    lastT = performance.now();
    const tick = (now) => {
      rafId = proc.rAF(tick);
      if (!win || win.classList.contains("minimized")) {
        lastT = now;
        return;
      }
      const dt = Math.min(50, now - lastT);
      lastT = now;
      // The local input bundle is shared across all three branches
      // (single-player, host, joiner) — compute once.
      let inputPacket = null;
      if (input) {
        input.updateWorldAim();
        inputPacket = {
          aimX: input.state.aimX,
          aimY: input.state.aimY,
          firing: input.state.firing,
          bombing: input.state.bombing,
        };
      }
      // Countdown gate: in the first ~3.2s of every match the sim is
      // frozen on both peers (host doesn't tick, joiner doesn't send
      // input). Renderer + camera still run so the player sees the
      // 3·2·1·GO! overlay on top of a static battlefield.
      const counting = now < gameStartAt;
      if (mp) {
        // ── Multiplayer ────────────────────────────────────────────
        if (mp.role === "host") {
          // Host: own input drives 'player'; joiner input arrives via
          // onInput → game.input('enemy', …) outside this loop.
          if (inputPacket && !counting) game.input("player", inputPacket);
          if (!counting) {
            game.tick(dt);
            // Broadcast at STATE_HZ (every 50ms at 20 Hz).
            lastStateSentMs += dt;
            if (lastStateSentMs >= 1000 / STATE_HZ) {
              lastStateSentMs = 0;
              sendState(game.serialize());
            }
          }
        } else {
          // Joiner: send input to the host; never tick the sim locally.
          // The most recent snapshot (already applied via onState) is
          // what drives the renderer.
          if (inputPacket && !counting) sendInput(inputPacket);
        }
      } else {
        // ── Single-player ──────────────────────────────────────────
        if (inputPacket) game.input("player", inputPacket);
        // AI runs BEFORE game.tick so its inputs (enemy heli aim/fire,
        // queued orders) land before the integrator reads them this frame.
        // Pause gates BOTH; the player's own input still flows above so
        // aim updates while paused (cosmetic).
        if (!paused) {
          ai?.tick(dt);
          game.tick(dt);
        }
      }
      // `viewSide` decides whose side is rendered in --c-fg. Joiner is
      // the 'enemy' from the host's perspective; host & single-player
      // are both 'player'.
      const viewSide = mp?.role === "joiner" ? "enemy" : "player";
      updateCamera(viewSide);
      renderFrame(ctx, game, camera, theme, viewSide);
      renderRadar(radarCtx, game, camera, theme, viewSide);
      updateStatusbar(viewSide);
      // Drain new alert tags emitted by the simulation into the bar,
      // then advance the typewriter by this frame's delta. Both peers
      // see the same alerts — the joiner gets them via the snapshot.
      if (game.state.alerts && game.state.alerts.length) {
        for (const a of game.state.alerts) alerts.push(a);
        game.state.alerts.length = 0;
      }
      alerts.tick(now);
      // Rotor sound tracks the local peer's chopper, which is on the
      // viewSide ('player' for host/SP, 'enemy' for joiner).
      const myHeli = game.state.helicopters.find((h) => h.side === viewSide);
      if (myHeli?.alive) {
        sound.startRotor();
        sound.setRotorIntensity(Math.min(1, Math.hypot(myHeli.vx, myHeli.vy) * 4));
      } else {
        sound.stopRotor();
      }
      // Drain one-shot sfx events from the sim. Both peers play sounds —
      // the joiner's snapshot carries the host's sfx queue.
      if (game.state.sfx && game.state.sfx.length) {
        for (const k of game.state.sfx) {
          const fn = sound[k];
          if (typeof fn === "function") fn();
        }
        game.state.sfx.length = 0;
      }
      // Game-over overlay: only mutate DOM / attach a listener on the
      // transition into the gameover state (not every frame). "Won?"
      // is local: in MP, viewSide matches the winning side iff WE won.
      // In MP the overlay is the REMATCH/EXIT panel; in SP it's the
      // click-to-play-again screen.
      if (game.state.over && overlayEl && !overlayEl.classList.contains("is-visible")) {
        const won = game.state.over === viewSide;
        if (mp) showMpGameOverOverlay(won);
        else showGameOverOverlay(won);
      }
      // While the MP game-over panel is up, re-render the vote status
      // line every frame so the joiner's snapshot-driven host vote
      // updates land without extra plumbing.
      if (mp && game.state.over && overlayEl.classList.contains("is-visible")) {
        refreshRematchVoteUI();
      }
    };
    rafId = proc.rAF(tick);
  }

  function stopLoop() {
    if (rafId !== null) {
      proc.cancelRAF(rafId);
      rafId = null;
    }
  }

  // Center the camera on the local peer's helicopter, clamped so we never
  // scroll past the world edges. Runs after game.tick() so the camera
  // tracks the post-integration position. The joiner's "own" heli is the
  // 'enemy' side from the host's perspective — viewSide picks that up.
  function updateCamera(viewSide = "player") {
    const heli = game.state.helicopters.find((h) => h.side === viewSide);
    if (!heli) return;
    let cx = heli.x - camera.w / 2;
    cx = Math.max(0, Math.min(WORLD_W - camera.w, cx));
    camera.x = cx;
  }

  // Populate the overlay (using safe DOM APIs, not innerHTML), show
  // it, and attach a one-shot click handler that restarts the match.
  function showGameOverOverlay(won) {
    overlayEl.textContent = "";
    const title = document.createElement("div");
    title.className = "chopper-overlay-title";
    title.textContent = won ? "VICTORY" : "DEFEAT";
    const sub = document.createElement("div");
    sub.className = "chopper-overlay-sub";
    sub.textContent = "Click to play again";
    overlayEl.appendChild(title);
    overlayEl.appendChild(sub);
    overlayEl.classList.add("is-visible");
    overlayEl.addEventListener("click", restart, { once: true });
  }

  // Throw away the finished match and start a new one. The RAF loop
  // keeps the same `game` binding via the closure-level `let`, so we
  // just reassign and the next frame picks up the new state. Net Battle
  // rematches go through the menu, so here we always drop back to
  // single-player.
  function restart() {
    overlayEl.classList.remove("is-visible");
    if (mp) {
      endMatch();
      // Net Battle has no SP analog; fall back to armor-alley so the
      // post-forfeit screen has something playable behind the menu.
      currentDifficulty = "armor-alley";
    }
    game = createGame({ difficulty: currentDifficulty });
    ai = createAI(game, currentDifficulty);
  }

  // Start a Net Battle game in `role` ('host' | 'joiner'). Allocates a
  // fresh game in net-battle difficulty, wires the transport listeners,
  // and disables the AI (multiplayer has two human pilots — no bot).
  // Caller is responsible for closing the lobby / pause menu first.
  // REMATCH from the game-over overlay re-enters this function so the
  // existing listeners (if any) are torn down first via endMatch().
  async function startMatchGame(role) {
    // Drop any prior MP listeners — REMATCH calls this fresh and the
    // previous match's onInput/onState/onPeerLeft must NOT survive into
    // the new game. Net transport (room) stays open; only the per-game
    // listeners get unwound.
    if (mpInputOff) {
      mpInputOff();
      mpInputOff = null;
    }
    if (mpStateOff) {
      mpStateOff();
      mpStateOff = null;
    }
    if (mpPeerLeftOff) {
      mpPeerLeftOff();
      mpPeerLeftOff = null;
    }
    clearRematchTimers();

    mp = { role };
    setPauseButtonVisibility();
    // Clear any prior overlay (e.g. previous game's VICTORY screen).
    if (overlayEl) overlayEl.classList.remove("is-visible");
    currentDifficulty = "net-battle";
    game = createGame({ difficulty: "net-battle" });
    ai = null;
    // Reset the broadcast cooldown so the host's first snapshot fires
    // immediately rather than waiting up to 50 ms.
    lastStateSentMs = 0;
    if (role === "host") {
      // The joiner controls the 'enemy' side (their helicopter is the
      // chopper that starts at ENEMY_BASE_X). Their input packets arrive
      // here and get merged into that side's heli each frame. We piggy-
      // back the joiner's rematch vote on the same channel — a packet
      // with `rematch: true` updates the host's vote state instead of
      // being fed into the sim.
      mpInputOff = onInput((p) => {
        if (!game) return;
        if (p && p.rematch === true) {
          game.state.joinerRematchVote = true;
        } else {
          game.input("enemy", p);
        }
      });
    } else {
      // Joiner: every received snapshot is applied verbatim. We never
      // call game.tick on the joiner — the host owns the simulation.
      mpStateOff = onState((snap) => game.applySnapshot(snap));
    }
    // If the opposite peer disappears (closed window, lost network),
    // the remaining peer wins by forfeit. The alert + state.over flips
    // the gameover overlay on the next frame.
    mpPeerLeftOff = onPeerLeft(() => {
      if (!game) return;
      const myView = role === "joiner" ? "enemy" : "player";
      game.state.over = myView;
      game.state.alerts.push("Opponent disconnected");
    });
    // 3·2·1·GO! lead-in. runCountdown sets `gameStartAt` so the RAF
    // loop's tick gate flips on its own once the timer expires.
    runCountdown();
  }

  // Render a 3·2·1·GO! sequence on the existing .chopper-overlay node
  // and set `gameStartAt` so the sim stays paused for the full 3.2 s.
  // Each digit dwells ~800 ms; GO! lasts 800 ms then the overlay clears.
  function runCountdown() {
    gameStartAt = performance.now() + 3200;
    if (!overlayEl) return;
    const STEP_MS = 800;
    const steps = ["3", "2", "1", "GO!"];
    overlayEl.classList.add("is-countdown");
    const showStep = (i) => {
      if (i >= steps.length) {
        overlayEl.classList.remove("is-visible");
        overlayEl.classList.remove("is-countdown");
        overlayEl.textContent = "";
        return;
      }
      overlayEl.textContent = "";
      const el = document.createElement("div");
      el.className = "chopper-overlay-count";
      el.textContent = steps[i];
      overlayEl.appendChild(el);
      overlayEl.classList.add("is-visible");
      setTimeout(() => showStep(i + 1), STEP_MS);
    };
    showStep(0);
  }

  // Net Battle game-over overlay: VICTORY/DEFEAT title + REMATCH/EXIT
  // buttons + a small vote-status line. Vote tracking piggybacks on the
  // existing state snapshot (host) and input channel (joiner). After 10s
  // without a matching pair the watcher is dropped but EXIT still works.
  function showMpGameOverOverlay(won) {
    if (!overlayEl) return;
    overlayEl.textContent = "";
    overlayEl.classList.remove("is-countdown");
    const title = document.createElement("div");
    title.className = "chopper-overlay-title";
    title.textContent = won ? "VICTORY" : "DEFEAT";
    const actions = document.createElement("div");
    actions.className = "chopper-overlay-actions";
    const rematchBtn = document.createElement("button");
    rematchBtn.className = "chopper-overlay-btn";
    rematchBtn.dataset.role = "rematch";
    rematchBtn.textContent = "REMATCH";
    rematchBtn.addEventListener("click", onClickRematch);
    const exitBtn = document.createElement("button");
    exitBtn.className = "chopper-overlay-btn";
    exitBtn.dataset.role = "exit";
    exitBtn.textContent = "EXIT";
    exitBtn.addEventListener("click", onClickExitMatch);
    actions.appendChild(rematchBtn);
    actions.appendChild(exitBtn);
    const voteLine = document.createElement("div");
    voteLine.className = "chopper-overlay-vote";
    overlayEl.appendChild(title);
    overlayEl.appendChild(actions);
    overlayEl.appendChild(voteLine);
    overlayEl.classList.add("is-visible");
    // Start the 10s vote window. After it expires, drop the watcher but
    // leave EXIT clickable. The watcher itself runs on the RAF loop via
    // refreshRematchVoteUI — this timeout just disables auto-restart.
    rematchTimeoutId = setTimeout(() => {
      rematchTimeoutId = null;
      if (rematchWatchId) {
        clearInterval(rematchWatchId);
        rematchWatchId = null;
      }
      const vl = overlayEl.querySelector(".chopper-overlay-vote");
      if (vl) vl.textContent = "Rematch window closed.";
    }, 10000);
    // Vote-watch interval. The host is authoritative — it owns the
    // restart action. The joiner just mirrors: once it sees the host has
    // cleared `state.over` (host restarted the game), the joiner clears
    // its own overlay + listeners and runs its local countdown.
    rematchWatchId = setInterval(() => {
      if (!game || !mp) return;
      if (mp.role === "host") {
        if (game.state.hostRematchVote && game.state.joinerRematchVote) {
          // Both voted within the 10s window — restart. The new snapshot
          // (with over=null) will reach the joiner within ~50ms; the
          // joiner side of this same interval picks it up on its next
          // tick and follows.
          clearRematchTimers();
          startMatchGame("host");
        }
      } else {
        // Joiner: the moment the host restarts, the snapshot's `over`
        // field becomes null. That's our signal to flip into a fresh
        // match locally — overlay clears, countdown runs, and the
        // already-attached onState listener keeps feeding us snapshots.
        if (!game.state.over) {
          clearRematchTimers();
          if (overlayEl) overlayEl.classList.remove("is-visible");
          runCountdown();
        }
      }
    }, 100);
  }

  function clearRematchTimers() {
    if (rematchTimeoutId) {
      clearTimeout(rematchTimeoutId);
      rematchTimeoutId = null;
    }
    if (rematchWatchId) {
      clearInterval(rematchWatchId);
      rematchWatchId = null;
    }
  }

  // Sync the REMATCH button + vote-status text to the current vote flags
  // in game.state. Called every frame while the MP game-over panel is up.
  function refreshRematchVoteUI() {
    if (!overlayEl || !game || !mp) return;
    const myVote =
      mp.role === "host" ? !!game.state.hostRematchVote : !!game.state.joinerRematchVote;
    const otherVote =
      mp.role === "host" ? !!game.state.joinerRematchVote : !!game.state.hostRematchVote;
    const btn = overlayEl.querySelector('[data-role="rematch"]');
    if (btn) {
      btn.dataset.voted = myVote ? "true" : "false";
      btn.disabled = myVote;
    }
    const vl = overlayEl.querySelector(".chopper-overlay-vote");
    if (!vl) return;
    // Only overwrite the line while the rematch window is still open;
    // the 10s-timeout handler writes its own "window closed" string and
    // we don't want to stomp on it.
    if (!rematchTimeoutId && !rematchWatchId) return;
    if (myVote && otherVote) vl.textContent = "Restarting…";
    else if (myVote) vl.textContent = "Waiting for opponent…";
    else if (otherVote) vl.textContent = "Opponent wants a rematch.";
    else vl.textContent = "";
  }

  // REMATCH button: vote locally. Host writes its vote into state
  // directly; joiner sends a sentinel via the input channel so the host
  // can update *its* state.joinerRematchVote (which will then echo back
  // on the next snapshot).
  function onClickRematch() {
    if (!game || !mp) return;
    if (mp.role === "host") {
      game.state.hostRematchVote = true;
    } else {
      game.state.joinerRematchVote = true; // local prediction for UI
      sendInput({ rematch: true });
    }
  }

  // EXIT button: leave the match cleanly. The peer sees onPeerLeft and
  // gets a forfeit, but they've already finished this game so nothing
  // "wins" — we just clear the overlay and drop back to the menu.
  function onClickExitMatch() {
    clearRematchTimers();
    if (overlayEl) overlayEl.classList.remove("is-visible");
    endMatch();
    // Restore a single-player game behind the menu (mirrors restart()).
    currentDifficulty = "armor-alley";
    game = createGame({ difficulty: currentDifficulty });
    ai = createAI(game, currentDifficulty);
    openMenu(true);
  }

  // Tear down multiplayer state (called when leaving a match cleanly —
  // e.g. closing the chopper window mid-match). Defensive: each off()
  // guards null so partial setup paths don't throw.
  function endMatch() {
    if (mpInputOff) {
      mpInputOff();
      mpInputOff = null;
    }
    if (mpStateOff) {
      mpStateOff();
      mpStateOff = null;
    }
    if (mpPeerLeftOff) {
      mpPeerLeftOff();
      mpPeerLeftOff = null;
    }
    clearRematchTimers();
    leaveMatch();
    mp = null;
    setPauseButtonVisibility();
  }

  return { show, hide, isVisible, onQuit };
}
