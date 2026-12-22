// The panel where Yore runs on a computer of its own: that computer's
// network. Wi-Fi networks to join above, each connection's addresses below.
import {
  Box,
  Button,
  Checkbox,
  computed,
  EmptyState,
  foregroundColor as fg,
  Frame,
  Icon,
  ListView,
  PropertyGrid,
  signal,
  StatusBar,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import {
  followConnections,
  forgetWifi,
  scanWifi,
  setDeviceConnected,
  setWifi,
  type NetworkDevice,
  type SystemNetworkState,
} from "../../sdk/system/connections.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { joinWithPassword } from "../../sdk/system/dialog/wifi-password.ts";

const SCAN_EVERY_MS = 15_000;
const KIND: Readonly<Record<NetworkDevice["kind"], string>> = {
  ethernet: "Cable",
  wifi: "Wi-Fi",
  other: "Other",
};
const STATE: Readonly<Record<NetworkDevice["state"], string>> = {
  connected: "Connected",
  connecting: "Connecting…",
  disconnected: "Not connected",
  unavailable: "Nothing plugged in, or switched off",
};
const REACH: Readonly<Record<SystemNetworkState["reach"], string>> = {
  full: "On the Internet",
  limited: "Connected, with no Internet",
  connecting: "Connecting…",
  none: "Not connected",
};

export interface ConnectionsView {
  refresh(): void;
  dispose(): void;
}

export function buildConnectionsView(window: Window): ConnectionsView {
  const { dispose } = mountView(window, connectionsView);
  return { refresh: scanWifi, dispose };
}

function connectionsView(cx: ViewCx): { root: Window } {
  const ended = new AbortController();
  onCleanup(() => {
    ended.abort();
  });
  const state = followConnections(ended.signal);
  const scan = setInterval(scanWifi, SCAN_EVERY_MS);
  onCleanup(() => {
    clearInterval(scan);
  });
  const picked = signal<string | null>(null);
  const busy = signal("");
  const wifi = computed(() => state.get()?.wifi ?? null);
  const network = computed(
    () => wifi.get()?.networks.find((each) => each.name === picked.get()) ?? null,
  );
  const attempt = async (what: string, work: () => Promise<void>) => {
    busy.set(what);
    try {
      await work();
    } catch (error) {
      if (!ended.signal.aborted)
        await alertDialog(error instanceof Error ? error.message : String(error), {
          title: "Network",
          parent: cx.window,
        });
    } finally {
      busy.set("");
    }
  };
  const join = () => {
    const chosen = network.get();
    if (!chosen || chosen.active) return;
    void attempt(`Joining ${chosen.name}…`, () =>
      joinWithPassword(chosen, { parent: cx.window, signal: ended.signal }),
    );
  };

  const networks = new ListView<string>()
    .h(150)
    .bindRows(
      computed(() =>
        (wifi.get()?.networks ?? []).map((each) => ({
          id: each.name,
          label: each.name,
          leading: new Icon(each.active ? "check" : each.secure ? "lock" : "wifi"),
          detail: each.active ? "Connected" : `${String(each.strength)}%`,
        })),
      ),
    )
    .onChange((name) => {
      picked.set(String(name));
    })
    .onItemDoubleClick(join);
  const idle = computed(() => !busy.get());
  const wifiFrame = new Frame()
    .section("wifi", "Wi-Fi")
    .child(
      new Box()
        .flexCol()
        .gap(8)
        .p(8)
        .child(
          new Checkbox("Use Wi-Fi")
            .bindChecked(computed(() => wifi.get()?.on === true))
            .bindEnabled(idle)
            .onChange((on) => {
              void attempt(on ? "Turning Wi-Fi on…" : "Turning Wi-Fi off…", () => setWifi(on));
            }),
        )
        .child(networks)
        .child(
          new Box()
            .flexRow()
            .gap(6)
            .justify("end")
            .child(
              new Button("Forget")
                .bindEnabled(computed(() => idle.get() && network.get()?.known === true))
                .onClick(() => {
                  const chosen = network.get();
                  if (chosen)
                    void attempt(`Forgetting ${chosen.name}…`, () => forgetWifi(chosen.name));
                }),
            )
            .child(
              new Button("Join")
                .bindEnabled(
                  computed(() => {
                    const chosen = network.get();
                    return idle.get() && chosen !== null && !chosen.active;
                  }),
                )
                .onClick(join),
            ),
        ),
    )
    .bindVisible(computed(() => wifi.get() !== null));

  const device = signal<string | null>(null);
  const devices = computed(() => state.get()?.devices ?? []);
  const current = computed(
    () =>
      devices.get().find((each) => each.name === device.get()) ??
      devices.get().find((each) => each.state === "connected") ??
      devices.get()[0] ??
      null,
  );
  const list = new ListView<string>()
    .h(84)
    .bindRows(
      computed(() =>
        devices.get().map((each) => ({
          id: each.name,
          label: each.connection || KIND[each.kind],
          leading: new Icon(each.kind === "wifi" ? "wifi" : "server"),
          detail: each.name,
        })),
      ),
    )
    .bindValue(computed(() => current.get()?.name ?? null))
    .onChange((name) => {
      device.set(String(name));
    });
  const row = (key: string, label: string) => ({ key, label, kind: "readonly" as const });
  const facts = new PropertyGrid({ persistKey: "settings-connections" })
    .grow()
    .minH(0)
    .sections([
      {
        id: "facts",
        specs: [
          row("state", "State"),
          row("kind", "Kind"),
          row("addresses", "Address"),
          row("gateway", "Router"),
          row("dns", "Name servers"),
          row("hardware", "Hardware address"),
        ],
      },
    ])
    .bindValues(
      computed(() => {
        const each = current.get();
        return {
          state: each ? STATE[each.state] : "",
          kind: each ? KIND[each.kind] : "",
          addresses: each?.addresses.join(", ") ?? "",
          gateway: each?.gateway ?? "",
          dns: each?.dns.join(", ") ?? "",
          hardware: each?.hardware ?? "",
        };
      }),
    );
  const connected = computed(() => {
    const now = current.get()?.state;
    return now === "connected" || now === "connecting";
  });
  const connectionsFrame = new Frame()
    .section("server", "Connections")
    .grow()
    .minH(0)
    .child(
      new Box()
        .flexCol()
        .gap(8)
        .p(8)
        .grow()
        .minH(0)
        .child(list)
        .child(facts)
        .child(
          new Box()
            .flexRow()
            .justify("end")
            .child(
              new Button()
                .bindText(computed(() => (connected.get() ? "Disconnect" : "Connect")))
                .bindEnabled(
                  computed(() => {
                    const each = current.get();
                    return idle.get() && each !== null && each.state !== "unavailable";
                  }),
                )
                .onClick(() => {
                  const each = current.get();
                  if (!each) return;
                  const on = !connected.get();
                  void attempt(on ? "Connecting…" : "Disconnecting…", () =>
                    setDeviceConnected(each.name, on),
                  );
                }),
            ),
        ),
    );

  const managed = computed(() => state.get() !== null);
  const body = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .gap(10)
    .p(10)
    .child(wifiFrame)
    .child(connectionsFrame)
    .bindVisible(managed);
  const root = cx.window;
  root
    .flexCol()
    .fill()
    .foreground(fg(0.9))
    .child(body)
    .child(
      new EmptyState("NetworkManager, which sets up the network, is not running.").bindVisible(
        computed(() => !managed.get()),
      ),
    )
    .child(
      new StatusBar().bindText(computed(() => busy.get() || REACH[state.get()?.reach ?? "none"])),
    );
  return { root };
}
