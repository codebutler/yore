// The panel where Yore runs on a computer of its own: that computer's
// network, each connection with its addresses. Wi-Fi is joined and left in the
// Chooser.
import {
  Box,
  Button,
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
  setDeviceConnected,
  type NetworkDevice,
  type SystemNetworkState,
} from "../../sdk/system/connections.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { plainName } from "../../sdk/std/plain-name.ts";
import { dispatchUrl } from "../../sdk/system/urls.ts";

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
  // It follows what changes.
  return { refresh() {}, dispose };
}

function connectionsView(cx: ViewCx): { root: Window } {
  const ended = new AbortController();
  onCleanup(() => {
    ended.abort();
  });
  const state = followConnections(ended.signal);
  const busy = signal("");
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
  const idle = computed(() => !busy.get());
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
    .h(106)
    .bindRows(
      computed(() =>
        devices.get().map((each) => ({
          id: each.name,
          label: each.connection ? plainName(each.connection) : KIND[each.kind],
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
            .gap(6)
            .justify("end")
            .child(
              new Button("Chooser…")
                .tooltip("Join a Wi-Fi network, or leave it")
                .bindVisible(computed(() => (state.get()?.wifi ?? null) !== null))
                .onClick(() => void dispatchUrl("chooser:wifi")),
            )
            .child(
              new Button()
                .bindVisible(computed(() => current.get()?.kind !== "wifi"))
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
    .child(connectionsFrame)
    .bindVisible(managed);
  const root = cx.window;
  root
    .flexCol()
    .fill()
    .foreground(fg(0.9))
    .child(body)
    .child(
      new EmptyState("NetworkManager, which sets up the network, is not running.")
        .grow()
        .bindVisible(computed(() => !managed.get())),
    )
    .child(
      new StatusBar().bindText(computed(() => busy.get() || REACH[state.get()?.reach ?? "none"])),
    );
  return { root };
}
