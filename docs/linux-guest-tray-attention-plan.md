# Linux guest tray, notifications, and window attention plan

**Issue:** #2709 (related: #2616, #2617, #2619, #2562)
Status: implementation plan, updated 2026-12-09. Host SNI/DBusMenu/Notifications (#1900), Debian session-bus tray agent + X11 bridge (#2615), and unkernel Wayland host-side `setAttention` + `focus-request` wiring (`sdk/platform/vendors/unkernel/wayland-protocol.ts`, `wland-host.ts`, and `sdk/lib/linux/internal/unkernel-wayland.ts`) have shipped. Remaining work tracked in #2709:

- **Upstream `wland` attention/activation events:** `vendor/unkernel/wland` (`00238379`) does not yet implement `xdg-activation-v1` or X11 urgency forwarding, so end-to-end guest-initiated window attention on Debian waits on `codebutler/wland` emitting `attention` / `focus` events into `wland-host.ts`.
- **Legacy XID `'I'`/`'R'`/`'B'` frame retirement:** `sdk/lib/linux/internal/guest-tray.ts` must keep `'I'`/`'R'`/`'B'` support for now because both `codebutler/nix-wasm` (`userspace/x11-tray-bridge.c`, spawned from `userspace/init.nix`) and `codebutler/unkernel` (`guest/yore/x11-tray-bridge.c`, staged as `/usr/lib/kw/yore/x11-tray-bridge`, wired to `onX11ContextMenu` in `sdk/lib/linux/internal/unkernel-service.ts`) still bridge XEmbed tray icons over those frames. Retire them once both guests migrate to `'G'` v1 item frames or an SNI XEmbed proxy.

## Outcome

- An app running natively on Wayland, with `DISPLAY` unset and Xwayland stopped,
  can publish an SNI tray item in Yore. Its icon, status, tooltip, actions, and
  supported menu update while the app runs and disappear when it exits.
- XChat and other XEmbed clients can dock an icon through an existing proxy when
  one proves viable on this wasm guest. The proxy publishes SNI on the same
  guest bus. If neither reviewed proxy can run, retain a small generic XEmbed
  manager and feed the same host tray transport; record the specific build or
  runtime evidence for that decision.
- Guest windows can request attention. The corresponding Yore taskbar button
  pulses while the window is inactive and stops when that window is activated
  or the request is withdrawn. SNI tray attention highlights the tray item
  independently of window attention.
- Guest applications can send desktop notifications through their normal D-Bus
  API. Yore displays them, returns supported user actions and dismissal events,
  and removes or replaces them according to the guest request.
- After the platform features ship, real, unmodified GNOME Polari runs on
  native Wayland with a live IRC conversation as a stretch goal. Its guest port
  and any desktop integration it emits are demonstrated separately. Native
  Wayland SNI, notifications, and attention have their own release proofs.
- The integration works in the browser and native Yore through shared desktop
  APIs, in both guest memory modes, without a per-app exception or a host script
  typing setup commands into a guest console.

## Evidence and constraints

| Area | Current state | Design consequence |
| --- | --- | --- |
| Guest GUI | `nix-wasm` starts Sommelier's Wayland parent and a separate `sommelier -X` / Xwayland server from `userspace/init.nix`. | A native Wayland tray proof must run with the X11 service stopped. XChat still needs the X11 service. |
| Guest D-Bus | There is no session bus startup; `userspace/xchat.nix` disables XChat's optional D-Bus support for that reason. | Add and verify a bus before relying on SNI. XChat's built-in GTK2 XEmbed icon does not require its optional D-Bus feature. |
| Host transport | `sdk/lib/linux/internal/guest-tray.ts` listens on vsock port 1026 for length-prefixed X11 icon frames. `sdk/lib/linux.ts` starts it for the running Linux session. | Keep the guest-to-host vsock boundary, but replace the XID-specific wire semantics with versioned item messages. |
| Host display | `sdk/system/tray.ts` supports pixels, labels, menus, click callbacks, and an attention state. `sdk/system/windows.ts` exposes `requestAttention`; activation clears a window's attention state. | Reuse these services. Do not implement another taskbar animation. |
| Existing notifications | `pcctl notify` reaches a Yore toast over the separate `/Ctl` vsock service. `sdk/system/notify.ts` offers a toast, title, timeout, action labels, and dismissal handle, but no full guest notification protocol or dismissal callback. | Preserve `pcctl` and add a guest D-Bus notification service. Extend the Yore notification API narrowly for replacement, action identity, and closure reasons. |
| Wayland windows | `sdk/platform/vendors/wayland/compositor.ts` tracks guest surfaces by client/surface key and `wayland-window-host.ts` maps them to Yore windows. | Window attention must carry an exact surface identity into this map. An app title or SNI item name is insufficient. |
| Draft XEmbed manager | `nix-wasm/userspace/x11-tray-bridge.c` owns `_NET_SYSTEM_TRAY_S0` and sends pixels/clicks directly over vsock. | Treat it as a fallback candidate and test fixture, not proof that new XEmbed code was required. |

The [SNI specification](https://specifications.freedesktop.org/status-notifier-item/latest/status-notifier-item.html)
defines the guest bus interface, item registration, status, icon pixmaps, and
activation methods. The [X11 window manager specification](https://specifications.freedesktop.org/wm/latest-single/)
defines `_NET_WM_STATE_DEMANDS_ATTENTION` and the urgency hint. The
[XDG activation protocol](https://wayland.app/protocols/xdg-activation-v1)
defines native Wayland activation requests; it is not a general `set_urgent`
method. SNI `NeedsAttention` describes a tray item and does not reliably name
a toplevel window. The
[Desktop Notifications specification](https://specifications.freedesktop.org/notification/latest-single/)
defines the separate notification service. GIO can select different
notification backends, so the real GTK4 app's D-Bus traffic must decide which
additional interface is required
([GIO overview](https://gnome.pages.gitlab.gnome.org/gtk/gio/overview.html)).

## Boundaries and ownership

```text
native Wayland app ── SNI ──┐
                            ├─ guest session bus ─ guest tray service
XChat ─ XEmbed ─ proxy ─ SNI┘                         │
                                            one AF_VSOCK connection :1026
                                                      │
                                   Linux session ─ Yore tray API

native Wayland app ─ notification D-Bus API ─ guest desktop service
                                                  │
                                        AF_VSOCK connection :1026
                                                  │
                                     Linux session ─ Yore notify API

guest window attention ─ Sommelier / Wayland protocol ─ compositor window map
                                                        │
                                              Yore requestAttention(window)
```

The D-Bus session bus, SNI watcher, SNI item method calls, optional D-Bus
menus, and notification service remain inside the guest. Tray and notification
messages are separate types on the same guest desktop connection. Yore receives
bounded display values and sends user actions back to the guest service. The
host does not expose a general D-Bus connection or allow a guest message to
name an arbitrary Yore window.
The Linux app owns tray entries for exactly one running kernel; session teardown
and vsock disconnect remove them.

### Guest bus and SNI service

1. Cross-build a small D-Bus session daemon for the wasm32 Linux target and run
   it without daemonizing under guest init. Set a stable socket under the guest
   runtime directory, create that directory at boot, and export
   `DBUS_SESSION_BUS_ADDRESS` to login-launched GUI apps and init-started tray
   services through guest configuration. Verify startup and reconnection in
   both MMU and NOMMU images. Do not launch it by writing into an hvc console.
2. Implement or package an SNI watcher/host on that bus. Accept item
   registration, subscribe to item and bus-owner changes, enumerate live items
   after reconnect, and remove an item when its owner vanishes. Use a stable
   item identity within each boot based on the bus owner and object path; give
   the host an opaque ID so recycled names cannot route clicks to old owners.
3. Read `Status`, `Title`/tooltip, `IconPixmap` and themed `IconName`, attention
   icon, and `ItemIsMenu`. Resolve a themed icon inside the guest and send
   bounded pixels to Yore. Prefer a usable pixmap if theme lookup fails.
   `Passive` hides the display entry while retaining registration; `Active`
   shows it; `NeedsAttention` sets Yore tray attention and selects an attention
   icon when available. Follow property-change signals rather than polling.
4. On a Yore action, call the current item's `Activate`,
   `SecondaryActivate`, `ContextMenu`, or `Scroll` method as appropriate. Keep
   screen coordinates as hints; validate their mapping against guest Wayland
   menus. For items exposing `com.canonical.dbusmenu`, read a bounded menu
   tree, present it through Yore's menu API, and send the chosen item event
   back on the guest bus. Support `org.gtk.Menus` / `org.gtk.Actions` if a
   native app needs that path. Track menu revision/update signals and
   disabled, checked, and
   submenu states. Never invent a menu for an item that has none.

### Host tray transport

1. Evolve the existing port 1026 listener into a versioned, length-prefixed
   protocol for tray `upsert`, `remove`, and action frames. Include an opaque item
   ID, label, status, pixel dimensions/data, and menu data where applicable.
   Define a maximum frame, icon dimension, menu depth/count, and update rate.
   Reject invalid frames and stale action IDs; handle split and joined stream
   reads. Keep protocol parsing separate from Yore tray mutations so it can be
   tested headlessly.
2. The guest desktop service connects **out** to host CID 2 on port 1026, as the
   existing `ninepd` and draft X11 tray service do. It holds one connection for
   the running bus, sends a full item snapshot on reconnect, then changes.
   The host's Linux session calls `tray.add/update/setPixels/remove` and
   `tray.onClick/onContextMenu`; its callbacks send only item ID and user action
   back. No D-Bus wire messages cross vsock.
3. Scope entries to the current Linux kernel instance. Clear them on close,
   shutdown, restart, failed handshake, or a replacement guest connection.
   Avoid clearing Yore's separate Linux service icon. Do not bind the tray
   listener to one renderer or browser DOM implementation.

### Desktop notifications

The existing `pcctl notify` command is a useful transport probe; it does not
receive ordinary GTK application notifications. Own
`org.freedesktop.Notifications` on the guest session bus and implement the
standard methods, replies, and signals. Trace Polari's actual notification
calls at runtime: GIO can use `org.freedesktop.Notifications`,
`org.gtk.Notifications`, or the notification portal. Add the interface Polari
requires, including any action callback path. Advertise only capabilities
that Yore implements.

1. Give each notification a guest ID scoped to its bus owner. Handle `Notify`,
   `replaces_id`, `CloseNotification`, expiration, owner disappearance, and
   `GetCapabilities`/`GetServerInformation`. Return the standard ID and send
   `NotificationClosed` with the appropriate reason. For actions, preserve
   action **keys** separately from their display labels and send
   `ActionInvoked` for the selected key. Implement the equivalent app-action
   callback when the app uses GIO's notification backend.
2. Send a bounded notification event over the guest desktop vsock connection:
   owner-scoped ID, title, plain body, optional image, urgency, timeout, and
   action key/label pairs. Sanitize supported markup and icon paths inside the
   guest; cap body length, image size, action count, and per-owner rate. Send
   replacement and close events. The host calls the shared Yore notification
   API and maps click/action/dismiss/timeout events back to the guest. Extend
   `sdk/system/notify.ts` to expose the lifecycle needed for accurate closure
   reasons instead of guessing when a toast disappeared.
3. Keep presentation policy in Yore: urgency changes the notification's
   treatment, subject to user notification settings. A notification does not
   implicitly pulse a taskbar window because the notification protocol does
   not supply a reliable Wayland surface ID. Tray `NeedsAttention` and window
   attention remain their own signals. Preserve the current `pcctl notify`
   command for scripts and diagnostics; route it through the shared host
   notification behavior where appropriate.
4. Verify with a minimal guest D-Bus client first: create, replace, act on,
   dismiss, expire, and explicitly close a notification. Then trigger a real
   incoming IRC message in Polari while its window is inactive. Check text,
   sender identity, cleanup, and any action Polari offers in the browser and
   native Yore. Keep the D-Bus client as the proof of action callbacks if
   Polari's notification has no action.

### Existing XEmbed implementation decision

The Gate 0 XEmbed proxy evaluation (`docs/linux-xembed-proxy-evaluation.md`, now deleted) was never completed and was superseded for default Linux by Debian aarch64 on unkernel (#2615), which runs a Debian X11 tray bridge and session-bus tray agent.

Evaluate [KDE's xembed-sni-proxy](https://github.com/KDE/plasma-workspace/tree/master/xembed-sni-proxy)
and [xembsni](https://github.com/jmylchreest/xembsni) against the pinned
wasm32 Linux toolchain. KDE's current build lists Qt, KDE Frameworks, XCB
extensions, and Xtst
([build file](https://github.com/KDE/plasma-workspace/blob/master/xembed-sni-proxy/CMakeLists.txt));
the Rust candidate also needs a proven toolchain and runtime on this target.
Record for each candidate: license and source pin, cross-build result, guest
closure size, startup on `:1`, registration with the guest watcher, icon
updates, left/right click, menu placement, and clean exit/restart. Prefer a
maintained upstream implementation that passes these gates. If both fail a
concrete gate, keep the existing generic XEmbed manager, refactor it to send
the common item protocol, and document which unsupported dependency or
behavior prevented reuse. Do not carry two independent host tray listeners.

### Window attention

Window attention is a separate path because an SNI item may have no window or
may represent several windows.

1. Add a narrow `setAttention(frame, requested)` operation to the
   `WaylandWindowHost` contract. The `true` path uses Yore's existing
   `requestAttention(windowOf(frame))`; the `false` path clears that same
   window's attention state. Preserve Yore's policy: an active, visible
   window does not start pulsing, and activating a window clears its state.
   *(Done on both compositors: Greenfield `sdk/platform/vendors/wayland/compositor.ts`
   and unkernel `sdk/lib/linux/internal/unkernel-wayland.ts` +
   `sdk/platform/vendors/unkernel/wland-host.ts`, including pre-open queuing and
   clearing on focus, pointer press, close, destroy, and shutdown.)*
2. For X11, observe both `WM_HINTS` urgency and
   `_NET_WM_STATE_DEMANDS_ATTENTION`, including set and clear transitions.
   Instrument Sommelier's XWM mapping from XID to Wayland surface and deliver
   the request with the resulting exact surface reference to the host
   compositor. If that mapping is not already exposed, add a narrow mapping
   event at the XWM boundary. Never match by window title, process name, or
   tray item ID. Verify whether `_NET_ACTIVE_WINDOW` requests that Yore
   refuses should also set attention, as the X11 specification permits.
3. For native Wayland, add `xdg-activation-v1` support through the guest
   Sommelier / Greenfield path if the current bundle does not expose it.
   Validate a token and surface reference, apply Yore's focus policy, and
   request attention on that same window when focus is not granted. An app
   may request activation without a focus-worthy token; this should not let
   background guest code steal focus. There is no generic urgency flag in
   standard `xdg-shell`, so document the observable coverage of native apps
   separately from X11 urgency hints.
4. Keep SNI `NeedsAttention` mapped to the **tray entry**. A guest application
   that wants its **window** to pulse must make a window-level request through
   the relevant window protocol; SNI `WindowId` is optional and is not a
   portable native Wayland surface reference.

## Sequence and proof gates

| Step | Change | Required proof before proceeding |
| --- | --- | --- |
| 0. Baseline and feasibility | Capture current XChat/tray behavior, inspect Sommelier's XID/surface path, and try upstream XEmbed proxy cross-builds. Keep a short decision record with logs. | Know which proxy candidates build, their dependency cost, and the attention mapping point. Runtime registration is tested after the bus exists. |
| 1. Guest D-Bus | Add the bus startup, environment, and a tiny SNI publisher fixture. | Fixture registers, updates, and exits on both MMU and NOMMU images. Reboot leaves no stale socket or item. |
| 2. SNI to Yore | Add guest watcher, generic vsock protocol, and host tray projection. | Boot a test image with the Xwayland init line disabled and `DISPLAY` unset. A native Wayland test app shows its icon; changing status/pixels updates it; left/right actions return to that app; exit and VM shutdown remove it. |
| 3. Notifications | Own the guest notification D-Bus service, extend Yore notification lifecycle, and carry bounded notification events/actions over the shared guest connection. | A guest D-Bus client can create, replace, act on, dismiss, expire, and close notifications; responses and signals match the selected API. `pcctl notify` still works. |
| 4. Menus and XChat | Add bounded D-Bus menu projection, install the viable XEmbed proxy or documented fallback, and replace draft XID-specific wiring. | Real XChat icon docks and updates; clicks and its menu work; native SNI menus work; a bus/proxy/host restart removes stale items and accepts fresh registrations. |
| 5. Window attention | Add Yore window operation, X11 hint mapping, and Wayland activation handling. | With two guest windows, only the intended inactive taskbar item pulses; activation clears it; withdrawing an X11 hint clears it; no guest request steals focus. |
| 6. Integration and ship | Update `docs/linux.md`, revise both draft PRs, build guest images in CI, and run the complete host checks. | Built MMU/NOMMU artifacts, browser agent-browser screenshots, native Yore check, and green `bun run lint`, `format:check`, `typecheck`, `test` before push. Steps 1–6 are the release gates. |
| 7. Polari stretch goal | After shipping the platform features, cross-build and run Polari with its real Telepathy IRC service; record a concrete blocker if that is not viable. | With Xwayland disabled, send and receive real IRC messages; verify Polari's actual notification and any action, tray item, or attention request it emits. This gate does not block the platform release. |

For browser verification, serve the production service-worker path with
`python3 dev-server.py 8000` and drive it only with the repository-pinned
`bunx agent-browser`, opening with `?user=<name>&saver=0&welcome=0`.
Compare the current Linux service icon, a native SNI icon, and XChat's icon
before/after; inspect the actual menus, notification actions, and attention
animation, not just a painted window. Capture screenshots for the PRs. Use
persistent, opt-in logs at each handoff (`guest bus → watcher → vsock → host
tray`, `guest notification → vsock → Yore toast → action reply`, and
`guest window signal → surface mapping → Yore taskbar`) so a failed real run
can identify the missing stage. Leave those logs in-tree.

## Completion rule

Do not describe the platform features as working on installed systems until a
published guest image has been booted with the matching host code and release
gates 1–6 have passed. Polari does not block those features from shipping.
State separately which actions Polari actually emits;
do not fabricate a window attention request to make its demonstration look
complete. The X11-only draft branches are superseded or amended according to
the proxy decision, then rechecked before either PR is ready for review.

## Stretch goal: real GTK4/Wayland IRC demonstration

Use [GNOME Polari](https://apps.gnome.org/Polari/) as the selected unmodified
IRC client. GNOME released version 50.0 in May 2026, and the upstream
[repository](https://github.com/GNOME/polari) had commits in October 2026.
Polari uses GTK4 and offers desktop notifications. Its
[build file](https://github.com/GNOME/polari/blob/main/meson.build) requires
GJS, GObject introspection, Telepathy GLib, Tracker, and recent GIO; the IRC
connection also requires Telepathy's supporting services. GJS brings a
SpiderMonkey runtime. The current guest has a proven GTK3 stack but lacks
GTK4 and libadwaita. Treat the complete Polari port as a substantial,
unproven follow-up after the platform release gates.

Do not assume Polari publishes an SNI item or requests window attention.
Observe its actual D-Bus and Wayland behavior. A native Wayland SNI publisher,
a notification client with actions, and a Wayland activation fixture exercise
platform paths Polari does not use; XChat exercises XEmbed. Report each result
separately so a working IRC conversation is not presented as proof of a tray
icon or taskbar pulse.

1. After the platform features ship, pin Polari 50.0 and inventory its exact
   GTK4/libadwaita, GJS/SpiderMonkey,
   GObject introspection, Telepathy GLib and IRC service, Tracker, GIO,
   icon/theme, TLS, and D-Bus dependencies. Cross-build a stock GTK4 Wayland
   window first, then the Polari stack. Prove its Telepathy IRC service starts
   and can connect in both guest memory modes. Record a concrete failed
   dependency early if the port is not viable. Do not replace IRC traffic with
   fake chat data or drive its UI from the host.
2. Launch Polari with `GDK_BACKEND=wayland` and `DISPLAY` unset in a test image
   whose Xwayland init line is disabled. Verify its own window renders and
   accepts input. Use two controlled IRC clients on a reachable IRC server to
   exchange a real private message and channel mention. Observe Polari's
   actual notification call, any notification action, SNI registration, and
   any window attention request. A notification action must return to the
   running Polari instance when that action is offered.
3. If the pinned Polari stack cannot cross-build or run, record the exact
   blocker and leave the Polari demonstration gate incomplete. Keep the
   platform protocol tests independent: an SNI publisher can prove the tray
   bridge, but it does not satisfy the real IRC app gate.
