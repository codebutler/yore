# blog

Development narratives — one post per substantial piece of work. These are the
story *behind* a change: the goal, the dead ends, the bug that ate a day, what
we'd tell the next person. Not API docs (those live in `docs/` and the code),
not commit messages — the human-readable arc.

## Convention

- One file per post: `blog/YYYY-MM-DD-kebab-title.md`.
- **One post per session.** A post covers a single Claude Code session's work
  (see `.claude/rules/blog-posts.md`), linked via the `session` frontmatter.
- Frontmatter (YAML):
  ```yaml
  ---
  title: "…"
  date: YYYY-MM-DD
  author: …                 # who did the work (e.g. "Claude (Claude Code) with Eric")
  session: https://claude.ai/code/session_…   # the Claude Code session
  pr: https://github.com/codebutler/pc/pull/…  # optional, if it shipped as a PR
  tags: [reverse-engineering, wasm, …]
  summary: >
    One or two sentences for an index / social card.
  ---
  ```
- Write it like a post, not a report: lead with the hook, keep the narrative,
  admit the mistakes, end with what you learned. The `session-blog-post` skill
  drafts one from a session transcript.

## Media (images + audio + video)

Show the work, don't just describe it — a screenshot, a chart, a waveform, an
actual audio clip. Media makes these posts.

- **Store as committed files** under `blog/assets/<post-slug>/` (mirror the post
  filename without the date is fine, or use the full slug). Group by kind if
  there's a lot: `assets/<slug>/audio/…`. Reference with **relative paths**.
  This matches the repo's existing binary-asset convention (`.screenshots/`),
  keeps the markdown readable, and lets a reviewer see the media in the PR.
  Binaries in history are fine — keep them reasonably small (downsize giant
  PNGs; short audio clips, not whole sessions).
  - *Exception:* a tiny inline diagram may be an inline `<svg>` or a
    `data:image/…;base64,…` URI when a separate file would be overkill. Don't
    do this for photos/screenshots/audio — those are files.
- **Images:** `![alt text](./assets/<slug>/foo.png)`. Always write real alt text.
- **Audio:** link it (`[Zarvox](./assets/<slug>/audio/zarvox.wav)` — clickable
  everywhere, incl. GitHub's markdown view) **and** add an
  `<audio controls src="…"></audio>` element for renderers that allow inline
  HTML (a static-site build). GitHub's own markdown sanitizer strips `<audio>`,
  so the plain link is the reliable fallback — include both.
- **Video:** same idea — a relative link plus an optional `<video controls>`.

Media can come from **anywhere**, not just this session's transcript or a PR's
committed screenshots:
- screenshots the PR committed under `.screenshots/<branch>/` (copy or reference);
- files the user shared or the assistant produced during the session
  (Playwright captures, generated charts/diagrams, rendered output);
- images the user pasted into the conversation;
- **freshly generated** assets — render a chart, plot a waveform, capture a new
  screenshot, export a clip specifically for the post. The waveform figure and
  the WAV clips in the MacinTalk post were generated for it, not pulled from
  history.

Keep licensed/secret media out (same rule as the repo) — link to where it lives.

## Posts

- [QEMU in the browser: 64-bit Linux guests for Machines](./2026-07-14-qemu-wasm-64-bit-guests.md) —
  building ktock/qemu-wasm in the "impossible" cloud sandbox, writing the
  `-display wasm` canvas backend the fork never had, the two Blob-URL bugs its
  serial-only demos never hit, and the outgoing migration that wedges on a
  wasm pthread (fixed by running `savevm` synchronously on the main loop).
- [The titlebar that would not die (and the one that floated away)](./2026-07-14-the-titlebar-that-would-not-die.md) —
  hunting the WindowSurface cutover's visual fallout from a five-word bug
  report: a sheet whose `display: none` lost to a widget's inline
  `display: flex`, buttons shoved up by a `translateY(-50%)` leaking from the
  wayland-only frame CSS, a family of silently-dead `CB-WINDOW` tag checks —
  and a mid-hunt rebuild when the shell close-out deleted `cb-window` (and
  half the fixes) out from under the branch.
- [Closing the drag gap the previous post left open](./2026-07-14-cluster-drag-parity.md) —
  the shell-migration epic's close-out post found and deliberately deferred a
  known regression: dragging the Amp cluster's lead window no longer carries
  its docked panels along. This post reads the deleted `cb-window.js` drag
  handler out of git history as the spec, ports the four functions that never
  moved into `cluster.js`, and proves the classic detach/re-dock contract
  with mid-drag Playwright screenshots — not just a snap-to-end test that
  would have missed a "catches up only on drop" bug.
- [The virtio-9p device that was already there](./2026-07-14-the-virtio-9p-device-that-was-already-there.md) —
  testing the Guest Tools CD in a real guest surfaced a "0 MB" wizard, a DHCP
  fight on Arch, and "why isn't this like UTM's VirtFS?" — answered by a
  pluggable virtio-9p seam already shipping inside the vendored v86 bundle: the
  whole feature became a 40-line worker↔main bridge, plus the automount plot
  twist ("the test failed because the feature worked") and a saved-state schema
  repair.
- [The last cb-window: closing out the shell-migration epic](./2026-07-14-shell-epic-close-out.md) —
  deleting the `<cb-window>` custom element for good, the last file the
  shell-migration epic (#420) left standing, and the repo-wide grep for the
  literal tag name that turned up five silent regressions sitting on `main`
  since Phase 3c: dialogs that stopped sheeting onto their parent window,
  wallpaper games that stopped treating windows as obstacles, and a DOSBox
  window title stuck forever on its launch value.
- [Double-click an .exe: putting wine-assembly's Win98 interpreter on the desktop](./2026-07-14-wine-assembly-exe-double-click.md) —
  vendoring an x86 PE interpreter hand-written in WebAssembly Text (there is no
  prebuilt wasm — the WAT compiles in a Worker at boot), routing `.exe`
  double-clicks by PE-header sniff (Win32 → Wine, DOS → DOSBox), a CORS-stamping
  Worker proxy for the demo downloads, managed vs native/CSD window decorations
  mirroring the Wayland compositor, and the "broken keyboard" that turned out
  to be upstream parity.
- [More VM settings, and the default that isn't in the config](./2026-07-14-more-vm-settings-and-the-default-that-isnt-in-the-config.md) —
  building out the Machines Settings dialog from memory-only to a real field-kind
  system (Boot Order, ACPI) — and the latent bug the first version would have had:
  a field's default can't be read from the config when the key isn't there
  (v86 derives boot order from the disk), so each field must declare its own default.
- [VM Settings without touching the config](./2026-07-14-vm-settings-without-touching-the-config.md) —
  enabling Machines' permanently-disabled Settings button without breaking the
  "config is backend-private" contract (a `settingsFields` seam each backend
  declares), diff-against-default overrides, and the Playwright mystery of the
  click that never existed — a sheet's first pointerdown only activates the
  window.
- [A flatter filesystem, and the .ts import that killed cold boots](./2026-07-14-flat-locations-hierarchy.md) —
  reworking Filer's places sidebar into a Finder-style Locations forest (Network,
  discs, and a persistent Host slot promoted to siblings of PC), and the
  self-inflicted boot bug I first blamed on a stale service worker: a boot-graph
  `.js` module statically importing `.ts`, which never loads before the
  transpiler claims the page.
- [One titlebar too short: teaching a wasm compositor to size GTK windows](./2026-07-12-one-titlebar-too-short.md) —
  gcalctool and galculator rendered with their bottom button row clipped off the
  window. The bug wasn't in GTK — our in-browser Wayland compositor sent every
  window a `0×0` "pick your own size" configure, and GTK picks one titlebar short;
  the mutter-accurate fix (configure fixed/min-only toplevels), plus the two-repo
  detour to ship a bundle we couldn't cleanly rebuild.
- [DOSBox kept renaming the browser tab](./2026-07-12-dosbox-stop-renaming-the-tab.md) —
  a one-line SDL caption hook that clobbered `document.title`, why the existing
  `routeWindowTitle` helper couldn't reach it (everything sealed in a factory
  closure), and reaching in through `Module["canvas"]` with a documented
  post-fetch codemod.
- [Un-wrapping the widgets: Phase 2 of the shell epic, and a war with the CI queue](./2026-07-12-shell-epic-phase-2.md) —
  retiring every custom element a toolkit widget still wrapped (EmptyState/Tabs/Sidebar/Tree,
  ShareStatus, DataTable's tanstack engine) across four PRs; a state-aware hover with zero JS,
  two bugs a delegate caught, and a starved CI runner pool fixed by t-shirt-sized profiles.
- [Real CSS, hidden from apps: seven PRs of shell-epic foundation in one sitting](./2026-07-12-the-shell-epic-phase-1.md) —
  Phase 1 of the shell-migration epic: the spec argued into shape, seven delegated-and-reviewed
  PRs, two CSS cascade dead ends caught by the pixel harness, and the first css/ files deleted.
- [Teaching VMs to shut down politely (and other #427 follow-ups)](./2026-07-12-teaching-vms-to-shut-down-politely.md) —
  the guest/host integration sweep: a qemu-guest-agent client over v86's
  long-dormant COM2, the tap-pool waiting queue, a Guest Tools CD, and the
  upstream lwIP bug we could only file on paper.
- [Mounting the guest: pc learns to read its own Linux VM's filesystem](./2026-07-12-mounting-the-guest.md) —
  the reverse of the guest's /mnt/pc mount: pc as a 9P2000.L client over a
  vsock reverse connection, symlink-splice walks through the Nix tree, and a
  tray launcher that reads the guest's .desktop entries live.
- [Which window did that verb hit?](./2026-07-12-which-window-did-that-verb-hit.md) —
  giving cross-app scripting one window-targeting contract (raise after verbs,
  minimized windows as targets, an explicit `window` selector), killing calc's
  invisible detached engine, and the window-manager doc comment that lied.
- [Don't yank the disc out of a running machine](./2026-07-12-remove-while-running.md) —
  three generic hooks (install-time ABI guard, remove-while-running guard,
  sidecar cleanup) for the Linux package in Add/Remove, and the deferred-teardown
  race where `await quitApp()` returns before the app has actually stopped.
- [The last dom-host (and the bug we ported on purpose)](./2026-07-10-last-dom-host.md) —
  finishing the sdk/gui migration by driving `dom-host.js` to zero, the Filer
  bug a byte-diff faithfully preserved, and what happens when a background agent
  moves into your main checkout.
- [A voxel world on the desktop: porting ClassiCube](./2026-07-09-classicube-on-the-desktop.md) —
  building the Minecraft Classic engine from source, the classic-glue relaunch
  trap that forced a MODULARIZE rebuild, and teaching a 3D engine to find its
  canvas inside a shadow root.
- [Resurrecting MacinTalk](./2026-07-08-resurrecting-macintalk.md) — bringing
  the real 1994 Mac voices into Butler by emulating the 68k synthesizer.
- [TTS grows up: from Butler's voice box to a system service](./2026-07-08-tts-becomes-a-system-service.md) —
  hoisting speech synthesis into js/tts, Speak in Text, and a classic-Mac
  Speech control panel with Talking Alerts.
- [The VM That Opened the Calculator](./2026-07-08-guests-on-the-lan.md) —
  putting pc's 9P file server and /Ctl desktop control on the virtual LAN for
  Machines guests, and the lwIP timeout-pool corruption that had left the LAN's
  TCP dead since birth.
- ["Whatever is getting into the prompt is throwing it off"](./2026-07-09-butler-tool-calling.md)
  — a Butler tool-calling context crash that turned out to be a symptom of the
  AI-SDK provider injecting a tool protocol no sub-7B model was trained on.
- [Ten apps, zero pixels](./2026-07-08-ten-apps-zero-pixels.md) — Wave A of the
  toolkit migration, and everything the byte-diff caught that eyes missed.
