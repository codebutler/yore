/** @import {DomWidgetRenderer as RendererType} from "../../../sdk/platform/renderer/dom/dom-renderer.ts" */
import { createFixtureDomEnvironment } from "./dom-owner.ts";
import { widgetKernel } from "../../../sdk/gui/internal/widget-kernel-access.ts";
import { buildNetworkLogList } from "../../../apps/internals/network-log-view.ts";
import { signal } from "../../../sdk/std/signal.ts";
import { Box } from "../../../sdk/gui/internal/widgets/box.ts";
import { DomWidgetRenderer } from "../../../sdk/platform/renderer/dom/dom-renderer.ts";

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
  const snapshot = widgetKernel(root).snapshot();
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  // Observe the real mount result; WidgetRoot supplies every live input port.
  /** @type {ReturnType<RendererType["mount"]>|undefined} */
  let mountedTree;
  class FixtureRenderer extends DomWidgetRenderer {
    /** @param {Parameters<RendererType["mount"]>} args */
    mount(...args) {
      const tree = super.mount(...args);
      mountedTree = tree;
      return tree;
    }
  }
  const renderer = new FixtureRenderer(host);
  const environment = createFixtureDomEnvironment(host, undefined, renderer);
  environment.mount(root);
  const tree = mountedTree;
  if (!tree) throw new Error("Network log fixture did not mount");
  /** @param {number} id */
  const attached = (id) => {
    const attachment = tree.attachments.get(id);
    if (!attachment) throw new Error("Network log fixture attachment is missing");
    return attachment.element;
  };
  const listSnapshot = snapshot.children.at(0);
  if (!listSnapshot) throw new Error("Network log list snapshot is missing");
  const rows = listSnapshot.children;
  const geometry = rows.map((row) => ({
    row: rect(attached(row.id)),
    cells: row.children.map((cell) => rect(attached(cell.id))),
  }));
  return {
    snapshot,
    geometry,
    dispose() {
      environment.dispose();
      host.remove();
    },
  };
}

/** @param {Element} element */
function rect(element) {
  const value = element.getBoundingClientRect();
  return {
    left: value.left,
    top: value.top,
    width: value.width,
    height: value.height,
  };
}
