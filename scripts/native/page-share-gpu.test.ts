import { z } from "zod";
import { required } from "../../sdk/std/testing/required.ts";
// YoreLink between a native Page and a browser Page, over the real YoreNet:
// Trystero signalling through public Nostr relays, WebRTC data channels on
// libdatachannel natively (sdk/platform/native/rtc) and Chromium's own in the
// browser. The native Page hosts from its title menu; the link it copies opens
// a browser Page as the peer; edits travel both ways. Then the roles swap: the
// browser hosts and the native desktop joins through the same link.
//
// Needs, besides the GPU journey's variables (page-journey.ts):
//   YORE_RTC_LIBRARY   libyore-rtc.dylib (scripts/native/build-rtc.mjs)
//   YORE_SHARE_BROWSER an agent-browser session on a dev server's desktop
//                      (`bunx agent-browser --session <s> open "http://localhost:<port>/?user=Browser&saver=0&welcome=0"`)
// and Internet access to the relays and STUN servers.
import { expect, test } from "bun:test";
import { $ } from "bun";
import { TEXT_INPUT, startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const browser = process.env.YORE_SHARE_BROWSER;
const gpu =
  library && process.env.YORE_SKIA_GPU_TESTS === "1" && process.env.YORE_RTC_LIBRARY && browser
    ? test
    : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;

/** Runs an expression in the browser desktop and returns its JSON value. */
function inBrowser(expression: string): Promise<unknown>;
function inBrowser<T>(expression: string, schema: z.ZodType<T>): Promise<T>;
async function inBrowser(expression: string, schema?: z.ZodType): Promise<unknown> {
  const out =
    await $`bunx agent-browser --session ${required(browser, "scripts/native/page-share-gpu.test.ts:28")} eval ${`(async () => JSON.stringify(await (async () => { ${expression} })()))()`}`.text();
  const line = required(out.trim().split("\n").pop(), "scripts/native/page-share-gpu.test.ts:29");
  const serialized = z.string().parse(JSON.parse(line));
  const value: unknown = JSON.parse(serialized);
  return schema ? schema.parse(value) : value;
}

/** Presses the browser desktop's element showing `text`, with real input. */
async function pressInBrowser(text: string): Promise<void> {
  const point = await inBrowser(
    `return (await import('/docs/repros/page-editing.mjs')).textPoint(${JSON.stringify(text)});`,
    z.object({ x: z.number(), y: z.number() }).nullable(),
  );
  if (!point) throw new Error(`Nothing in the browser shows ${text}`);
  await $`bunx agent-browser --session ${required(browser, "scripts/native/page-share-gpu.test.ts:39")} mouse move ${Math.round(point.x)} ${Math.round(point.y)}`.quiet();
  await $`bunx agent-browser --session ${required(browser, "scripts/native/page-share-gpu.test.ts:40")} mouse down`.quiet();
  await $`bunx agent-browser --session ${required(browser, "scripts/native/page-share-gpu.test.ts:41")} mouse up`.quiet();
}

/** The browser's page window entry, as page-editing.mjs finds it. */
const BROWSER_ENTRY = (which: "host" | "peer") => `
  const { appWindows } = await import('/sdk/system/apps.ts');
  const { getWindowInstance } = await import('/sdk/system/windows/internal/window-instance.ts');
  const { pageWindowInstanceKey } = await import('/apps/page/driver.ts');
  const entry = appWindows('page').map((w) => getWindowInstance(w, pageWindowInstanceKey)).find((e) => e && e.isPeer === ${String(which === "peer")});`;

gpu(
  "a native Page hosts and a browser Page joins over YoreNet; edits go both ways",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-share-gpu.test.ts:54"),
      "page-share-gpu",
    );
    if (process.env.YORE_SHARE_TRACE === "1")
      (await import("../../sdk/platform/storage.ts")).writeLocalStorage("yore.yorelink.debug", "1");
    const { read, settle, capture, mouse, until, find } = j;
    const click = async (rect: { left: number; top: number; width: number; height: number }) => {
      const x = rect.left + rect.width / 2,
        y = rect.top + rect.height / 2;
      for (const type of [0x400, 0x401, 0x402] as const) mouse(type, x, y);
      await settle();
    };
    try {
      await j.openPage("/Home/Documents/Shared.page", "<p>Written natively.</p>");
      // A point on the line right of where the share dialog will open: a
      // click there puts the caret at the end of the line.
      const line = await j.pointAt(0);
      const box = required(
        j.editor().tree.rect(j.editor().id),
        "scripts/native/page-share-gpu.test.ts:69",
      );
      const at = { x: box.left + 330, y: line.y };

      // Host from the title menu, as a user does.
      const title = find((content) => content.windowTitleLabel !== undefined);
      if (!title?.rect) throw new Error("No document title");
      await click(title.rect);
      await until("the document menu", () => !!find((content) => content.text === "YoreLink…"));
      await click(
        required(
          required(
            find((content) => content.text === "YoreLink…"),
            "scripts/native/page-share-gpu.test.ts:77",
          ).rect,
          "scripts/native/page-share-gpu.test.ts:77",
        ),
      );
      await until(
        "the share dialog",
        () => !!find((content) => content.text === "Copy link"),
        60_000,
      );
      await capture(shots, "page-share-host-dialog");
      await click(
        required(
          required(
            find((content) => content.text === "Copy link"),
            "scripts/native/page-share-gpu.test.ts:84",
          ).rect,
          "scripts/native/page-share-gpu.test.ts:84",
        ),
      );
      let link = "";
      await until("the link on the pasteboard", () => {
        link = j.desktop.renderer.window.readClipboardText() ?? "";
        return link.includes("page%3Ajoin") || link.startsWith("page:join");
      });
      const inner = link.startsWith("page:")
        ? link
        : decodeURIComponent(link.slice(link.indexOf("#link=") + 6));
      expect(inner).toMatch(/^page:join\?s=/);

      // The browser joins through the same link and receives the document.
      await inBrowser(
        `const { dispatchUrl } = await import('/sdk/system/urls.ts'); void dispatchUrl(${JSON.stringify(inner)}); return true;`,
      );
      // A link asks before it joins.
      await Bun.sleep(1500);
      await pressInBrowser("Join");
      const browserHtml = () =>
        inBrowser(
          `
          const { getAllInstanceWindows } = await import('/sdk/system/windows/mount.ts');
          const { appWindows } = await import('/sdk/system/apps.ts');
          const { getWindowInstance } = await import('/sdk/system/windows/internal/window-instance.ts');
          const { pageWindowInstanceKey } = await import('/apps/page/driver.ts');
          const entry = appWindows('page').map((w) => getWindowInstance(w, pageWindowInstanceKey)).find((e) => e?.isPeer);
          return entry?.surface ? await entry.surface.checkpointHtml() : null;`,
          z.string().nullable(),
        );
      let seen: string | null = null;
      const deadline = performance.now() + 90_000;
      while (performance.now() < deadline) {
        seen = await browserHtml();
        if (seen?.includes("Written natively")) break;
        await Bun.sleep(500);
      }
      expect(seen).toBe("<p>Written natively.</p>");
      await capture(shots, "page-share-host-connected");

      // A native edit reaches the browser. A click puts the caret in the
      // editor (the share dialog had the focus).
      for (const type of [0x400, 0x401, 0x402] as const) mouse(type, at.x, at.y);
      await settle();
      j.focusWindow();
      await until("the caret in the editor", () => {
        try {
          return !!j.desktop.renderer.host.renderer.editingTarget()?.caret;
        } catch {
          return false;
        }
      });
      j.text(TEXT_INPUT, " And typed.");
      await settle();
      await capture(shots, "page-share-host-typed");
      expect(read("read-html")).toBe("<p>Written natively. And typed.</p>");
      const typed = performance.now() + 30_000;
      while (performance.now() < typed && !(seen = await browserHtml())?.includes("typed"))
        await Bun.sleep(300);
      expect(seen).toBe("<p>Written natively. And typed.</p>");

      // A browser edit reaches the native Page.
      await inBrowser(`
        const { appWindows } = await import('/sdk/system/apps.ts');
        const { getWindowInstance } = await import('/sdk/system/windows/internal/window-instance.ts');
        const { pageWindowInstanceKey } = await import('/apps/page/driver.ts');
        const entry = appWindows('page').map((w) => getWindowInstance(w, pageWindowInstanceKey)).find((e) => e?.isPeer);
        // The end of the paragraph's text (length() counts its boundary).
        const length = entry.surface.length() - 1;
        entry.win.activate();
        entry.surface.focus();
        entry.surface.select({ from: length, to: length });
        return true;`);
      await $`bunx agent-browser --session ${required(browser, "scripts/native/page-share-gpu.test.ts:150")} keyboard type ${" Then the browser."}`.quiet();
      // The keys landed in the browser's editor before we look for them here.
      expect(await browserHtml()).toBe("<p>Written natively. And typed. Then the browser.</p>");
      await until(
        "the browser's edit",
        () => read("read-html").includes("Then the browser."),
        30_000,
      );
      expect(read("read-html")).toBe("<p>Written natively. And typed. Then the browser.</p>");
      await capture(shots, "page-share-host-edited");
      if (shots)
        await $`bunx agent-browser --session ${required(browser, "scripts/native/page-share-gpu.test.ts:161")} screenshot ${shots}/page-share-browser-peer.png`.quiet();
    } finally {
      await inBrowser(
        `const { killApp } = await import('/sdk/system/apps.ts'); killApp('page'); return true;`,
      ).catch(() => {});
      await j.dispose();
    }
  },
  300_000,
);

gpu(
  "a browser Page hosts and a native Page joins over YoreNet; edits go both ways",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-share-gpu.test.ts:175"),
      "page-share-peer-gpu",
    );
    if (process.env.YORE_SHARE_TRACE === "1")
      (await import("../../sdk/platform/storage.ts")).writeLocalStorage("yore.yorelink.debug", "1");
    const { read, settle, capture, mouse, until, find } = j;
    try {
      // The browser hosts from its title menu and copies the link.
      await $`bunx agent-browser --session ${required(browser, "scripts/native/page-share-gpu.test.ts:181")} reload`.quiet();
      await Bun.sleep(5000);
      await inBrowser(`
        const files = await import('/sdk/system/files.ts');
        await files.write('/Home/Documents/Hosted.page', { type: 'page', creator: 'page', body: '<p>Written in the browser.</p>' });
        await (await import('/scripts/e2e/agent-open.ts')).agentOpen({ file: '/Home/Documents/Hosted.page' });
        return true;`);
      await Bun.sleep(1500);
      await pressInBrowser("▾");
      await Bun.sleep(300);
      await pressInBrowser("YoreLink…");
      const shown = performance.now() + 60_000;
      while (
        performance.now() < shown &&
        !(await inBrowser(
          `return !!(await import('/docs/repros/page-editing.mjs')).textPoint('Copy link');`,
        ))
      )
        await Bun.sleep(300);
      await pressInBrowser("Copy link");
      const link = await inBrowser(
        `return (await import('/sdk/system/clipboard.ts')).getClipboardText();`,
        z.string(),
      );
      const inner = link.startsWith("page:")
        ? link
        : decodeURIComponent(link.slice(link.indexOf("#link=") + 6));
      expect(inner).toMatch(/^page:join\?s=/);

      // The native desktop opens the link: a peer Page receives the document.
      const { dispatchUrl } = await import("../../sdk/system/urls.ts");
      const joined = dispatchUrl(inner);
      // A link asks before it joins.
      await until("the question", () => !!find((content) => content.text === "Join"));
      const join = find((content) => content.text === "Join")?.rect;
      if (!join) throw new Error("No Join button");
      for (const type of [0x400, 0x401, 0x402] as const)
        mouse(type, join.left + join.width / 2, join.top + join.height / 2);
      await joined;
      await until(
        "the host's document",
        () => {
          try {
            return read("read-html") === "<p>Written in the browser.</p>";
          } catch {
            return false;
          }
        },
        90_000,
      );
      // Writable once the host is verified (read only until then).
      const { appWindows } = await import("../../sdk/system/apps.ts");
      const { getWindowInstance } =
        await import("../../sdk/system/windows/internal/window-instance.ts");
      const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
      const peer = () =>
        appWindows("page")
          .map((w) => getWindowInstance(w, pageWindowInstanceKey))
          .find((entry) => entry?.isPeer);
      await until("the peer to be writable", () => !!peer()?.surface?.isEditable(), 30_000);
      await capture(shots, "page-share-peer-connected");

      // The native peer types; the browser host sees it. A click right of
      // the first line puts the caret at its end.
      const box = required(
        j.editor().tree.rect(j.editor().id),
        "scripts/native/page-share-gpu.test.ts:237",
      );
      for (const type of [0x400, 0x401, 0x402] as const)
        mouse(type, box.left + box.width - 40, box.top + 25);
      await settle();
      j.focusWindow();
      j.text(TEXT_INPUT, " Joined natively.");
      await settle();
      expect(read("read-html")).toBe("<p>Written in the browser. Joined natively.</p>");
      const hostHtml = () =>
        inBrowser(
          `${BROWSER_ENTRY("host")} return entry?.surface ? await entry.surface.checkpointHtml() : null;`,
          z.string().nullable(),
        );
      let seen: string | null = null;
      const typed = performance.now() + 30_000;
      while (performance.now() < typed && !(seen = await hostHtml())?.includes("natively."))
        await Bun.sleep(300);
      expect(seen).toBe("<p>Written in the browser. Joined natively.</p>");

      // The browser host types; the native peer sees it.
      await inBrowser(`${BROWSER_ENTRY("host")}
        const end = entry.surface.length() - 1;
        entry.win.activate();
        entry.surface.focus();
        entry.surface.select({ from: end, to: end });
        return true;`);
      await $`bunx agent-browser --session ${required(browser, "scripts/native/page-share-gpu.test.ts:262")} keyboard type ${" Hosted reply."}`.quiet();
      expect(await hostHtml()).toBe(
        "<p>Written in the browser. Joined natively. Hosted reply.</p>",
      );
      await until("the host's reply", () => read("read-html").includes("Hosted reply."), 30_000);
      expect(read("read-html")).toBe(
        "<p>Written in the browser. Joined natively. Hosted reply.</p>",
      );
      await capture(shots, "page-share-peer-edited");
      if (shots)
        await $`bunx agent-browser --session ${required(browser, "scripts/native/page-share-gpu.test.ts:272")} screenshot ${shots}/page-share-browser-host.png`.quiet();
    } finally {
      await inBrowser(
        `const { killApp } = await import('/sdk/system/apps.ts'); killApp('page'); return true;`,
      ).catch(() => {});
      await j.dispose();
    }
  },
  300_000,
);
