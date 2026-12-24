import { expect, test } from "bun:test";
import { widgetKernel } from "./widget-kernel-access.ts";
import { REFUSED_PAGE } from "./refused-page.ts";
import { WebAccess, withWebAccess } from "./web-access.ts";
import { heldPage } from "./web-page.ts";
import { recordingEnvironment } from "../test-environment.ts";
import { Box } from "./widgets/box.ts";
import { Icon } from "./widgets/icon.ts";
import { Image } from "./widgets/image.ts";
import { VideoPlayer } from "./widgets/video-player.ts";
import { WebView } from "./widgets/web-view.ts";
import type { Widget } from "./widgets/widget.ts";

const WEB = "https://pictures.example/a.png";
const LOCAL = "data:image/png;base64,AAAA";
const shown = (widget: Widget) => widgetKernel(widget).snapshot().state;

/** A program the test answers for. */
function program(own = false) {
  const asked = { times: 0 };
  let settle: { yes(): void; no(): void } | null = null;
  const access = new WebAccess(
    () => {
      asked.times++;
      return new Promise<void>((resolve, reject) => {
        settle = {
          yes: resolve,
          no: () => {
            reject(new Error("no"));
          },
        };
      });
    },
    () => Promise.resolve(own),
  );
  const answer = async (it: "yes" | "no") => {
    settle?.[it]();
    await access.check().catch(() => {});
  };
  return {
    access,
    asked,
    answer,
    make: <T>(fn: () => T): T => withWebAccess(() => access, fn),
  };
}

test("what a program's widgets show from the web waits for one answer", async () => {
  const { make, asked, answer } = program();
  const [box, image, film, page, icon] = make(() => [
    new Box(),
    new Image(WEB),
    new VideoPlayer().source(WEB),
    new WebView().sandbox({}).source(WEB),
    new Icon({ fileImg: WEB }, { box: 16, icon: 16 }),
  ]);
  box.children([image, film, page, icon]).mask(WEB).cursorImage(WEB);
  expect(asked.times).toBe(0);
  recordingEnvironment().environment.mount(box);
  expect([shown(image).content.imageSource, image.getSource()]).toEqual([undefined, WEB]);
  expect(shown(film).content.mediaSource).toBeUndefined();
  expect(shown(page).content.webSource).toBeUndefined();
  expect(JSON.stringify(shown(icon).content.glyph)).not.toContain(WEB);
  expect(JSON.stringify(shown(box).paint)).not.toContain(WEB);
  image.source(`${WEB}?2`);
  expect([shown(image).content.imageSource, asked.times]).toEqual([undefined, 1]);
  image.source(LOCAL);
  expect(shown(image).content.imageSource).toBe(LOCAL);
  image.source(WEB);

  await answer("yes");
  expect(shown(image).content.imageSource).toBe(WEB);
  expect(shown(film).content.mediaSource).toBe(WEB);
  expect(shown(page).content.webSource).toBe(WEB);
  expect(JSON.stringify(shown(icon).content.glyph)).toContain(WEB);
  expect(shown(box).paint.maskImage).toBe(WEB);
  expect(asked.times).toBe(1);
});

test("after a no there is nothing from the web, and a page shows what is in it", async () => {
  const { make, answer } = program();
  const [image, page] = make(() => [new Image(WEB), new WebView().sandbox({})]);
  const html = `<p>Hello</p><img src="${WEB}">`;
  page.document(html);
  recordingEnvironment().environment.mount(new Box().children([image, page]));
  expect(shown(page).content.webDocument).toBeUndefined();
  await answer("no");
  expect(shown(image).content.imageSource).toBeUndefined();
  expect(shown(page).content.webDocument).toBe(heldPage(html));
});

test("a page with nothing from the web and no scripts is not asked about", () => {
  const { make, asked } = program();
  const page = make(() => new WebView().sandbox({}).document("<p>Hello</p>"));
  recordingEnvironment().environment.mount(page);
  expect([shown(page).content.webDocument, asked.times]).toEqual([heldPage("<p>Hello</p>"), 0]);
  // Scripts can go anywhere.
  page.sandbox({ scripts: true }).document("<script>1</script>");
  expect([shown(page).content.webDocument, asked.times]).toEqual([undefined, 1]);
});

test.each([
  "https://pages.example/",
  "data:text/html,<p>Hello</p>",
  "blob:https://yore.example/6f1e",
  "file:///page.html",
  "about:srcdoc",
  "javascript:1",
  "/page.html",
  "",
])("a page by its address waits, wherever it is: %p", async (address) => {
  const { make, asked, answer } = program();
  const page = make(() => new WebView().source(address));
  recordingEnvironment().environment.mount(page);
  const sent = () => {
    const { webSource, webDocument } = shown(page).content;
    return [webSource, webDocument];
  };
  expect([sent(), asked.times]).toEqual([[undefined, undefined], 1]);
  await answer("no");
  expect([sent(), page.getSource()]).toEqual([[undefined, REFUSED_PAGE], address]);
  page.source(null);
  expect(sent()).toEqual([undefined, undefined]);
  page.source(address);
  expect(sent()).toEqual([undefined, REFUSED_PAGE]);
  await answer("yes");
  expect(sent()).toEqual([address, undefined]);
});

test("a page that is shown while its program may not use the network leads nowhere", async () => {
  const { make, answer } = program();
  const html =
    '<a href="x">one</a><AREA\nhref="x"><svg><a xlink:href="x">two</a></svg>' +
    '<form action="x"></form><iframe srcdoc="<a href=x>"></iframe>' +
    '<meta http-equiv="refresh" content="0;x"><abbr>three</abbr>' +
    '<math><mi href="x">four</mi></math><p><template ShadowRootMode="open"><template shadowroot=open></template></template></p>';
  const page = make(() => new WebView().sandbox({ sameOrigin: true }).document(html));
  recordingEnvironment().environment.mount(page);
  await answer("no");
  const sent = () => shown(page).content.webDocument ?? "";
  // The desktop hears of these links.
  expect(sent()).toContain('<a href="x">one</a>');
  expect(sent()).toContain("form-action 'none'");
  expect(sent()).not.toMatch(/shadowroot/i);
  expect(shown(page).content.webHeld).toBe(true);
  expect(sent()).not.toMatch(/<(?:iframe|meta http-equiv="refresh)/);
  // Of these it does not.
  page.sandbox({ forms: true });
  expect(sent()).toContain('<span href="x">one</span>');
  expect(sent()).not.toMatch(/<(?:a|area|math)[\s>]/i);
  expect(sent()).toContain("<abbr>three</abbr>");
});

test("a page of the user's own program is shown whole, with nothing asked", async () => {
  const { make, asked } = program(true);
  const html = '<base target="_blank"><p>Hello</p>';
  const page = make(() => new WebView().sandbox({}).document(html));
  recordingEnvironment().environment.mount(page);
  await Promise.resolve();
  await Promise.resolve();
  expect([shown(page).content.webDocument, asked.times]).toEqual([html, 0]);
});

test("a widget put in a program's is the program's, and the desktop's are nobody's", () => {
  const { make, asked } = program();
  const ours = new Image(WEB);
  recordingEnvironment().environment.mount(new Box().child(ours));
  expect(shown(ours).content.imageSource).toBe(WEB);
  const image = new Image(WEB);
  const box = make(() => new Box());
  box.child(new Box().child(image));
  expect([shown(image).content.imageSource, asked.times]).toEqual([undefined, 1]);
});
