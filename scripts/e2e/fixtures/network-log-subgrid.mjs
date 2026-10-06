import { buildNetworkLogList } from "/apps/internals/network-log-view.ts";
import { signal } from "/sdk/std/signal.ts";
import { Box } from "/sdk/gui/internal/widgets/box.ts";
import { DomWidgetRenderer } from "/sdk/platform/renderer/dom/dom-renderer.ts";

const events = [
  {
    id: 1,
    ts: 1_725_000_000_123,
    direction: "tx",
    action: "announce",
    target: "peer-alpha-long",
    size: 1536,
    roomId: "room-north",
  },
  {
    id: 2,
    ts: 1_725_000_001_987,
    direction: "rx",
    action: "sync-long-action",
    peerId: "peer-beta-long",
    size: 42,
    roomId: "room-south-with-a-long-name",
  },
];

export function mountNetworkLogSubgridFixture() {
  const selectedId = signal(null);
  const list = buildNetworkLogList(signal(events), selectedId);
  const root = new Box().w(720).h(120).child(list);
  const snapshot = root.snapshot();
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  const renderer = new DomWidgetRenderer();
  const inputs = new Proxy(
    { groupNamespace: "network-log-subgrid" },
    { get: (target, key) => (key in target ? target[key] : () => ({ type: "ignored" })) },
  );
  const tree = renderer.mount(snapshot, host, () => ({ handled: false }), inputs);
  const rows = snapshot.children[0].children;
  const geometry = rows.map((row) => ({
    row: rect(tree.attachments.get(row.id).element),
    cells: row.children.map((cell) => rect(tree.attachments.get(cell.id).element)),
  }));
  return {
    snapshot,
    geometry,
    dispose() {
      renderer.unmount(tree);
      host.remove();
    },
  };
}

function rect(element) {
  const value = element.getBoundingClientRect();
  return {
    left: value.left,
    top: value.top,
    width: value.width,
    height: value.height,
  };
}
