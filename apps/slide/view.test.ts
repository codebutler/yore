import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { buildSlideView, type SlideViewOpts } from "./view.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

function recordingWindow(renderer: RecordingRenderer): Window {
  const root = new Window({ frame: { name: "slide-test", noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, "slide-test");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function opts(): SlideViewOpts {
  return {
    onToolPick() {},
    onClipart() {},
    onBgToggle() {},
    onNewCard() {},
    onNewBg() {},
    onDuplicateCard() {},
    onDeleteCard() {},
    onPrint() {},
    onShare() {},
    canShare: true,
    onPlay() {},
    onPresent() {},
    onPlayStop() {},
    onPrev() {},
    onNext() {},
    onCardLabelClick() {},
    onPaintToolPick() {},
    onPaintSize() {},
    onShareStatusClick() {},
  };
}

const CARD_IDS = [
  "slide.new-card",
  "slide.new-background",
  "slide.duplicate-card",
  "slide.delete-card",
];

function palette(nodes: WidgetNode[]): WidgetNode | undefined {
  return nodes.find(
    (node) => node.state.semantics.role === "toolbar" && node.state.semantics.label === "Tools",
  );
}

function byTip(nodes: WidgetNode[], tip: string): WidgetNode | undefined {
  return nodes.find((node) => node.state.content.tooltip === tip);
}

function inertAncestor(node: WidgetNode | undefined): boolean {
  for (let at = node; at; at = at.parent ?? undefined) if (at.state.semantics.inert) return true;
  return false;
}

test("the read-only banner and authoring buttons follow the session gate", () => {
  const renderer = new RecordingRenderer();
  const { handle: view } = buildSlideView(recordingWindow(renderer), opts());
  view.setCardCount(2);
  let nodes = descendants(view.root);
  const banner = nodes.find((node) => node.state.content.text === "");
  expect(banner?.state.layout.hidden).toBe(true);
  expect(palette(nodes)?.state.semantics.inert).not.toBe(true);
  expect(byTip(nodes, "Text")?.state.control.enabled).not.toBe(false);
  for (const id of CARD_IDS) expect(view.root.command(id)?.isEnabled()).toBe(true);
  expect(byTip(nodes, "Previous Card")?.state.control.enabled).not.toBe(false);

  view.setBanner("Connecting to host…");
  view.setAuthoringEnabled(false);
  nodes = descendants(view.root);
  const shown = nodes.find((node) => node.state.content.text === "Connecting to host…");
  expect(shown?.state.layout.hidden).toBe(false);
  // The ToolPalette (tools, Insert Clipart, paint options) goes inert as a
  // whole; the Card commands are disabled.
  expect(palette(nodes)?.state.semantics.inert).toBe(true);
  for (const id of CARD_IDS) expect(view.root.command(id)?.isEnabled()).toBe(false);
  for (const tip of ["Pointer", "Text", "Insert Clipart", "Pencil"]) {
    expect(inertAncestor(byTip(nodes, tip))).toBe(true);
  }
  for (const id of ["slide.play", "slide.present", "slide.edit-background", "slide.print"]) {
    expect(view.root.command(id)?.isEnabled()).toBe(true);
  }
  for (const tip of ["Previous Card", "Next Card"]) {
    expect(byTip(nodes, tip)?.state.control.enabled).not.toBe(false);
  }

  view.setBanner(null);
  view.setAuthoringEnabled(true);
  nodes = descendants(view.root);
  expect(nodes.find((node) => node.state.content.text === "Connecting to host…")).toBeUndefined();
  expect(palette(nodes)?.state.semantics.inert).toBe(false);
  expect(byTip(nodes, "Text")?.state.control.enabled).not.toBe(false);
  for (const id of CARD_IDS) expect(view.root.command(id)?.isEnabled()).toBe(true);
});
