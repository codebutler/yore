import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Slide } from "./slide.ts";

const document = {
  version: 2,
  width: 640,
  height: 400,
  backgrounds: [{ id: "bg-1", objects: [] }],
  cards: [{ id: "card-1", backgroundId: "bg-1", transition: "none", objects: [] }],
};

test("Slide copies its document and exposes semantic state", () => {
  const slide = new Slide(document)
    .activeCard(2)
    .layer("background")
    .mode("present")
    .tool("shape")
    .paintTool("ellipse")
    .paintColor("#ff00ff")
    .paintSize(4)
    .selection("shape-1")
    .editable(false);

  expect(slide.snapshot().state.content.slide).toMatchObject({
    document,
    card: 0,
    layer: "background",
    mode: "present",
    tool: "shape",
    paintTool: "ellipse",
    paintColor: "#ff00ff",
    paintSize: 4,
    selectedId: "shape-1",
    editable: false,
  });
  document.width = 320;
  expect(slide.snapshot().state.content.slide?.document.width).toBe(640);
  slide.paintSize(Number.NaN);
  expect(slide.snapshot().state.content.slide?.paintSize).toBe(1);
});

test("Slide routes commands and semantic renderer events", () => {
  const renderer = new RecordingRenderer();
  const seen: unknown[] = [];
  const slide = new Slide()
    .onSelectionChange((change) => seen.push(["selection", change]))
    .onObjectChange((change) => seen.push(["object", change]))
    .onImageRequest((request) => seen.push(["image-request", request]))
    .onObjectEditRequest((request) => seen.push(["edit-request", request]))
    .onTextEdit((edit) => seen.push(["text", edit]))
    .onPaintChange((change) => seen.push(["paint", change]))
    .onHistory((action) => {
      seen.push(["history", action]);
      return true;
    })
    .onPlayLink((link) => seen.push(["play-link", link]))
    .onPlayNavigation((navigation) => seen.push(["play-navigation", navigation]))
    .onPlayStop((stop) => seen.push(["play-stop", stop]));
  slide.mount(renderer, "slide");
  slide.focus();
  expect(renderer.commands).toEqual([{ type: "slide", id: slide.id, action: { type: "focus" } }]);

  const selection = { id: "text-1", layer: "card" as const };
  const object = { type: "move" as const, layer: "card" as const, id: "text-1", x: 12, y: 18 };
  const imageRequest = { layer: "card" as const, x: 24, y: 30 };
  const editRequest = { layer: "card" as const, id: "button-1", kind: "button" as const };
  const edit = {
    layer: "card" as const,
    id: "text-1",
    text: "Hello",
    runs: [{ text: "Hello", bold: true }],
  };
  const paint = { layer: "card" as const, paint: "data:image/png;base64,AA==" };
  const playLink = { id: "button-1", layer: "background" as const };
  const playNavigation = { card: 2 };
  renderer.emit({ type: "slide-selection-change", id: slide.id, change: selection });
  renderer.emit({ type: "slide-object-change", id: slide.id, change: object });
  renderer.emit({ type: "slide-image-request", id: slide.id, request: imageRequest });
  renderer.emit({ type: "slide-object-edit-request", id: slide.id, request: editRequest });
  renderer.emit({ type: "slide-text-edit", id: slide.id, edit });
  renderer.emit({ type: "slide-paint-change", id: slide.id, change: paint });
  renderer.emit({ type: "slide-play-link", id: slide.id, link: playLink });
  renderer.emit({ type: "slide-play-navigation", id: slide.id, navigation: playNavigation });
  renderer.emit({ type: "slide-play-stop", id: slide.id, stop: {} });
  const response = renderer.emit({
    type: "slide-history",
    id: slide.id,
    action: { type: "undo" },
  });

  expect(seen).toEqual([
    ["selection", selection],
    ["object", object],
    ["image-request", imageRequest],
    ["edit-request", editRequest],
    ["text", edit],
    ["paint", paint],
    ["play-link", playLink],
    ["play-navigation", playNavigation],
    ["play-stop", {}],
    ["history", { type: "undo" }],
  ]);
  expect(response).toEqual({ type: "prevent-default" });
  expect(slide.snapshot().state.content.slide).toMatchObject({
    selectedId: "text-1",
    layer: "card",
    card: 0,
  });
});

test("Slide keeps presentation and PDF capabilities behind typed commands", async () => {
  const renderer = new RecordingRenderer();
  const slide = new Slide(document);
  slide.mount(renderer, "slide");
  renderer.commandResults.push({ type: "none" }, { type: "none" }, { type: "none" });
  renderer.commandResults.push({
    type: "slide",
    result: { type: "bytes-task", value: Promise.resolve(new Uint8Array([37, 80, 68, 70])) },
  });

  slide.startPresentation(document, 1).navigatePresentation(2).stopPresentation();
  const bytes = await slide.exportPdf(document);

  expect(bytes).toEqual(new Uint8Array([37, 80, 68, 70]));
  expect(renderer.commands.map((command) => command.action)).toEqual([
    { type: "start-presentation", document, card: 1 },
    { type: "navigate-presentation", card: 2 },
    { type: "stop-presentation" },
    { type: "export-pdf", document },
  ]);
});
