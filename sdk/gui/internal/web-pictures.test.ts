import { expect, test } from "bun:test";
import { widgetKernel } from "./widget-kernel-access.ts";
import { markdownDocument } from "../styled-document.ts";
import { isWebAddress } from "../../platform/web-address.ts";
import { heldPage, mentionsWebContent } from "./web-page.ts";
import { hasWebPictures } from "./web-pictures.ts";
import { Button } from "./widgets/button.ts";
import { Image } from "./widgets/image.ts";
import { MarkdownView } from "./widgets/markdown-view.ts";
import { VideoPlayer } from "./widgets/video-player.ts";
import { WebView } from "./widgets/web-view.ts";
import { setWidgetDesignMode, type Widget } from "./widgets/widget.ts";
import { recordingEnvironment } from "../test-environment.ts";

const WEB = "https://pictures.example/a.png";
const LOCAL = "data:image/png;base64,AAAA";
const content = (widget: Widget) => widgetKernel(widget).snapshot().state.content;
/** The addresses the pictures in a view load. */
const loads = (widget: Widget): string[] =>
  [widget, ...widget.childNodes.flatMap((it) => [it as Widget])].flatMap((it) =>
    it === widget
      ? it instanceof Image && content(it).imageSource
        ? [content(it).imageSource ?? ""]
        : []
      : loads(it),
  );
const pressIn = (bar: Widget) => {
  const button = bar.childNodes.at(-1);
  if (!(button instanceof Button)) throw new Error("the bar has no button");
  recordingEnvironment().environment.mount(bar);
  button.activate();
};

test("an address is on the web unless it is here or in itself", () => {
  for (const it of [
    WEB,
    "HTTP://a.example/x",
    "//a.example/x",
    "/\\a.example/x",
    "\\\\a.example\\x",
    " https:a.example/x",
    "ht\ntps://a.example/x",
    "ftp://a.example/x",
    // The path of ours that brings what is elsewhere, from wherever it is asked.
    "/media-proxy?url=x",
    "img/../media-proxy?url=x",
  ])
    expect([it, isWebAddress(it)]).toEqual([it, true]);
  for (const it of [LOCAL, "blob:https://yore.example/1", "img/a.png", "/img/a.png", "", "http://"])
    expect([it, isWebAddress(it)]).toEqual([it, false]);
});

test("a document's pictures are found wherever they are", () => {
  for (const it of [
    `![a](${WEB})`,
    `word ![a](${WEB}) word`,
    `# ![a](${WEB})`,
    `- one\n- ![a](${WEB})`,
    `> ![a](${WEB})`,
    `| a |\n|---|\n| ![a](${WEB}) |`,
    `[![a](${WEB})](https://example.com)`,
  ])
    expect([it, hasWebPictures(markdownDocument(it))]).toEqual([it, true]);
  expect(hasWebPictures(markdownDocument(`[a](${WEB}) ![b](${LOCAL})`))).toBe(false);
});

test("a view with a bar loads a picture from the web when it is asked to", () => {
  const view = new MarkdownView().markdown(`![a](${WEB})\n\n![b](${LOCAL})`);
  expect(loads(view)).toEqual([WEB, LOCAL]);
  const bar = view.pictureBar();
  expect(loads(view)).toEqual([LOCAL]);
  expect(bar.isVisible()).toBe(true);
  view.markdown(`![b](${LOCAL})`);
  expect(bar.isVisible()).toBe(false);
  view.markdown(`word ![a](${WEB})`);
  expect([loads(view), bar.isVisible()]).toEqual([[], true]);
  pressIn(bar);
  expect([loads(view), bar.isVisible()]).toEqual([[WEB], false]);
  view.markdown(`![c](${WEB}?c)`);
  expect(loads(view)).toEqual([`${WEB}?c`]);
});

test("a page's text is held by a policy read before anything else in it", () => {
  const page = `<!doctype html><link rel=preconnect href="${WEB}"><img src="${WEB}">`;
  const held = heldPage(page);
  expect(held).toStartWith(
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; default-src data: blob: 'unsafe-inline' ">`,
  );
  expect(held).not.toContain("<link");
  const ours = '<link rel="stylesheet" href="sdk/platform/fonts.css">';
  expect(heldPage(`<head>${ours}</head>`)).toEndWith(`<head>${ours}</head>`);
  expect(heldPage(`<META http-equiv=refresh content="0;${WEB}">`)).not.toContain("<META");
  for (const it of ["iframe srcdoc=x", "frame src=x", "OBJECT data=x", "embed src=x"])
    expect(heldPage(`<p><${it}>`)).not.toContain(`<${it}`);
  // A space that HTML does not know is text, so the page has begun with it.
  expect(heldPage("\u00a0<!doctype html>a")).toStartWith("<meta http-equiv=");
  expect(heldPage(" \n<!doctype html>a")).toStartWith(" \n<!doctype html><meta http-equiv=");
  // What only looks like the start of a page is part of it.
  expect(heldPage(`<!--><img src="${WEB}">-->`)).toStartWith("<meta http-equiv=");
  expect(mentionsWebContent(page)).toBe(true);
  expect(mentionsWebContent(`<style>p{background:url( "//a.example/x")}</style>`)).toBe(true);
  expect(mentionsWebContent(`<a href="${WEB}">a</a><img src="${LOCAL}">`)).toBe(false);

  const view = new WebView().sandbox({});
  const bar = view.pictureBar();
  view.document(page);
  expect([content(view).webDocument, bar.isVisible()]).toEqual([held, true]);
  pressIn(bar);
  expect([content(view).webDocument, bar.isVisible()]).toEqual([page, false]);
});

test("a yes covers the documents of the one they are from", () => {
  const view = new MarkdownView();
  const bar = view.pictureBar();
  const page = `![a](${WEB})`;
  const label = () => (bar.childNodes.at(-1) as Button).getText();
  view.documentFrom("ada", "Ada\n Lovelace").markdown(page);
  expect(label()).toBe("Show Pictures from Ada Lovelace");
  // The document shown stays whose it is until there is another.
  view.documentFrom("bob", "Ada Lovelace");
  pressIn(bar);
  expect([loads(view), bar.isVisible()]).toEqual([[WEB], false]);
  view.markdown(page);
  expect([loads(view), bar.isVisible()]).toEqual([[], true]);
  view.documentFrom("ada", "").markdown(page);
  expect(loads(view)).toEqual([WEB]);
  view.documentFrom("eve", "e".repeat(60)).markdown(page);
  expect([loads(view), label().length]).toEqual([[], "Show Pictures from ".length + 40]);

  const web = new WebView().sandbox({});
  const webBar = web.pictureBar();
  const html = `<img src="${WEB}">`;
  web.documentFrom("ada", "Ada").document(html);
  pressIn(webBar);
  expect(content(web).webDocument).toBe(html);
  web.documentFrom("bob", "Bob").document(html);
  expect([content(web).webDocument, webBar.isVisible()]).toEqual([heldPage(html), true]);
});

test("a designer loads nothing from the web, and says what is set", () => {
  const image = new Image(WEB);
  const film = new VideoPlayer().source(WEB);
  const page = new WebView().source(WEB);
  const local = new WebView().source("data:text/html,a");
  const text = new WebView().document(`<img src="${WEB}">`);
  const words = new MarkdownView().markdown(`![a](${WEB})`);
  for (const it of [image, film, page, local, text, words]) setWidgetDesignMode(it, true);
  expect([image.getSource(), film.getSource(), page.getSource()]).toEqual([WEB, WEB, WEB]);
  expect(content(image).imageSource).toBeUndefined();
  expect(content(film).mediaSource).toBeUndefined();
  expect(content(page).webSource).toBeUndefined();
  expect(content(local).webSource).toBeUndefined();
  expect(content(text).webDocument).toBe(heldPage(`<img src="${WEB}">`));
  expect(loads(words)).toEqual([]);
  image.source(LOCAL);
  expect(content(image).imageSource).toBe(LOCAL);
  setWidgetDesignMode(film, false);
  expect(content(film).mediaSource).toBe(WEB);
});
