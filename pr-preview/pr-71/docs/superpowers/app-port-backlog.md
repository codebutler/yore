# v2 App-Port Backlog (#33 follow-on)

Ranked port backlog synthesized from 18 per-app v1→v2 recon reports. Apps are
grouped by recommended tier (1 = port now on existing caps; 2 = blocked on ONE
focused missing cap, then a clean port; 3 = large surface and/or blocked on
multiple new caps). Within a tier, sorted ascending by complexity/LOC — easy
wins first.

Existing v2 caps confirmed present in `js/runtime/capabilities/` at synthesis
time: `apps, canvas, clipboard, dialog, documents, files, icons, keyboard,
lifecycle, markdown, menu, open, overlay, pointer, session, storage, theme,
time, tray, vfs, viewport, visual`.

**Evidence-validation pass.** Spot-checked the load-bearing blocker claims
against the live tree; all held:
- `pc-os/vfs` exposes `statById` but NOT `readById`/`patchById`/`listMounts` →
  Stickies (`readById`/`patchById`) and Internals (`listMounts`) blockers are real.
- `pc-os/canvas` is a sanitized `DrawSurface` with NO `.canvas`, and the `Canvas`
  primitive's `controllerRef` yields a `BoxHandle` + reactive `DrawSurface` with
  no `getImageData`/`putImageData`/`toDataURL` → Paint's "windowed pixel-access"
  gap and Cam's "draw-video-into-surface" gap are real, not false blockers.
- `CodeEditorLanguage = "markdown" | "html" | null` (no `wren`) → Scribe's
  syntax-highlighting blocker is real.
- `WindowChromeProps` already carries `sticky/alwaysOnTop/noMinimize/noMaximize/
  noResize/noTaskButton` → Stickies' z-band/no-task flags are PRESENT (the
  remaining Stickies blocker is geometry-change callbacks, not the flags).
- `pc-os/tray` exposes `attention`, `setStyleVars`, `onClick`, `contextMenu` →
  Egg's tray-attention path and Amp's animated-EQ `setStyleVars` are unblocked
  caps, correctly scoped.

No report row was rejected as unevidenced. Two rows were tightened by the
verification above (Stickies window flags exist; Egg/Amp tray surface exists)
but their tier/complexity stand.

---

## Tier 1 — port now (no missing cap, no shared-service build)

**None.** Every windowed app in this recon set depends on at least one cap or
shared service that does not yet exist in v2. The closest-to-shippable work is
the set of **pure, self-contained sub-modules** that can be ported ahead of
their host apps as Tier-1 prep (bun-testable, no DOM/host deps):

| Sub-module | From app | Why it's Tier-1-portable |
| --- | --- | --- |
| `formula.js` (~526 LOC) | sheet | pure formula engine — tokenize/parse/recalc/topo-sort; no DOM/IDB; bun-testable as-is |
| CSV export (`toCsv`, RFC-4180) | sheet | pure string transform over the used-range |
| `pixel-draw` primitives (`stampLine`/`strokeRect`/`strokeEllipse`/`floodFill`/`pickColorAt`) | paint, slide | pure canvas-math, no DOM; lift to `js/pixel-draw.ts` shared by paint + slide |
| Egg sim engine (`sim/lifecycle/state/minigame/menu/sprites/graveyard`) | egg | pure-data state machine; ports to TS verbatim, bun-testable |
| `drums.js` (8 WebAudio voices) | groove | pure synthesis math — host-side voice library once `pc-os/audio` lands |
| `randomHostname()` | settings-sharing | pure util, zero deps; inline or `js/shared/` today |
| `asciimation.js` parser | flick | pure frame parser, no DOM |
| `mail/protocol.js` (sign/verify envelope) | mail | pure crypto over canonical JSON; bun-testable |

These ship value before their parent apps and de-risk the larger ports. They
touch no shared infra, so they are individually worktree-isolatable.

---

## Tier 2 — one focused missing cap, then a clean port

Sorted ascending by LOC. Each is a small/medium app whose ONLY hard blocker is a
single new capability; once it lands the rest maps to existing caps.

### settings-sharing — ~524 LOC (UI is compact; blocker is the backend)
*Note: the report tiers this T3 because the net-fs/net-web subsystems don't
exist. Listed here only to flag that its **UI** is a fast port — the actual
blocker (`pc-os/sharing` + `pc-os/web-serving`) keeps it T3 in the gap map below.
Do NOT start it as a T2 item.*

### flick — ~719 LOC (video/ASCIImation player) — **TIER 2**
- One-line: singleton video player, two backends (ASCIImation frame format +
  HTML5 `<video>`), scrubbable transport, progress mode toggle, VFS `readURL`.
- capsMissing: `pc-os/fetch`-or-`pc-os/assets` (ASCIImation loads `movies/starwars`
  via bare `fetch()`, unavailable in compartment); `pc-os/media` (HTML5 video
  backend creates a real `<video>` element — host-realm).
- blockers: (1) allowlisted static-asset fetch unblocks the **ASCIImation path**
  alone; (2) `pc-os/media` for the video backend (deferrable — asciimation has
  no `<video>` dep); (3) interactive **SeekBar widget** — v2 Video widget is a
  static inert spec with no scrub callbacks.
- sharedDepsNeeded: `movies/starwars` static asset (present in repo);
  `legacy/components/seek-bar.js` (port to a v2 widget).
- Path: add `pc-os/assets` (allowlisted text/bytes fetch) + an interactive
  SeekBar widget → the ASCIImation-only port is Tier-1. Defer the video backend
  behind `pc-os/media`.

### groove — ~619 LOC (8×16 drum-machine step sequencer) — **TIER 2**
- One-line: 8-voice × 16-step grid, Chris-Wilson lookahead WebAudio scheduler,
  rAF playhead, BPM, localStorage pattern persistence, Space=play/stop.
- capsMissing: `pc-os/audio` — the entire scheduler + 8 synthesized voices run
  on host-realm `AudioContext`/`Oscillator`/`Gain`/`Biquad`/`BufferSource`.
- blockers: `pc-os/audio` is the single hard blocker; no networking/VFS/identity.
- sharedDepsNeeded: `legacy/audio.js` (`ensureAudio`/`getAudioCtx`/`getMasterGain`)
  or its v2 equivalent; `drums.js` synthesis ports host-side cleanly.
- Path: `pc-os/audio` shaped as a `play(voiceId, when)` trigger seam +
  `getTime()→number`; compartment drives all scheduling via `pc-os/time`. Once
  it lands, groove is the **ideal first `pc-os/audio` client** (no files, no
  network) and becomes a Tier-1 port.

### egg (tamagotchi) — ~2070 LOC (mostly pure sim) — **TIER 2**
- One-line: tray-only virtual pet, 48×32 LCD Canvas redrawn per-frame, full
  pure-data lifecycle/sim/minigame/graveyard, localStorage state.
- capsMissing: `pc-os/audio` only (Tone.js sounds via CDN ESM — banned; degrade
  to silence).
- blockers: **none hard** — the pet runs fully without sound. `document.title`
  alert prefix has no v2 equivalent but the tray attention dot (cap confirmed
  present: `tray.attention`) is the primary signal.
- sharedDepsNeeded: none.
- Path: **port NOW with silent sounds** — sim engine ports verbatim (bun-testable),
  render via Canvas primitive + `pc-os/time.frame` (Clock is the reference),
  tray via `pc-os/tray` (attention/onClick/contextMenu all present). Wire full
  audio in a follow-up once `pc-os/audio` lands. This is the **largest app that
  is genuinely near-shippable** and the best Tier-2 anchor.

### stickies — ~966 LOC — **TIER 2**
- One-line: multi-instance desktop-z-band sticky notes keyed by VFS inode,
  6-color palette, pin-to-desktop, geometry/body persisted to the VFS record,
  directory-watch sync, tray count.
- capsMissing: `pc-os/vfs` is missing `readById` + `patchById` (verified — only
  `statById` present) — the **primary data path** (body load + every incremental
  save of body/color/geometry/pinned/lastFocused) is broken without them; 2-line
  fix to `vfs.ts`. Minor: `appFolderIcon` not re-exported (drop or use a string).
- blockers: (1) `readById`+`patchById` — small `vfs.ts` add; (2) window
  sticky/no-task flags — **CONFIRMED PRESENT** in `WindowChromeProps`, so NOT a
  blocker; (3) geometry-change feedback — v1 uses a `MutationObserver` on its own
  window `style`, impossible in a compartment; needs a WM position/size-change
  callback (or save geometry on explicit drag/resize events).
- sharedDepsNeeded: none beyond `pc-os/vfs` (`follow-by-id` already re-exported).
- Path: add `readById`/`patchById` to `pc-os/vfs` + a window geometry-change
  callback, then port. Clean separation of concerns; med complexity.

---

## Tier 3 — large surface and/or multiple new caps

Sorted ascending by LOC.

### server — ~760 LOC (UI ~410)
- One-line: lean read-only control panel for the net-web P2P web server (status/
  KV/files/request-log), sidebar + four data panels.
- capsMissing: `pc-os/net-web` — `servingEnabledProp`, `getWebIdentity`, KV
  CRUD + `TOPIC_KV_CHANGED`, request-log `getLog/getStats/clearLog/subscribe`;
  the whole net-web service (~1450 LOC) has no v2 presence.
- blockers: net-web service layer absent; `TOPIC_KV_CHANGED`/serving-state bus
  properties need inert SES projection; "Visit live site" needs a Surf launch
  seam (`pc-os/apps`/`pc-os/open`).
- sharedDepsNeeded: `legacy/net-web/{config,storage,request-log,protocol,db}.js`,
  `legacy/bus.js`, Surf launch seam.
- Note: the UI is a **fast Tier-1 port once `pc-os/net-web` exists** (maps to
  Sidebar + Tree (ported) + Table + dialogs). Blocked entirely on the service.
  Unblock work amortises with settings-sharing's web-serving toggle and Weave.

### cam — ~797 LOC
- One-line: webcam app, `getUserMedia` feed, 18fps canvas render loop, 6 filters,
  JPEG snapshot to VFS, optional MediaPipe background segmentation.
- capsMissing: `pc-os/media` (project a `MediaStream`+`<video>` draw-source
  inertly — comparable SES surface to the canvas-ctx escape that was already
  fixed); `pc-os/segmenter` (MediaPipe via CDN — banned; needs vendoring + a
  host-side mask service).
- blockers: no `pc-os/media`; CDN segmenter import; canvas filters draw from the
  live video element — needs a "draw-video-into-surface" projection the windowed
  Canvas primitive doesn't provide (verified: `DrawSurface` has no video source).
- sharedDepsNeeded: `@mediapipe/selfie_segmentation` (vendor it).
- Note: app logic is simple; filter math (`filters.js`) ports cleanly. Tier 3
  purely because `pc-os/media` is non-trivial to design safely.

### surf — ~994 LOC (UI ~780)
- One-line: multi-instance P2P browser (`surf://`/`file://`), URL bar, per-window
  history, sandboxed-iframe renderer, server-discovery sidebar.
- capsMissing: `pc-os/network-web` — the entire net-web read backend
  (getServers/onServersChanged/resolveHost/fetchPage/fetchPost/onReady, ~1100
  LOC); `pc-os/webview`/`pc-os/iframe` — programmatic `srcdoc`+`sandbox` control
  and in-frame link/form interception (`wireIframeNav` reads the iframe doc from
  host realm — not expressible in a no-DOM compartment).
- blockers: net-web subsystem absent; iframe srcdoc/sandbox seam absent;
  `wireIframeNav` needs a dedicated webview seam.
- sharedDepsNeeded: `legacy/net-web/*`, `vendor/wren/*` (host-side page scripting),
  `legacy/net-web/iframe-nav.js`, `legacy/markdown.js` (`wrapPageDoc`),
  `legacy/splitter.js`.
- Note: app chrome is straightforward; hard part is entirely in deps. Pairs with
  Server/Weave on the net-web unblock.

### scribe — ~1150 LOC
- One-line: document-window Wren editor — CodeMirror pane + REPL + dictionary
  side panel, per-window Wren VM.
- capsMissing: `pc-os/wren` (WASM VM + ASYNCIFY runs on host-only
  `globalThis.__wrenHosts`; facade must buffer write/onError → plain arrays and
  keep `WrenModule` host-side); `pc-os/scripting`/dictionary (reads the v1 app
  registry for verb/event catalog); `CodeEditorLanguage 'wren'` (verified absent
  — only markdown/html/null).
- blockers: no `pc-os/wren`; no `'wren'` CM language (no official CM6 Wren
  grammar — needs a custom/fallback parser); dictionary panel data source absent
  (deferrable — core editor+REPL works without it).
- sharedDepsNeeded: `vendor/wren/wren.mjs` (vendored), `legacy/wren/*`,
  `legacy/scripting/dictionary.js`.
- Note: app core is a clean document-window app (no net/audio/identity). Unblock
  with a `js/wren/` host service + `pc-os/wren`, add the CM language, defer the
  dictionary panel.

### mail — ~1610 LOC
- One-line: three-pane P2P mail client, four folders, compose windows, Ed25519
  signed envelopes, tray unread badge, pluggable preview-renderers.
- capsMissing: `pc-os/network` (Trystero room + makeAction + presence —
  largest blocker, touches the SES boundary directly); `pc-os/identity`/`pc-os/crypto`
  (Ed25519 keygen/sign/verify — raw `CryptoKey` must never cross the SES
  boundary; facade must return inert values); `pc-os/bus` (TOPIC_RECEIVED/SENT/
  OUTBOX/ROSTER cross-window reactive sync); `pc-os/address-book`; `pc-os/splitter`.
- blockers: network P2P layer; compartment-safe crypto identity; cross-window
  bus; cross-app address-book + cross-compartment preview-renderers registration
  (Calendar→Mail) has no v2 shared-module seam.
- sharedDepsNeeded: `legacy/mail/{net,identity,protocol,store,api,preview-renderers}.js`,
  `legacy/address-book.js`, `vendor/trystero`, `legacy/network/index.js`.
- Note: all three new cap classes (network/crypto-identity/bus) are shared infra
  other apps need too — land them first, then port Mail.

### paint — ~1883 LOC (core ~1600 + collab ~289)
- One-line: document-window bitmap editor (8 tools, 28-color palette, canvas
  resize handles, 24-snapshot undo, VFS PNG save) + Yjs/Trystero collab layer.
- capsMissing: **collab** (`share.js` hard-wires `vendor/yjs` + `legacy/collab/
  y-session.js` + `legacy/identity.js` — no `pc-os/collab`); `pc-os/identity`;
  `pdfFromImageSources` export facade; **windowed raw-pixel canvas** — verified:
  the `Canvas` primitive's `controllerRef`/`DrawSurface` has no `getImageData`/
  `putImageData`/`toDataURL`, which undo snapshots + PNG save require.
- blockers: no `pc-os/collab`; `pixel-draw.js` must be ported (pure — Tier-1
  prep above); windowed canvas needs raw pixel access (`ImageData`/`toDataURL`/
  `drawImage`) beyond the current sanitized surface; PDF export deferrable.
- sharedDepsNeeded: `vendor/yjs`, `legacy/collab/{y-session,invite,share-dialogs}.js`,
  `legacy/identity.js`, `legacy/cursor-colors.js`, `legacy/pixel-draw.js`,
  `legacy/export-pdf.js`.
- Note: **hybrid** — the core drawing app is near-Tier-2 (needs pixel-draw port +
  a raw windowed-canvas surface); collab is a hard Tier-3 tail. Port core first,
  defer collab.

### slide — ~2505 LOC
- One-line: most feature-rich document app — multi-layer card editor (objects +
  freehand paint on card AND background), play mode, fullscreen present, Yjs
  collab, Wren button scripts, PDF export, clipart.
- capsMissing: `pc-os/paint` (raw `CanvasRenderingContext2D` per named layer
  canvas — new design pattern for targeting a specific canvas in the rendered
  spec tree); `pc-os/collab`; `pc-os/wren` (+ `beep()` needs `pc-os/audio`);
  `pc-os/pdf-export` (host-DOM rasterizer); `pc-os/clipart`.
- blockers: paint-layer raw-ctx targeting; collab facade; Wren VM facade; PDF
  export is inherently host-realm; clipart picker has no v2 cap.
- sharedDepsNeeded: `legacy/collab/{doc-collab,model-diff}.js`, `legacy/pixel-draw.js`,
  `legacy/wren/*` + `vendor/wren`, `legacy/export-pdf.js` + `vendor/pdfjs`,
  `legacy/clipart.js`, `legacy/fancytext.js`.
- Note: core model ports cleanly; 5 separate missing caps. Port LATE — after
  `pc-os/paint`, `pc-os/collab`, `pc-os/wren` land and a simpler document app is
  at parity. Scope comparable to Filer + Text combined.

### sheet — ~2668 LOC
- One-line: spreadsheet — 26×100 contenteditable grid, formula engine, fill
  handle, col/row resize, format toolbar, CSV+PDF export, floating image overlay,
  Yjs collab.
- capsMissing: `pc-os/collab`; `pc-os/exporter`/`pc-os/pdf-export`; `pc-os/clipart`;
  `pc-os/fancytext`.
- blockers: collab facade; PDF export host-DOM rasterizer (CSV export is pure —
  Tier-1 prep); clipart+fancytext caps absent → overlay deferred; the 26×100
  contenteditable grid with resize + fill handle + shadow-selection caret is the
  **largest custom-DOM surface in the codebase** (~700 LOC), no v2 widget covers it.
- sharedDepsNeeded: `formula.js` (pure — Tier-1 prep), `vendor/yjs`,
  `vendor/trystero`, `legacy/collab/{doc-collab,model-diff,y-session}.js`,
  `legacy/{clipart,fancytext,export-pdf}.js`.
- Note: realistic scope = formula + plain grid + formula bar + format toolbar +
  CSV + document lifecycle (no overlay/collab/PDF) — still a 1,000+ LOC build,
  needs a bespoke grid component (no v2 precedent).

### amp — ~3107 LOC
- One-line: 4-window docked media-player cluster (Amp/Viz/Playlist/Sequencer),
  transport, FFT visualizer (3 modes), FluidSynth/Hybrid/Soundfont MIDI backends,
  sequencer, tray EQ.
- capsMissing: `pc-os/audio` (full WebAudio graph — gain/analyser/mute/volume +
  WorkletNode loading); `pc-os/midi` (FluidSynth WASM + soundfonts); `pc-os/activity`
  (Buzz now-playing); **window-cluster/dock-topology cap** (group/groupLead/
  dockTo/reflowCluster/restoreClusterDocks — no v2 WM equivalent). `pc-os/tray
  setStyleVars` is CONFIRMED PRESENT (animated EQ unblocked).
- blockers: `pc-os/audio` (primary); window-cluster WM cap (the entire 4-panel
  UI); `pc-os/midi`/FluidSynth facade; live `AnalyserNode` FFT each frame into a
  canvas (richer than current `pc-os/canvas`); `pc-os/activity`.
- sharedDepsNeeded: `js/audio.js`, `js/midi-fluidsynth.js`, `js/midi-playback.js`,
  `js/activity.js`, soundfonts, `@tonejs/midi`, `seek-bar.js`, `vendor/js-synthesizer`
  (CDN today — must be vendored).
- Note: most audio-infra-dependent app + a unique WM cluster cap. One of the
  largest ports even after caps land.

### wire — ~3477 LOC
- One-line: Napster/Gnutella-style P2P file sharing — 5-tab window, keyword/kind
  search, hot list, library scan, chunked binary transfers, lobby chat, wishlist,
  browse windows.
- capsMissing: `pc-os/network` (Trystero room + **binary WebRTC data channels** —
  `Uint8Array` chunks must project as inert values); `pc-os/indexeddb`/binary
  store (partial-download resume — `pc-os/storage` is localStorage-only, no Blobs);
  `pc-os/identity`.
- blockers: network transport with binary channels (hardest SES projection
  problem here); binary-capable persistence for cross-session resume; identity.
- sharedDepsNeeded: `vendor/trystero`, `js/network/index.js`, `js/network/presence.js`,
  `js/identity.js`, `js/magic.js`, `js/vfs/index.js`.
- Note: library scan (`library.js`+`meta.js`) is self-contained pure compute —
  portable independently. No useful offline mode; do not partial-port without the
  network layer.

### internals — ~1932 LOC
- One-line: privileged debug/admin tool — 7 tabs (Processes/Performance/File
  System/Bus/Network/Catalog/Registry).
- capsMissing: `pc-os/processes` (listRunningProcesses/listActiveServices/killApp +
  TOPIC_PROCESSES/SERVICES_CHANGED — `pc-os/apps` has `quit` but no kill or
  process snapshot); `pc-os/bus` (onAny/snapshotProperties/busDebug); `pc-os/network`
  (peerStatsProp/getConnections/getMessageLog/TOPIC_NETWORK_MESSAGE);
  `pc-os/schemes` (listSchemes/appForScheme); `pc-os/vfs.listMounts` (verified
  absent).
- blockers: 4 of 7 tabs hard-blocked across 3 new facades; the app only makes
  sense whole (a 2-of-7-tab partial port has near-zero value).
- sharedDepsNeeded: `legacy/bus.js`, `legacy/network/index.js`,
  `legacy/app-registry.js`, `legacy/url-schemes.js`.
- Note: all gaps are host-realm surfaces with clean inert-data contracts (no
  collab/audio/identity). Land `pc-os/processes`+`pc-os/bus`+`pc-os/network` +
  extend vfs (`listMounts`) + schemes, then port whole.

### buzz — ~5959 LOC (the capstone)
- One-line: AIM-style IM/chat — sign-on, buddy list, 1:1 IM windows, chat rooms,
  presence, warnings, Wren scripting, 4 sounds. Largest app + most missing caps.
- capsMissing: `pc-os/network` (Trystero lobby + per-room + TURN + WebRTC probe +
  dial-up modal); `pc-os/identity` (Ed25519+X25519 keygen); `pc-os/presence` (full
  roster service — getRoster/setStatus/broadcastPresence/auto-away/screensaver
  bridge); `pc-os/audio` (4 sounds); `pc-os/bus` (TOPIC_PRESENCE_CHANGED);
  `pc-os/activity`; `pc-os/wren` (host-DOM-entangled scripting); multi-store IDB
  (`cb-chat` compound-key store vs `pc-os/storage` k/v).
- blockers: 7 missing caps; deeply entangled state machines across files (sign-on,
  disconnection watchdog, pending-flush, auto-reply all in `index.js` calling
  across every view); Wren engine reaches host DOM directly; multi-store IDB.
- sharedDepsNeeded: `legacy/buzz/{net,presence,protocol,sounds,debug}.js`,
  `legacy/identity.js`, `legacy/network/{index,presence}.js`, `legacy/bus.js`,
  `legacy/activity.js`, `legacy/screen-names.js`, `legacy/screensaver-orchestrator.js`,
  `vendor/wren`.
- Note: **DO NOT port piecemeal.** Sequence as a capstone AFTER network+identity+
  presence land for other consumers. ~6k LOC across 11 windows + a scripting
  subsystem.

---

## pc-os capability gaps (the #33 follow-on map)

Every distinct missing cap, with the apps it unblocks. Build order should
prioritize highest apps-unblocked count, weighted by how many are otherwise-simple.

| Missing cap | Apps it unblocks | Count | Notes |
| --- | --- | --- | --- |
| **`pc-os/network`** (Trystero room + makeAction + presence + ensureOnline + WebRTC + TURN; binary channels for wire) | buzz, wire, mail, surf*, server*, internals, settings-sharing*, cam(–) | **7** | THE foundational P2P seam. surf/server/settings-sharing/cam want the higher-level net-web/net-fs/media built on top, but all trace to a Trystero+presence facade. Binary `Uint8Array` channels (wire) are the hardest projection. |
| **`pc-os/identity`** / **`pc-os/crypto`** (Ed25519+X25519 keygen/sign/verify; inert output — `CryptoKey` never crosses SES) | buzz, wire, mail, paint, sheet, slide | **6** | Required for every signed message / collab attribution. Pairs with network. |
| **`pc-os/audio`** (WebAudio graph: gain/analyser/mute/volume + WorkletNode; `play(voiceId,when)` trigger seam) | amp, buzz, butler, egg, groove, slide(beep) | **6** | groove + egg are the *cleanest first clients* (pure synthesis, no files). amp/butler need analyser + worklet (harder). |
| **`pc-os/collab`** (Yjs Y.Map/Y.Array over Trystero; host/peer roles; inert state apply) | paint, sheet, slide, mail(adjacent) | **3–4** | Built ON `pc-os/network`. Unblocks all document-app real-time sync. |
| **`pc-os/wren`** (WASM VM; buffer write/onError → plain arrays; keep `WrenModule` host-side) | scribe, slide, buzz, surf(host-side), server(host-side) | **3–5** | scribe is the simplest consumer (no net/audio). |
| **`pc-os/bus`** (onAny/emit/snapshotProperties; compartment-safe pub/sub) | mail, internals, buzz, server | **4** | Cross-window reactive sync + introspection. |
| **`pc-os/net-web`** (serving toggle, web identity, KV CRUD, request log; built on network) | surf, server, settings-sharing | **3** | One subsystem unblocks all three; amortises. |
| **`pc-os/media`** (project `MediaStream`+`<video>` as inert draw-source) | cam, flick(video backend) | **2** | SES surface comparable to the canvas-ctx escape. |
| **`pc-os/paint`** / windowed raw-pixel canvas (`getImageData`/`putImageData`/`toDataURL`/`drawImage` on a named canvas) | paint, slide, sheet(overlay) | **2–3** | Current `Canvas`/`DrawSurface` is sanitized — verified no pixel-read/PNG-export surface. New design pattern needed. |
| **`pc-os/processes`** (listRunningProcesses/listActiveServices/killApp + TOPIC_PROCESSES/SERVICES_CHANGED) | internals | **1** | `pc-os/apps` has `quit`, lacks `kill` + process snapshot. |
| **`pc-os/schemes`** (listSchemes/appForScheme) | internals | **1** | Could fold into `pc-os/apps`. |
| **`pc-os/vfs.readById` + `patchById`** | stickies | **1** | 2-line add to `vfs.ts` (only `statById` present). |
| **`pc-os/vfs.listMounts`** | internals | **1** | Add to `vfs.ts`. |
| **`pc-os/assets`** / `fetch` (allowlisted static-asset text/bytes) | flick (ASCIImation) | **1** | Small. |
| **window-cluster / dock-topology** WM cap | amp | **1** | group/groupLead/dockTo/reflowCluster — no v2 equivalent. |
| **window geometry-change callback** (WM → app position/size) | stickies | **1** | Replaces v1's `MutationObserver` on own window. |
| **`pc-os/sharing`** (net-fs identity + lobby `broadcastHello`) | settings-sharing | **1** | Net-fs subsystem; pairs with net-web. |
| **`pc-os/activity`** (setMusic/clearMusic for presence now-playing) | amp, buzz | **2** | Small facade; depends on presence. |
| **`pc-os/llm`** (WebLLM load/run inert across SES; Worker host-side) | butler | **1** | Core of butler. |
| **`pc-os/clipart`** + **`pc-os/fancytext`** | slide, sheet | **2** | Host-side pickers; overlay/image insertion. |
| **`pc-os/pdf-export`** (`pdfFromTallElement`/`pdfFromElementPages`/`pdfFromImageSources`) | sheet, slide, paint | **3** | Host-DOM rasterizer; all three can defer it. |
| **`pc-os/scripting`/dictionary** (app verb/event catalog) | scribe, buzz, butler(tell_app) | **3** | Deferrable per-app. |
| **`pc-os/segmenter`** (MediaPipe mask, vendored) | cam (NO BG) | **1** | Deferrable feature. |
| interactive **SeekBar widget** (scrub callbacks — v2 Video/Table widgets are static specs) | flick, amp | **2** | Widget, not a cap. |

### Top caps by raw unblock count
1. **`pc-os/network`** — 7 apps (the gateway; everything P2P traces here)
2. **`pc-os/identity`/`pc-os/crypto`** — 6 apps (pairs with network for signed/collab)
3. **`pc-os/audio`** — 6 apps (groove + egg are the cleanest first clients)

---

## Shared services / vendored deps needed (cross-referenced)

| Shared service / vendor dep | Apps consuming | Disposition |
| --- | --- | --- |
| `legacy/network/index.js` (ensureOnline/getTrystero/networkState) + `vendor/trystero` | buzz, wire, mail, surf, server, settings-sharing | Hoist to a v2 host-realm network service behind `pc-os/network`. |
| `legacy/identity.js` (Ed25519+X25519, IDB `cb-identity`) | buzz, wire, mail, paint, sheet, slide | Wrap as `pc-os/identity`; CryptoKey stays host-side, inert out. |
| `legacy/network/presence.js` (installPresenceProtocol) | buzz, wire, mail | Part of the `pc-os/network` facade. |
| `legacy/buzz/{net,presence,protocol}.js` (roster, signed chat, ECDH, AES) | buzz | Rewrite as v2 shared services or expose via `pc-os/presence`. |
| `legacy/collab/{y-session,doc-collab,model-diff,invite,share-dialogs}.js` + `vendor/yjs` | paint, sheet, slide, mail(adjacent) | Lift behind `pc-os/collab`. |
| `legacy/audio.js` (WebAudio graph, master gain, analyser, worklet loaders) | amp, buzz, butler, egg, groove | Wrap as `pc-os/audio`. |
| `js/midi-fluidsynth.js` + `js/midi-playback.js` + soundfonts + `@tonejs/midi` + `vendor/js-synthesizer` (CDN→vendor) | amp (Tetris shares fluidsynth) | `pc-os/midi` facade; vendor js-synthesizer. |
| `vendor/web-llm/web-llm.mjs` + Worker | butler | `pc-os/llm` facade; Worker host-side. |
| `legacy/net-web/{config,storage,request-log,protocol,db}.js` (+ Wren render) | surf, server, settings-sharing | Port to v2 + `pc-os/net-web`; one build serves three apps. |
| `legacy/net-fs/{identity,lobby,hostnames}.js` (IDB `cb-netfs`) | settings-sharing | `pc-os/sharing` facade. |
| `vendor/wren/wren.mjs` + `legacy/wren/*` | scribe, slide, buzz, surf, server | `pc-os/wren` facade + `js/wren/` host service. |
| `legacy/scripting/dictionary.js` + `legacy/wren/app-dispatch.js` | scribe, butler, buzz | `pc-os/scripting`; deferrable per-app. |
| `legacy/pixel-draw.js` (pure canvas math) | paint, slide | Port to `js/pixel-draw.ts` shared — Tier-1 prep, no facade. |
| `legacy/export-pdf.js` + `vendor/pdfjs` | sheet, slide, paint | `pc-os/pdf-export`; deferrable. |
| `legacy/clipart.js` + `legacy/fancytext.js` | slide, sheet | `pc-os/clipart`/`pc-os/fancytext`. |
| `legacy/mail/{store,api,preview-renderers,protocol}.js` + `legacy/address-book.js` | mail (Calendar consumes api/preview-renderers) | Move to `js/mail/`; preview-renderers needs a cross-compartment shared-module seam or `pc-os/bus`. |
| `legacy/activity.js` (now-playing prop) | amp, buzz | `pc-os/activity`. |
| `js/magic.js` (sniffMagic) | wire | Pure — co-locate/share. |
| `legacy/components/seek-bar.js` | flick, amp | Port to a v2 interactive SeekBar widget. |
| `legacy/splitter.js` | surf, mail, others w/ resizable panes | v2 splitter primitive/widget. |
| `@mediapipe/selfie_segmentation` (CDN) | cam | Vendor + host-side mask service. |
| `movies/starwars` (static asset, present) | flick | Served via `pc-os/assets`. |
| `formula.js` (pure) | sheet | Port as-is; bun-testable. |
| Egg sim modules (pure) | egg | Port verbatim. |
| `drums.js` (pure synthesis) | groove | Host-side voice library under `pc-os/audio`. |

---

## Recommended execution order

### Phase A — Tier-1 prep (parallelizable, worktree-isolatable; no shared infra)
These touch no shared infra and can be dispatched concurrently:
- Port `formula.js` (+ CSV export) — pure, bun-testable.
- Lift `pixel-draw.js` → `js/pixel-draw.ts` (shared by paint + slide).
- Port the egg sim engine (sim/lifecycle/state/minigame/menu/sprites/graveyard).
- Port `mail/protocol.js`, `asciimation.js`, `randomHostname()` as pure modules.
These ship value immediately and de-risk the bigger ports.

### Phase B — small VFS/WM cap adds, then the cheap real ports
Serialize the cap add, then the port can go to its own worktree:
1. Add `readById`/`patchById` (+ window geometry-change callback) → **port stickies**.
2. Add `pc-os/assets` + an interactive SeekBar widget → **port flick (ASCIImation)**.
3. Build `pc-os/audio` (trigger-seam shape) → **port groove** (first client), then
   **wire egg's audio** (its silent-sound port can ship in Phase A/B even earlier).

> egg can ship in Phase A/B with silent sounds — it is the single most
> near-shippable windowed app and the best early Tier-2 anchor.

### Phase C — the big shared-infra builds (STRICTLY SERIALIZED — one tree-mutator at a time)
Each is a substantial host-realm build that other apps wait on. Build in this
dependency order, NEVER two tree-mutating workflows concurrently:
1. **`pc-os/network`** (Trystero + presence + WebRTC + TURN + binary channels) —
   unblocks 7 apps; THE gateway.
2. **`pc-os/identity`/`pc-os/crypto`** (Ed25519+X25519, inert out) — pairs with #1.
3. **`pc-os/bus`** (compartment-safe pub/sub) — needed by mail/internals/buzz/server.
4. **`pc-os/processes`** + `pc-os/vfs.listMounts` + `pc-os/schemes` → **port internals**.
5. **`pc-os/collab`** (on network+identity) → unblocks paint/sheet/slide collab tails.
6. **`pc-os/audio` analyser/worklet extension** + **`pc-os/midi`** + window-cluster
   WM cap + `pc-os/activity` → **port amp** (late, large).
7. **`pc-os/net-web`** (on network) → **port surf + server** (+ settings-sharing
   web-serving); **`pc-os/sharing`** (net-fs) → **port settings-sharing**.
8. **`pc-os/wren`** (+ `'wren'` CM language) → **port scribe** (defer dictionary).
9. **`pc-os/media`** (+ vendor MediaPipe) → **port cam + flick video backend**.
10. **`pc-os/llm`** + audio → **port butler**.

### Phase D — document-app ports (after their caps land)
- **paint** core (needs pixel-draw [Phase A] + windowed raw-pixel canvas); collab tail after #C5.
- **sheet** core (formula [Phase A] + bespoke grid + CSV); overlay/collab/PDF deferred.
- **slide** (after `pc-os/paint` + collab + wren); largest document app.

### Phase E — capstones
- **mail** (after network + identity + bus + address-book seam).
- **wire** (after network with binary channels + binary-blob store + identity).
- **buzz** — LAST. 7 caps + the most entangled state machines. Port as a single
  capstone, never piecemeal.

### Parallelization rule
Phase A items and the *port* step of each Phase-B/C/D item are worktree-isolatable
once their cap exists. The **cap/shared-service builds themselves must be
serialized** — they mutate shared `js/runtime/` infra, and per the workflow rules
two tree-mutating workflows must never run concurrently against the one git tree.
