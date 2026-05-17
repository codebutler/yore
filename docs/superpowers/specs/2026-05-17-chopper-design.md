# Chopper — faithful Armor Alley homage

A windowed real-time strategy game in the style of the 1990 Three-Sixty
Pacific game *Armor Alley*. Side-scrolling 2D battlefield, helicopter
you fly yourself, ground armies that march autonomously, and a base at
each end of the map you're trying to blow up before the other side
blows up yours.

Mouse-driven (pointer-locked while playing), single-player AI with
three difficulties, and head-to-head P2P multiplayer via the same
Trystero network stack DOOM uses.

## Goals

- Recognizable as Armor Alley to anyone who played the 1990 game —
  same unit roster, same bunker/capture mechanics, same "order units
  from a panel while flying" rhythm.
- Plays cleanly in a `cb-window` (not a full-screen takeover) like
  Pinball / Asteroids.
- Three difficulty levels: Tutorial, Armor Alley, Net Battle (named
  after the original's three difficulties as a homage). Tutorial and
  Armor Alley are single-player; Net Battle is the multiplayer mode.
- P2P multiplayer using `js/network/index.js` + Trystero, host-
  authoritative, two players max (one per base).
- Sound via Web Audio synthesis (no audio assets); voice-clip alerts
  surfaced as typewriter-style on-screen text instead of speech.
- Theme-aware visuals — silhouettes for ground units, hand-pixeled
  helicopter sprite, simple geometric shapes for bunkers/turrets, all
  drawn in `--c-fg` (your army) or `--c-accent` (enemy army).

## Non-goals (v1)

- More than 2 players in a multiplayer match.
- Rollback netcode or lockstep determinism. Host-authoritative state
  sync at 20Hz is the model.
- Custom maps / level editor. One hand-built map, three difficulty
  presets that tune unit counts and AA placement.
- Persistent stats, leaderboards, win/loss history.
- Mid-match save/resume (matches are continuous; pause is supported).
- Mobile / touch controls — desktop mouse + keyboard only.
- Tournament / matchmaking modes beyond the open lobby DOOM uses.

---

## App registration

New entry in `js/app-registry.js`:

```js
chopper: {
  label: 'Chopper',
  kind: 'app',
  category: 'game',          // lives in /Apps/Games alongside Pinball / DOOM
  icon: 'px-gamepad',        // placeholder; revisit during implementation
  module: () => import('./apps/chopper/index.js'),
},
```

Files under `js/apps/chopper/`:

```
index.js          ← public surface (show/hide/quit/isVisible) + window mount
game.js           ← simulation: world model, physics, AI, win/lose
render.js         ← canvas drawing (sprites, silhouettes, parallax, mini-map)
sprites.js        ← hand-pixeled bitmaps (helicopter, smoke, explosions)
units.js          ← unit definitions, costs, hp, weapon characteristics
input.js          ← mouse/keyboard event plumbing + pointer-lock
sound.js          ← Web Audio synth: rotor, gun, explosion, lock-on beep
alerts.js         ← typewriter on-screen "TANK COMING UP" banners
net.js            ← Trystero lobby + match-room transport (DOOM-style)
ai.js             ← single-player enemy commander (spawn cadence, chopper)
template.html     ← cb-window body shell (toolbar + canvas + statusbar)
style.css         ← @scope (cb-window[app="chopper"]) styles
```

---

## World model

The battlefield is a single horizontal strip:

- **World width:** 5000 px (about 5× viewport width).
- **World height:** 360 px = `SKY_TOP` (0) → `GROUND_LINE` (260) → off-
  screen earth (260-360, not drawn but lets bombs visibly impact).
- **Two bases** anchored at `x = 100` (player) and `x = 4900` (enemy).
  Each is a 200-px wide structure with a landing pad on top (a flat
  60-px segment where the helicopter can touch down to refuel/rearm)
  and 1000 HP.
- **Bunkers** at `x = [800, 1500, 2200, 3500, 4200]`. Each holds up
  to 5 infantry. Capturable by engineers. Visible color shifts with
  ownership: neutral (gray, `fg / 0.4`), player (`--c-fg`), enemy
  (`--c-accent`).
- **Super-bunker** at `x = 2700` (dead center): 4× the HP, 4× the
  infantry capacity, takes a tank shell or three bombs to damage.
  Iconic from the original.
- **AA turrets** at difficulty-dependent positions (see Difficulty).
  Each is a fixed gun emplacement: tracks the helicopter, fires
  rapid pellets while in range, must be neutralized by bombs/missile.

### Units (both sides spawn these)

Costs faithful to the original. Each side's autonomous spawner produces
units on a fixed cadence; players can also manually queue them via the
inventory panel.

| Id           | Cost  | HP  | Speed (px/s) | Notes                                                |
| ------------ | ----- | --- | ------------ | ---------------------------------------------------- |
| infantry     | 5     | 5   | 12           | Walks; weak rifle. Fills bunkers automatically.      |
| engineer     | 5     | 5   | 10           | Captures bunkers (8 s); repairs friendly bunkers.    |
| missile-van  | 8     | 10  | 14           | Radar jammer — shrinks enemy radar range while live. |
| tank         | 4     | 8   | 8            | Cannon: 1 shell per 2 s, devastating to bunkers.     |
| missile-launcher | 3 | 6   | 9            | Anti-air homing missile every 6 s, 800-px range.     |
| smart-missile | 8    | 1   | 80           | One-shot air-to-air homer — order, point, launch.    |

Notes:

- Infantry crossing a friendly bunker enter it (capacity-permitting);
  bunker fires their rifles at passing enemies.
- Engineers walking up to an enemy/neutral bunker start a capture
  timer (8 s). If killed mid-capture, progress resets.
- A van's radar-jamming radius is 600 px; while any enemy van is alive,
  enemy units don't appear on your mini-map until they're within 200 px
  of your helicopter.

### Helicopter

Each side has exactly one helicopter. Yours is `--c-fg`-tinted; the
enemy's is `--c-accent`-tinted. Either color flips depending on whose
viewport you're on (host sees themselves as fg; client sees themselves
as fg).

- **HP:** 25.
- **Fuel:** 60 s of flight; refuels in 4 s when landed on home pad.
- **Ammo:** 64 rounds machine gun, 4 bombs, 2 smart missiles. All
  rearm in 4 s on home pad (same timer as fuel).
- **Speed:** max 240 px/s horizontal, 180 px/s vertical. Acceleration
  is mouse-driven (see Input).
- **Death:** on HP 0, helicopter explodes; pilot parachutes down.
  Pilot falls at 30 px/s; enemy infantry within 80 px can shoot the
  parachute. If the pilot reaches ground unharmed, helicopter respawns
  on the home pad after a 5 s "rebuild" delay. If the pilot is killed
  mid-fall, the rebuild delay is 12 s instead.

### Win / lose

- Destroy the enemy base (HP → 0) ⇒ you win.
- Your base hits 0 HP ⇒ you lose.
- In Net Battle, if your peer disconnects, you win by forfeit.

---

## Player controls

Pointer-locked mouse + a small keyboard surface. Pointer lock engages
when the playfield is clicked while the window has focus, releases on
Escape.

| Input            | Action                                                        |
| ---------------- | ------------------------------------------------------------- |
| Mouse move       | Steers helicopter (cursor = target; chopper accelerates toward it, capped at its max speed). |
| Left click       | Machine gun (fires while held).                               |
| Right click      | Drop a bomb (gravity-falls, explodes on impact).              |
| `M`              | Launch a smart missile — locks onto closest enemy in 1200 px. |
| `Tab`            | Toggle the order panel overlay (pauses helicopter input while open). |
| `1`–`6`          | While the panel is open, queue one of each unit type.         |
| `P`              | Pause (single-player only; ignored in Net Battle).            |
| `Escape`         | Release pointer lock + open in-game menu (Resume / Quit).     |
| `R`              | Rebuild radar (costs 8 funds; only valid when radar is dead). |

**Funds:** see the Difficulty table for starting values.
Earn 1 fund per 4 seconds of in-game time + bonuses for destroyed
enemy units (1 per kill, 5 per bunker capture, 20 per base destroyed).

---

## UI layout

Window default size: 960 × 480, `minWidth: 720`, `minHeight: 400`.
Inside the `cb-window`:

```
┌──────────────────────────────────────────────────────────────────────┐
│  cb-toolbar:  [ New Game ▾ ]  [ Pause ]   FUNDS 24    ALERT BAR ━━━ │
├──────────────────────────────────────────────────────────────────────┤
│  Mini-radar (full-width strip, 28 px tall)                           │
├──────────────────────────────────────────────────────────────────────┤
│                                                                      │
│  Main playfield canvas (camera follows your helicopter)              │
│                                                                      │
├──────────────────────────────────────────────────────────────────────┤
│  cb-statusbar:  HP ████████ · FUEL ███░ · AMMO 48/3/2 · BASE 920    │
└──────────────────────────────────────────────────────────────────────┘
```

- **Mini-radar:** scaled-down view of the entire 5000-px world. Shows
  bunkers, both bases, all units (color-coded), and a viewport
  rectangle showing where your camera is. Jammed sections render as
  static noise.
- **Alert bar:** typewriter-style horizontal banner that streams in
  events ("›› TANK COMING UP ··· ENGINEER APPROACHING BUNKER 3 ››").
  Old text scrolls off the left edge.
- **Order panel** (Tab to toggle): vertical column on the right side
  of the playfield. Each of the 6 units listed with cost, hotkey, and a
  + button. Disabled (greyed) if you can't afford. Closes on Tab or
  click-outside.
- **Pause menu** (Esc): centered overlay, "Resume / New Game / Quit"
  buttons in the typewriter font.

The order panel and pause menu are HTML overlays (positioned absolutely
over the canvas) so we get crisp text + accessible click handling.
Everything else is canvas.

---

## Visuals

Per Q5 = Hybrid. Drawn into a single 2D canvas matching the playfield
size:

- **Helicopter:** hand-pixeled sprite, ~36 × 18 px, drawn via per-pixel
  `fillRect`. Two-tone (body in fg/accent, rotor disc in `fg / 0.5`
  while spinning). Rotor disc animates as a thin ellipse to suggest
  motion. Tilts ±10° as it accelerates horizontally.
- **Ground units:** solid silhouette shapes drawn via `fillRect` +
  rounded paths. Tank = treads + turret cylinder. Infantry = upright
  pill. Van = rectangular box. Missile launcher = tripod + tube.
  Engineer = infantry with a "+" badge.
- **Bunkers:** filled rectangle with a slit window, simple geometric
  outline. Color = current owner.
- **AA turrets:** tripod + pivoting gun barrel. Barrel rotates to track
  the helicopter.
- **Base:** larger structure with the landing pad, a flagpole/antenna,
  windows. HP bar floats above when below 1000.
- **Sky:** vertical gradient (`accent / 0.05` top → `fg / 0.08`
  ground-line). Day/night: in Net Battle and "Armor Alley" difficulty,
  a 4-minute sky-color cycle dims to a dusk palette and back — purely
  visual, no gameplay effect.
- **Parallax:** distant ridge silhouette scrolls at 0.4× camera speed;
  cloud puffs at 0.6×. Both drawn in `fg / 0.12` so they're present
  but not loud.
- **Explosions:** expanding ring (2 px stroke) + 6 outward-flung pixel
  particles, ~280 ms lifespan.
- **Smoke trails:** missile + damaged helicopter emit a 2-px puff
  every 60 ms, decays over 800 ms.

All colors pulled from CSS custom properties via
`getComputedStyle(win).getPropertyValue('--c-fg')` (Pinball pattern).

---

## Audio

Web Audio synthesis only, no asset deps. All routed through a single
`GainNode` whose value is `mutedGain` (toggled by a mute button in the
toolbar). Persists mute state in `localStorage`.

| Sound          | Synthesis                                                     |
| -------------- | ------------------------------------------------------------- |
| Helicopter rotor | Pink-noise generator + lowpass filter, rate-modulated by chopper speed. Loops while alive. |
| Machine gun    | Short noise burst (40 ms), bandpass at 1.5 kHz. Repeats every 80 ms while firing. |
| Bomb drop      | Descending sine sweep (1.0 → 0.2 kHz over 600 ms).            |
| Explosion      | Lowpass-filtered white-noise burst (200 ms) + sub-bass thud.  |
| Missile lock   | Sine "beep" at 1.8 kHz, doubled when lock acquires.           |
| Missile launch | Whoosh: bandpass-noise burst, frequency-sweep upward.         |
| Engineer claim | Two-tone "chirp" when bunker capture completes.               |
| Base hit       | Low-frequency rumble + filtered noise, 600 ms.                |

In place of the original's voice clips, the alert bar displays
`›› TANK COMING UP ··` with a single soft beep cue (sine pip,
80 ms). The text typewriters in over ~200 ms.

---

## AI (single-player)

Lives in `ai.js`. The enemy commander is a deterministic state machine
that ticks every 2 seconds:

1. **Spawn loop:** every `SPAWN_INTERVAL[difficulty]` ms, enqueue
   one unit chosen from a difficulty-weighted bag (e.g. Armor Alley:
   60% infantry, 15% engineer, 15% tank, 5% missile-launcher, 5% van).
2. **Engineer dispatch:** if any bunker is player-owned and the
   commander has enough funds, queue an engineer.
3. **Counter-air:** if the player chopper has spent >12 s in the
   enemy half of the map, queue a missile-launcher.
4. **Defense:** if the enemy base is below 50% HP, queue an extra
   tank.

The enemy **helicopter** runs a separate behavior tree:

- Idle/patrol: hover above home pad with small drift, watch the
  mini-radar for player crossing midline.
- Engage: when player is < 1500 px from enemy base, fly to intercept,
  open fire when within 500 px and line of sight is clear.
- Retreat: if HP < 30%, return to home pad to refuel. While refueling
  is "untouchable" (HP regenerates while landed).

The AI helicopter respects the same fuel/ammo limits the player does
— it has to land too. This is part of what makes the original feel
fair, and Chopper keeps the same constraint.

---

## Multiplayer (Net Battle)

Built on the same primitives DOOM uses: `ensureOnline()` →
`getTrystero().joinRoom()` → `room.makeAction()`. The lobby + match
pattern mirrors `js/apps/doom/net.js` closely.

**Lobby room:** `cb-chopper-lobby`, app id `cb-chopper`.

- Both peers join the lobby on opening the Net Battle screen.
- A shared `presence` action broadcasts each peer's screen name +
  pubkey + status (in-lobby / in-match) every 3 s via
  `installPresenceProtocol`.
- Hosts additionally install a `match` announce on a 3 s heartbeat:
  `{ matchId, hostPubkey, hostName, ts }`.
- The lobby UI lists peers + open matches; clicking "Host" creates
  a fresh `matchId` (random 8-char slug) and announces it; clicking
  "Join" navigates the joiner into that match room.

**Match room:** `cb-chopper-match-<matchId>`.

- The host is the **authority** — it runs the full simulation,
  including both helicopters and both armies.
- The host's helicopter is on the left base; the joiner's is on the
  right base. Each peer renders the same world with their own camera
  following their own helicopter, and color-flips so "your" units
  always appear in `--c-fg` regardless of which side you're on.
- Two action channels:
  - `input` (client → host): `{ heliTargetX, heliTargetY, firing,
    bombing, missileLaunch, orderQueue: [unitId, ...], paused }` at
    20 Hz from joiner. Inputs are coalesced — only the latest is kept
    if the host hasn't ticked yet.
  - `state` (host → all): `{ tick, heliA, heliB, units: [...],
    bunkers: [...], turrets: [...], bases: [...], funds: [a, b],
    alerts: [...], gameOver?: 'host'|'joiner' }` at 20 Hz. The full
    world snapshot — quantized (positions to int, hp to int) so a
    typical packet is ~1-2 KB. No delta compression in v1; if traffic
    becomes a problem we add it later.
- Joiner-side rendering interpolates between the last two received
  snapshots so 20 Hz feels smooth at 60 fps.

**Match lifecycle:**

- Host clicks "Start" once they have a peer in the match room →
  countdown 3·2·1·GO → both sims start.
- On peer leave / disconnect, the remaining peer wins by forfeit,
  match ends, both return to the lobby.
- After game-over, both peers see "REMATCH / EXIT" — REMATCH only
  fires if both peers click it within 10 s; otherwise the host
  drops back to the lobby.

**Pause:** disabled in Net Battle (matching the original's "no
pause" rule in head-to-head).

---

## Difficulty levels

Picked on New Game via a sub-menu in the toolbar dropdown:

| Setting           | Tutorial | Armor Alley | Net Battle      |
| ----------------- | -------- | ----------- | --------------- |
| Starting funds    | 50       | 32          | 20 (per player) |
| AA turret count   | 0        | 4           | 6               |
| Spawn interval    | 6 s      | 4 s         | n/a (player-driven) |
| Bunker count      | 3        | 5           | 5               |
| Super-bunker      | no       | yes         | yes             |
| Enemy helicopter  | no       | yes         | other player    |
| Day/night cycle   | no       | yes         | yes             |
| AI aggression     | low      | high        | n/a             |

The Tutorial setting is deliberately easy — fewer obstacles, the
enemy chopper is absent, you have 50 starting funds and can experiment
with the order panel without immediately losing. "Armor Alley" is the
standard challenge tuned to feel like the original's middle setting.

---

## Lifecycle (within app-registry surface)

- `show()` — `await mountApp(...)` (lazy first time), then
  `showWindowGroup(win)`; if no game session exists yet, opens the
  "New Game" picker; if a paused game exists, resumes it.
- `hide()` — `hideWindowGroup(win)`; sim ticks pause; RAF loop
  cancels; audio gain ramps to 0.
- `isVisible()` — standard window-presence check.
- `quit()` — cancel RAF, tear down audio context, leave any joined
  Trystero rooms (lobby + match), null out the canvas refs. Like
  Pinball, the `cb-window` element stays in DOM; next `show()`
  re-builds the session.

Owned process resources tracked via `getProc('chopper')`:
RAF id, audio context, key/mouse listeners, Trystero rooms (recorded
via `proc.registerTeardown(() => room.leave())`). Ensures `killApp`
from Monitor cleanly tears everything down.

---

## Scope estimate

Hand-wavy line count by file:

| File           | Approx lines |
| -------------- | ------------ |
| index.js       | 150          |
| game.js        | 400          |
| render.js      | 350          |
| sprites.js     | 80           |
| units.js       | 120          |
| input.js       | 120          |
| sound.js       | 180          |
| alerts.js      | 60           |
| net.js         | 280          |
| ai.js          | 200          |
| template.html  | 40           |
| style.css      | 200          |
| **Total**      | **~2180**    |

This is by far the biggest game in grid (Pinball is ~620, DOOM is
mostly vendored). The line count justifies the file split — `game.js`
alone would otherwise be 1200+ lines.

---

## Open questions deferred to implementation

- Exact AA turret HP / fire rate — tune during playtesting.
- Helicopter cursor-magnetism easing curve (linear vs eased-out).
- Engineer capture timer — 8 s feels right but may need tuning vs
  the player's ability to disrupt by strafing.
- Day/night cycle palette — pick during render implementation.
- Mini-radar refresh rate — render every frame is fine for v1;
  revisit if it shows up in profiling.

These are tuning details, not structural — they don't change the
spec, just the numeric constants.

---

## Roadmap

Not part of v1 but worth keeping in mind:

- **Convoy preset orders:** queue "infantry × 5, tank × 1" as a single
  click — matches the original's preset convoys.
- **Replay / kill cam:** ring-buffer the last 8 s of state snapshots,
  replay on death.
- **Bot opponent in Net Battle:** lonely-lobby fallback so the game's
  still playable when no peer is around.
- **Sound theme picker:** swap synth params for a "modem-era" preset
  (gritty 8-bit) vs a "remastered" preset (clean).
