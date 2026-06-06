# pc-os/network — port notes (the focused-turn brief)

**Status:** COMPLETE. The CAP (`js/runtime/capabilities/network.ts` + the inert
room facade below; verify-network 5/5) AND the UX surface are both shipped — the
**v2 dial-up modal + reactive tray glyph** (`js/runtime/chrome-host/network-chrome.tsx`;
verify-network-chrome 4/4: modal mounts during connect with status/progress/Cancel,
auto-closes after online). `legacy/network` exposes a `connectStatus` bus property +
getLastError/cancelConnect for the modal. Eric verifies real multi-peer exchange on
the PR preview (unreachable in the sandbox). The rest of this doc is the design
reference.

## The blocker (why it's not a thin wrapper like pc-os/identity)

`legacy/network/index.js` is **deeply coupled to v1 host-chrome**, so the cap
cannot simply re-export its `ensureOnline`/`getTrystero` the way `pc-os/identity`
wraps `legacy/identity`:

- It `import { mountWindow } from "../app-mount.js"` + `showWindowGroup`/
  `hideWindowGroup` and renders the **dial-up modal as a v1 `cb-window`**
  (`ensureModal()` → `mountWindow({...})` at `legacy/network/index.js:907-962`).
- The connect sequence (`ensureOnline → showModal → runConnect`) mounts that modal
  during connect, and v1 `mountWindow` looks for `#content` — **absent in v2**.

Observed empirically when the cap reused `legacy/network`'s `ensureOnline` under
`?mocknet=1`: `ensureOnline()` never resolves; console shows
`[network] connect threw: Error: mountWindow: #content not found`. `runConnect`
throws at the modal mount before `connectResolve()`, so the awaited
`connectPromise` hangs forever. (The tray path — `flashTrayActivity`, the per-state
glyph — is also v1-tray-coupled and would likely throw later in `runConnect`.)

## The v2 plan

1. **Decouple the dial-up modal from the network service.** The modal is HOST
   CHROME, not part of the service (per the renderer-agnostic north star). Make
   `legacy/network` modal-agnostic: an injectable modal driver
   (`setModalDriver({ show, hide })`) defaulting to the v1 `mountWindow` path, so
   v1 is unaffected and v2 injects its own. (Editing `legacy/network` is low-risk
   on the v2 branch — legacy is NOT booted here, and v1 refs come from `origin/main`.)
2. **Build the v2 dial-up modal** as a Window (host chrome under
   `js/runtime/chrome-host/` or a chrome compartment) that reacts to `networkState`
   (offline → connecting → online), with the XP modem-sound/phase UX. This is the
   real v2 offline UX; until it lands, inject a no-op driver so connect works.
3. **Wire the tray** to `pc-os/tray` (the network status glyph + activity flash),
   replacing the v1 tray calls in the connect/state path.
4. **Then the inert room facade** (validated design below) over
   `getTrystero().joinRoom`.

## Validated inert-room-facade design (reuse verbatim)

The cap is a **per-app** instance (bound to the calling app's id as the Trystero
`appId`, like `pc-os/storage` — v1's per-app `APP_ID` room namespacing). Bind via
`createNetwork(appId)` in `buildModuleMap`, with a `js/types/pc-os-network.d.ts`
(named exports = instance methods) + a `tsconfig` `paths` entry — the same shape
that fixed `pc-os/storage`.

```ts
export type NetworkState = "offline" | "connecting" | "online";
export interface Action {
  send(data: unknown, target?: string | string[] | symbol): void;  // data inert; target = peer id(s) or SELF
  recv(handler: (data: unknown, peerId: string | symbol) => void): void;
}
export interface Room {
  makeAction(name: string): Action;
  onPeerJoin(handler: (peerId: string) => void): void;
  onPeerLeave(handler: (peerId: string) => void): void;
  getPeers(): string[];   // Object.keys(room.getPeers()) — the KEYS, NEVER the RTCPeerConnections
  leave(): void;
}
export interface AppNetwork {
  readonly SELF: symbol;                 // = legacy net.SELF (loopback)
  ensureOnline(): Promise<void>;
  getState(): NetworkState;
  onState(handler: (state: NetworkState) => void): () => void;  // = net.networkState.on
  joinRoom(roomId: string, opts?: { password?: string }): Room; // net.getTrystero().joinRoom({appId,password}, roomId)
}
```

**The load-bearing SES detail:** `room.getPeers()` in Trystero returns
`{ peerId: RTCPeerConnection }` — a map to LIVE connections. The facade must return
`Object.keys(...)` (peer-id strings) and NEVER the connection objects. `makeAction`'s
`recv` forwards `(data, peerId)` only (data is Trystero's deserialized inert payload;
peerId a string, or the SELF symbol for loopback). No host object crosses.

## Verification (what I can / can't do)

- **Headless (me), under `?mocknet=1`** (forces connect success without relays):
  `ensureOnline` resolves online; `joinRoom` → inert facade (getPeers → string[],
  send/recv functions, SELF a symbol); a **SELF-loopback send→recv roundtrip**
  (`legacy` delivers `cloneForLoopback(data)` to the own handler via `queueMicrotask`,
  peerId === SELF) — a real, non-vacuous message path with no relays.
- **PR preview (Eric):** real 2-peer exchange over relays — unreachable in the
  locked-down sandbox.
- Escape coverage lives in a dedicated `scripts/visual/verify-network.mjs` (mocknet
  required; the main `escape-e2e.mjs` navigates without mocknet and `ensureOnline`
  would hang there).

## Apps unblocked (then)

buzz, wire, mail, surf*, server*, internals, settings-sharing* (the `*` ones want
the higher-level net-web/net-fs built on top, but all trace to this Trystero +
presence seam). Pairs with `pc-os/identity` (already shipped) for signed messages.
