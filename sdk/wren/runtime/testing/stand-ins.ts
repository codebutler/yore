// The desktop services a sandboxed test run (`refuseUnfaked: "desktop"`,
// sdk/wren/stdlib.ts) would otherwise refuse, although a program has every
// reason to use them: its own preferences, its tray icon, a notification,
// what it tells the desktop's awareness,
// the size of the desktop it runs on, whether the networks are on. Each is a
// private, empty version for the length of one test: nothing reaches the
// page's own preferences, tray, notifications or network settings. They are
// not part of the `Fake` API a test drives (a test cannot read them); add a
// `Fake.*` when one needs to. A member a stand-in does not write says it has
// no stand-in in a test run (the refusal rule), never answers nothing.
//
// Only a sandboxed run installs them (`createFakes({ standIns: true })`):
// every other caller of the fakes keeps the real services.

import { instanceOf, stub } from "../../bindings/define.ts";
import type { ServiceBinding } from "../../bindings/define.ts";
import { Prefs } from "../../generated/system/prefs/Prefs.ts";
import { Tray } from "../../generated/system/tray/Tray.ts";
import { Screen } from "../../generated/system/screen/Screen.ts";
import { Network } from "../../generated/system/network/Network.ts";
import { Security } from "../../generated/system/security/Security.ts";
import { Notify } from "../../generated/system/notify/Notify.ts";
import { Notification } from "../../generated/system/notify/Notification.ts";
import { Awareness } from "../../generated/system/awareness-publish/Awareness.ts";
import { Presence } from "../../generated/system/presence/Presence.ts";
import { Bus } from "../../generated/system/scripting/bus/Bus.ts";
import { YoreNet } from "../../generated/system/yorenet/YoreNet.ts";

/** The desktop a test run's program sees (`Screen.width`/`height`). */
const TEST_SCREEN = { width: 1280, height: 800 } as const;

/** YoreNet's statistics while nothing is on it. */
const NO_TRAFFIC = {
  peerCount: 0,
  roomCount: 0,
  txBytes: 0,
  rxBytes: 0,
  txMsgs: 0,
  rxMsgs: 0,
} as const;

export interface StandIns {
  readonly bindings: readonly ServiceBinding[];
  /** Empty every store: the next test starts fresh. */
  reset(): void;
}

/** The stand-ins, or none (`enabled` false) for a caller that wants the real services. */
export function createStandIns(enabled: boolean): StandIns {
  if (!enabled) return { bindings: [], reset: () => {} };
  const prefs = new Map<string, unknown>();
  const trayIcons = new Set<string>();
  const network = { enabled: false };
  return {
    bindings: [
      // Each program's own small values.
      stub(Prefs, {
        get: ({ app, key }) => (prefs.get(`${app}\0${key}`) ?? null) as never,
        set: ({ app, key, value }) => void prefs.set(`${app}\0${key}`, value),
        remove: ({ app, key }) => void prefs.delete(`${app}\0${key}`),
        keys: ({ app }) =>
          [...prefs.keys()]
            .filter((k) => k.startsWith(`${app}\0`))
            .map((k) => k.slice(app.length + 1))
            .sort(),
      }),
      // A tray of its own: which icons the program has put there. Nothing
      // draws them or clicks them.
      stub(Tray, {
        add: ({ spec }) => void trayIcons.add(spec.id),
        has: ({ id }) => trayIcons.has(id),
        count: () => trayIcons.size,
        update: () => {},
        flashActivity: () => {},
        remove: ({ id }) => void trayIcons.delete(id),
        setPixels: () => {},
        onClick: () => {},
        onContextMenu: () => {},
      }),
      // Nobody sees a notification; it is gone as soon as it is shown.
      stub(Notify, {
        show: () => instanceOf(Notification, { methods: { dismiss: () => {} } }),
      }),
      // Nobody else is on YoreNet: an empty roster that never changes.
      stub(Presence, {
        props: { buddies: { get: () => [] } },
        onBuddiesChange: () => {},
        getRoster: () => [],
        getByPubkey: () => null,
        isPresenceRunning: () => false,
      }),
      // The desktop never comes onto YoreNet: a test's peers are the fakes of
      // `FakeNet`, which no connection reaches. Coming online has no stand-in.
      stub(YoreNet, {
        props: { networkState: { get: () => "offline" }, peerStats: { get: () => NO_TRAFFIC } },
        onPeerStatsChange: () => {},
        onNetworkStateChange: () => {},
        getState: () => "offline",
        getLastError: () => null,
        getConnections: () => [],
        getRelayCount: () => 0,
      }),
      // A desktop of a fixed size with nothing on it and no pointer.
      stub(Screen, {
        width: () => TEST_SCREEN.width,
        height: () => TEST_SCREEN.height,
        mobile: () => false,
        cell: () => 10,
        obstacles: () => [],
        onPointer: () => {},
        onRightClick: () => {},
      }),
      stub(Network, {
        enabled: () => network.enabled,
        setEnabled: ({ on }) => void (network.enabled = on),
        // No uplink to the real Internet, and no relay to choose.
        internet: () => ({ enabled: false, provider: "" }),
        internetProviders: () => [],
      }),
      // What the program tells the desktop's awareness (tasks due today,
      // unread mail) reaches no desktop.
      stub(Awareness, { setTasksDueToday: () => {}, setMailUnread: () => {} }),
      // The events a made app emits (Mail's mail.received) reach no listener.
      stub(Bus, { emit: () => {} }),
      stub(Security, {
        grants: () => [],
        revoke: () => false,
      }),
    ],
    reset() {
      prefs.clear();
      trayIcons.clear();
      network.enabled = false;
    },
  };
}
