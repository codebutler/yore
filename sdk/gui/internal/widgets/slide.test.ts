import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { Slide } from "./slide.ts";
import { SlideObjectView } from "./slide-object-view.ts";
import type { SlideDocument } from "../slide-document.ts";

const document: SlideDocument = {
  version: 1,
  width: 640,
  height: 400,
  backgrounds: [
    {
      id: "bg-1",
      paint: "data:image/png;base64,AA==",
      objects: [{ id: "title", kind: "text", x: 10, y: 10, width: 200, height: 30, text: "Deck" }],
    },
  ],
  cards: [
    {
      id: "card-1",
      backgroundId: "bg-1",
      transition: "none",
      objects: [
        { id: "next", kind: "button", x: 20, y: 300, width: 80, height: 30, label: "Next" },
      ],
    },
    { id: "card-2", backgroundId: "bg-1", transition: "dissolve", objects: [] },
  ],
};

function face(slide: Slide): WidgetNode {
  // The stage holds the card's frame (then the print host); the frame holds its face.
  return slide.childNodes[0].childNodes[0];
}

test("Slide copies its document and clamps the card", () => {
  const source = structuredClone(document) as { width: number } & SlideDocument;
  const slide = new Slide(source).activeCard(5).mode("present");
  source.width = 320;
  expect(slide.getDocument().width).toBe(640);
  expect(slide.getActiveCard()).toBe(1);
  expect(slide.getMode()).toBe("present");
});

test("a card is composed from the background's layers, then the card's", () => {
  const slide = new Slide(document);
  const kinds = face(slide).childNodes.map((child) =>
    child instanceof SlideObjectView ? `object:${child.object.id}` : child.kind,
  );
  expect(kinds).toEqual(["image", "object:title", "object:next"]);
  slide.activeCard(1);
  expect(face(slide).childNodes.map((child) => child.kind)).toEqual(["image", "box"]);
});

test("a linked button reports its press only while the stack plays", () => {
  const renderer = new RecordingRenderer();
  const links: unknown[] = [];
  const slide = new Slide(document).onPlayLink((link) => links.push(link));
  const mounted = widgetKernel(slide).mount(renderer, "test");
  const press = () => {
    const view = face(slide).childNodes[2];
    renderer.emit({
      type: "press",
      id: view.childNodes[0].id,
      button: 0,
      clientX: 5,
      clientY: 5,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 80, bottom: 30, width: 80, height: 30 },
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
  };
  press();
  expect(links).toEqual([]);
  slide.mode("present");
  press();
  expect(links).toEqual([{ id: "next", layer: "card" }]);
  mounted.dispose();
});

test("playing keys ask to move or stop; the program decides", () => {
  const renderer = new RecordingRenderer();
  const seen: unknown[] = [];
  const slide = new Slide(document)
    .onPlayNavigation((navigation) => seen.push(navigation))
    .onPlayStop(() => seen.push("stop"))
    .mode("present");
  const mounted = widgetKernel(slide).mount(renderer, "test");
  const key = (value: string) =>
    renderer.emit({
      type: "key",
      id: face(slide).id,
      kind: "down",
      key: value,
      code: value,
      keyCode: 0,
      repeat: false,
      composing: false,
      inText: false,
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
  key("ArrowRight");
  key("Escape");
  expect(seen).toEqual([{ card: 1 }, "stop"]);
  expect(slide.getActiveCard()).toBe(0);
  mounted.dispose();
});

test("a card change while playing comes in with its transition, whatever document object arrives", () => {
  const renderer = new RecordingRenderer();
  const slide = new Slide(document).mode("present");
  const mounted = widgetKernel(slide).mount(renderer, "test");
  const entered: unknown[] = [];
  // The recording renderer has no environment to animate in: record the pose.
  const card = face(slide) as WidgetNode & { enter(frame: unknown): unknown };
  card.enter = (frame: unknown) => {
    entered.push(frame);
    return card;
  };
  // The app maps its stack afresh on every sync: a new document object.
  slide.document(structuredClone(document)).activeCard(1);
  expect(entered).toEqual([{ opacity: 0 }]);
  // Showing a card still (author mode) is no transition.
  slide.mode("author").activeCard(0);
  expect(entered).toHaveLength(1);
  mounted.dispose();
});

test("printing a stack with no cards prints nothing", () => {
  const renderer = new RecordingRenderer();
  const slide = new Slide(document);
  const mounted = widgetKernel(slide).mount(renderer, "test");
  slide.printCards({ ...document, cards: [] });
  expect(renderer.commands.filter((command) => command.type === "print")).toEqual([]);
  mounted.dispose();
});

test("Present puts the stack in the presentation band", async () => {
  const { recordingEnvironment } = await import("../../test-environment.ts");
  const { Z_LAYERS } = await import("../../../platform/z-bands.ts");
  const recording = recordingEnvironment();
  const slide = new Slide(document);
  recording.environment.mount(slide);
  slide.startPresentation(document);
  const root = requiredFixtureValue(
    recording.renderer.mounts.at(-1),
    "Present puts the stack in the presentation band requires recording.renderer.mounts.at(-1)",
  ).root;
  expect(root.kind).toBe("surface");
  expect(root.state.layout.zIndex).toBe(Z_LAYERS.presentation);
  recording.environment.dispose();
});
