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

test("Slide copies its document and exposes player state", () => {
  const slide = new Slide(document).activeCard(2).mode("present");
  expect(slide.snapshot().state.content.slide).toMatchObject({
    document,
    card: 0,
    mode: "present",
  });
  document.width = 320;
  expect(slide.snapshot().state.content.slide?.document.width).toBe(640);
});

test("Slide routes play events as values", () => {
  const renderer = new RecordingRenderer();
  const seen: unknown[] = [];
  const slide = new Slide()
    .onPlayLink((link) => seen.push(["play-link", link]))
    .onPlayNavigation((navigation) => seen.push(["play-navigation", navigation]))
    .onPlayStop((stop) => seen.push(["play-stop", stop]));
  const mounted = slide.mount(renderer, "test");
  const playLink = { id: "button-1", layer: "background" as const };
  renderer.emit({ type: "slide-play-link", id: slide.id, link: playLink });
  renderer.emit({ type: "slide-play-navigation", id: slide.id, navigation: { card: 1 } });
  renderer.emit({ type: "slide-play-stop", id: slide.id, stop: {} });
  expect(seen).toEqual([
    ["play-link", playLink],
    ["play-navigation", { card: 1 }],
    ["play-stop", {}],
  ]);
  mounted.dispose();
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
