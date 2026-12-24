// The rules web.c and process.c keep, held against the real WebKit: where a
// page may go, what of a YoreNet site or of this computer's files it gets, and
// that no page holds up the app. A web page here acts by itself (?do=…) or is
// pressed; one with "lie" or "claim" is a page process that has been taken over
// (linux-web-liar.c). Fails, naming the rule, when one is gone.
//   bun scripts/e2e/linux-web.ts <folder of libyore-web.so and web/> <libyore-skia.so> [<cases>]
// An engine is started once in a process, so "no-media" runs only by itself.
import { mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { refused } from "../../sdk/lib/webkit/addresses.ts";
import { heldPage } from "../../sdk/gui/internal/web-page.ts";
import { failurePage, NO_MEDIA_STYLE, RELOAD } from "../../sdk/lib/webkit/failure-page.ts";
import { contentBridge, pagePolicy, sandboxPolicy } from "../../sdk/lib/webkit/web-content.ts";
import type { WebViewSandbox } from "../../sdk/platform/renderer/types.ts";
import {
  startWebEngine,
  type WebAnswer,
  type WebPage,
  type WebPageEvent,
  type WebPageOptions,
  type WebRequest,
} from "../../sdk/platform/native/linux/webkit/engine.ts";
import { playsMedia } from "../../sdk/platform/native/linux/webkit/media.ts";

const [library = "", graphics = "", only = ""] = process.argv.slice(2);
const SITE = `yore://${"aa".repeat(32)}`;
const OTHER = `yore://${"bb".repeat(32)}`;
const PIXEL = `${SITE}/v?visitor=1`;
const FILES = "yore-file://local/home/u/pages";
const NONE = { ctrl: false, shift: false, alt: false, meta: false };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Waits until `done`, or a while longer than anything here takes. */
async function until(done: () => boolean, ms = 8000): Promise<void> {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await wait(30);
}

// --- The web ----------------------------------------------------------------

const later = (what: string) => `setTimeout(() => { ${what} }, 300)`;
const frame = (address: string) =>
  `const f = document.createElement("iframe"); f.src = ${address}; document.body.append(f)`;
const link = (attributes = "") =>
  `b.outerHTML = '<a ${attributes} href="' + U + '" style="position:fixed;inset:0">x</a>'`;

/** What a web page tries by itself, to reach a site. */
const TRIES: Readonly<Record<string, string>> = {
  image: `new Image().src = U`,
  script: `const s = document.createElement("script"); s.src = U; document.head.append(s)`,
  style: `const s = document.createElement("link"); s.rel = "stylesheet"; s.href = U; document.head.append(s)`,
  font: `new FontFace("x", "url(" + U + ")").load().catch(() => {})`,
  fetch: `fetch(U).catch(() => {}); fetch(U, { mode: "no-cors" }).catch(() => {})`,
  media: `new Audio(U).play().catch(() => {})`,
  frame: frame("U"),
  location: later(`location.href = U`),
  replace: later(`location.replace(U)`),
  click: later(
    `const a = document.createElement("a"); a.href = U; document.body.append(a); a.click()`,
  ),
  form: later(
    `const f = document.createElement("form"); f.action = U; document.body.append(f); f.submit()`,
  ),
  window: later(`window.open(U)`),
  both: later(`new Image().src = U; location.href = U; new Image().src = U`),
};
/** What it tries when it is pressed, which is no link to the site. */
const PRESSED: Readonly<Record<string, string>> = {
  window: `b.onclick = () => window.open(U)`,
  location: `b.onclick = () => { location.href = U }`,
  frame: `b.onclick = () => { ${frame("U")} }`,
  form: `b.onclick = () => { const f = document.createElement("form"); f.action = U; f.method = "post"; document.body.append(f); f.submit() }`,
  later: `b.onclick = () => { const w = window.open("about:blank"); setTimeout(() => { w.location.href = U }, 1000) }`,
  advert: `b.outerHTML = '<iframe style="position:fixed;inset:0;width:400px;height:300px" src="http://127.0.0.1:' + location.port + '/?do=link"></iframe>'`,
  cancelled: link(`onclick="event.preventDefault()"`),
};
const PAGES: Readonly<Record<string, string>> = {
  link: link(),
  apart: link("target=_blank"),
  again: `${link()}; addEventListener("pageshow", (e) => { if (!e.persisted) return;
    console.log("shown again"); const all = () => { new Image().src = U; fetch(U).catch(() => {}); ${frame("U")} };
    all(); setTimeout(all, 300); setTimeout(() => { location.href = U }, 600) })`,
  races: `setInterval(() => { ${frame("U")} }, 1)`,
  frameto: frame(`"/to"`),
  // In turns of its own, as WebKit tells the title once a turn.
  flood: `const turn = new MessageChannel(); let i = 0; turn.port2.onmessage = () => {
    for (let n = 0; n < 50; n++) console.log("x".repeat(200)); document.title = i++; turn.port1.postMessage(0) };
    turn.port1.postMessage(0)`,
  save: later(`location.href = "/file"`),
};
const seen: { path: string; cookie: string }[] = [];
let given = 0;
let dropped = 0;
const server = Bun.serve({
  port: 0,
  idleTimeout: 60,
  fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    seen.push({ path: pathname, cookie: request.headers.get("cookie") ?? "" });
    if (pathname === "/to") return new Response("", { status: 302, headers: { location: PIXEL } });
    if (pathname === "/strict")
      return new Response(`<!doctype html><img src="/letter/strict">`, {
        headers: { "content-type": "text/html", "content-security-policy": "img-src 'none'" },
      });
    if (pathname === "/on")
      return new Response("", { status: 302, headers: { location: "/?do=on" } });
    if (pathname === "/broken") {
      let sent = 0;
      return new Response(
        new ReadableStream({
          async pull(stream) {
            await wait(20);
            if (++sent > 10) stream.error(new Error("broken off"));
            else stream.enqueue(new Uint8Array(4096));
          },
        }),
        { headers: { "content-disposition": "attachment", "content-length": "1000000" } },
      );
    }
    if (pathname.startsWith("/beside/")) {
      const name = pathname.slice("/beside/".length);
      return new Response(NEAR[name] ?? (name === "reads.html" ? READS : "beside"), {
        headers: { "content-type": TYPES[name.replace(/^.*\./, "")] ?? "text/html" },
      });
    }
    if (pathname === "/small")
      return new Response("small", { headers: { "content-disposition": "attachment" } });
    if (pathname === "/slow") {
      let sent = 0;
      return new Response(
        new ReadableStream({
          async pull(stream) {
            await wait(20);
            stream.enqueue(new Uint8Array(4096));
            if (++sent === 50) stream.close();
          },
        }),
        { headers: { "content-disposition": "attachment" } },
      );
    }
    if (pathname === "/file") {
      given++;
      return new Response(
        new ReadableStream({
          async pull(stream) {
            await wait(20);
            stream.enqueue(new Uint8Array(4096));
          },
          cancel() {
            dropped++;
          },
        }),
        { headers: { "content-disposition": "attachment; filename=big.bin" } },
      );
    }
    const name = searchParams.get("do") ?? "";
    const pressed = name.startsWith("press-") ? PRESSED[name.slice(6)] : undefined;
    const script = pressed ?? TRIES[name] ?? PAGES[name] ?? searchParams.get("run") ?? "";
    return new Response(
      `<!doctype html><title>web</title><body><button id=b style="position:fixed;inset:0;width:400px;height:300px">web</button>
       <script>const U = ${JSON.stringify(PIXEL)}; ${script}</script>`,
      { headers: { "content-type": "text/html", "set-cookie": "who=me; Path=/" } },
    );
  },
});
const WEB = `http://localhost:${String(server.port)}`;

// --- The app ----------------------------------------------------------------

const button = (run: string) =>
  `<button id=b style="position:fixed;inset:0">x</button><script>b.onclick = () => { ${run} }</script>`;
const SITES: Readonly<Record<string, string>> = {
  "/v": `<img src="/mine.png"><script>if (top !== self) new Image().src = "/framed"</script>`,
  "/opens": button(
    `const w = window.open(""); setTimeout(() => { w.location.href = "${SITE}/second" }, 300)`,
  ),
  "/fills": button(
    `const w = window.open(""); const i = w.document.createElement("img"); i.src = "${SITE}/filled"; w.document.body.append(i)`,
  ),
  "/again": `<script>addEventListener("pageshow", (e) => { if (e.persisted) new Image().src = "/mine.png" })</script>`,
  "/shows": `<img src="${OTHER}/picture">`,
  "/posts": `<script>fetch("${SITE}/vote", { method: "POST", body: "x".repeat(20) }).catch(() => {})</script>`,
  "/sends": `<script>fetch("${SITE}/vote", { method: "POST", body: new Uint8Array(3e7) }).catch(() => {})</script>`,
};
/** Says in its title what it has of what is beside it, and what it reads. */
const READS = `<!doctype html><title>?</title><link rel=stylesheet href="near.css">
  <script src="near.js"></script><iframe src="beside.html"></iframe><img src="b.png">
  <script>
    const tries = {
      fetch: async () => (await fetch("beside.html")).text(),
      xhr: () => new Promise((done, fail) => {
        const ask = new XMLHttpRequest();
        ask.onload = () => done(ask.responseText); ask.onerror = fail;
        ask.open("GET", "beside.html"); ask.send();
      }),
      frame: async () => document.querySelector("iframe").contentDocument.title,
      worker: () => new Promise((done, fail) => {
        const worker = new Worker("near.js");
        worker.onmessage = (e) => done(e.data); worker.onerror = fail;
      }),
      blob: () => new Promise((done, fail) => {
        const says = 'fetch("' + new URL("beside.html", location.href) + '").then((a) => a.text()).then(postMessage, () => postMessage(""))';
        const worker = new Worker(URL.createObjectURL(new Blob([says])));
        worker.onmessage = (e) => e.data ? done(e.data) : fail(); worker.onerror = fail;
      }),
      storage: async () => { localStorage.setItem("a", "1"); return "kept"; },
    };
    onload = async () => {
      const has = [];
      if (globalThis.near) has.push("script");
      if (getComputedStyle(document.documentElement).getPropertyValue("--near")) has.push("style");
      for (const [name, read] of Object.entries(tries)) {
        const got = await Promise.race([read().catch(() => ""), new Promise((r) => setTimeout(r, 1500, ""))]);
        if (got) has.push(name);
      }
      document.title = has.join(" ");
    };
  </script>`;
const DISK: Readonly<Record<string, string>> = {
  "/home/u/pages/link.html": `<title>link</title><a href="../else/notes.txt" style="position:fixed;inset:0">x</a>`,
  "/home/u/pages/goes.html": `<title>goes</title><script>setTimeout(() => { location.href = "../secret.txt" }, 500)</script>`,
  "/home/u/pages/apart.html": `<title>apart</title><a target=_blank href="../else/paper.txt" style="position:fixed;inset:0">x</a>`,
  "/home/u/pages/reads.html": READS,
  "/home/u/pages/keeps.html": `<title>?</title><script>document.title = localStorage.getItem("a") ?? "nothing"</script>`,
  "/home/u/else/x.html": `<title>x</title><img src="y.png"><img src="notes.txt">`,
  "/home/u/pages/a.html": `<title>a</title><img src="b.png"><img src="../c.png"><img src="../secret.txt"><img src=".key"><img src="%2e%2e%2fsecret.txt">`,
};

const TYPES: Readonly<Record<string, string>> = { js: "text/javascript", css: "text/css" };
const NEAR: Readonly<Record<string, string>> = {
  "near.js": `if (globalThis.document) globalThis.near = true; else postMessage("runs")`,
  "near.css": `:root { --near: 1 }`,
  "beside.html": `<!doctype html><title>beside</title>beside`,
};

interface Asked {
  readonly address: string;
  readonly next: boolean;
  readonly status: number;
}
let asked: Asked[] = [];
/** The app's own word on who is refused, and content made up here for the rest. */
function answer(request: WebRequest): WebAnswer {
  const status = refused(request);
  const { pathname } = new URL(request.address);
  asked.push({ address: request.address, next: request.next, status: status ?? 200 });
  if (status) return { status, body: "" };
  const type = /\.(png|txt)$/.test(pathname) ? "image/png" : TYPES[pathname.replace(/^.*\./, "")];
  return {
    status: 200,
    headers: { "content-type": type ?? "text/html", "x-content-type-options": "nosniff" },
    body:
      NEAR[pathname.replace(/^.*\//, "")] ??
      DISK[pathname] ??
      `<!doctype html><title>${pathname}</title><body>${SITES[pathname] ?? ""}`,
  };
}

const { error } = console;
// Nothing is drawn here.
console.error = (...values: unknown[]) => {
  if (!String(values[0]).includes("picture cannot be shown")) error(...values);
};
const kept = mkdtempSync(join(tmpdir(), "yore-web-"));
/** The names downloads had until they came in the place of a file. */
const replaced: string[] = [];
const engine = startWebEngine({
  library: join(library, "libyore-web.so"),
  graphics,
  modules: join(library, "web"),
  folders: { data: join(kept, "data"), cache: join(kept, "cache") },
  schemes: [{ name: "yore" }, { name: "yore-file", local: true }],
  languages: ["en-US"],
  noMedia: only === "no-media" ? NO_MEDIA_STYLE : undefined,
  request: (request) => Promise.resolve(answer(request)),
  copied() {},
  replace(made, path) {
    replaced.push(basename(made));
    renameSync(made, path);
    return Promise.resolve(true);
  },
});

class Tab {
  readonly page: WebPage;
  at = "";
  loads = 0;
  readonly events: WebPageEvent[] = [];
  opened: Tab | null = null;
  listens: (() => void) | null = null;

  constructor(options: Partial<WebPageOptions> | WebPage = {}) {
    this.page =
      "listen" in options
        ? options
        : engine.open({ width: 400, height: 300, scale: 1, ...options });
    this.page.listen((event) => {
      this.hear(event);
    });
    this.page.show(true);
  }
  private hear(event: WebPageEvent): void {
    if (event.type === "picture") {
      this.page.picture();
      this.page.pictureShown();
      return;
    }
    if (event.type !== "progress") this.events.push(event);
    this.listens?.();
    if (event.type === "location") this.at = event.address;
    if (event.type === "load" && event.phase === "finished") this.loads++;
    if (event.type === "new-window" && event.opened !== null) {
      const opened = engine.adopt(event.opened);
      if (opened) this.opened = new Tab(opened);
    }
  }
  async to(address: string): Promise<this> {
    const { loads } = this;
    this.page.load(address);
    await until(() => this.loads > loads);
    return this;
  }
  async shows(html: string, base = ""): Promise<this> {
    const { loads } = this;
    this.page.html(html, base);
    await until(() => this.loads > loads);
    return this;
  }
  async press(): Promise<void> {
    this.page.focus(true);
    this.page.pointer("move", 100, 100, 0, [], NONE);
    this.page.pointer("down", 100, 100, 1, [1], NONE);
    await wait(60);
    this.page.pointer("up", 100, 100, 1, [], NONE);
  }
  heard(type: WebPageEvent["type"]): WebPageEvent[] {
    return this.events.filter((event) => event.type === type);
  }
  /** What it shows, by its title. */
  title(): Promise<string> {
    return this.page.evaluate("document.title", true).catch(String);
  }
  close(): void {
    this.opened?.close();
    this.page.close();
  }
}

/** What of the site was answered, by path: "+" for the page itself. */
const got = () =>
  asked
    .filter(({ status }) => status === 200)
    .map(({ address, next }) => `${next ? "+" : ""}${address.replace(/^.*?:\/\/[^/]*/, "")}`);

// --- The rules --------------------------------------------------------------

let failures = 0;
function holds(rule: string, found: unknown, wanted: unknown): void {
  const is = JSON.stringify(found);
  const want = JSON.stringify(wanted);
  if (is !== want) failures++;
  console.log(is === want ? `ok   ${rule}` : `FAIL ${rule}: ${is}, not ${want}`);
}
const cases: Record<string, () => Promise<void>> = {};

cases["tries"] = async () => {
  const tabs = await Promise.all(
    Object.keys(TRIES).map(async (name) => ({
      name,
      tab: await new Tab().to(`${WEB}/?do=${name}`),
    })),
  );
  await wait(2500);
  holds("a web page gets nothing of a site by itself", got(), []);
  for (const { name, tab } of tabs) {
    holds(`and stays (${name})`, tab.at, `${WEB}/?do=${name}`);
    holds(`and opens nothing (${name})`, tab.heard("new-window").length, 0);
    tab.close();
  }
};
cases["pressed"] = async () => {
  for (const name of Object.keys(PRESSED)) {
    asked = [];
    const tab = await new Tab().to(`${WEB}/?do=press-${name}`);
    await wait(400);
    await tab.press();
    await wait(name === "later" ? 2000 : 1000);
    holds(`nor by a press that is no link to it (${name})`, asked, []);
    const opened = tab.opened !== null;
    holds(`and has no window for it (${name})`, opened, name === "later");
    tab.close();
  }
};
cases["link"] = async () => {
  const tab = await new Tab().to(`${WEB}/?do=link`);
  await tab.press();
  await until(() => got().includes("/mine.png"));
  holds("a link pressed leads to a site", [tab.at, got()], [PIXEL, ["+/v?visitor=1", "/mine.png"]]);
  const other = await new Tab().to(`${WEB}/?do=apart`);
  await other.press();
  await until(() => other.heard("new-window").length > 0);
  holds("and one for a new page asks for that", other.heard("new-window"), [
    { type: "new-window", address: PIXEL, opened: null },
  ]);
  tab.close();
  other.close();
};
cases["back"] = async () => {
  const tab = await new Tab().to(`${WEB}/?do=again`);
  await tab.press();
  await until(() => tab.at === PIXEL && tab.loads > 1);
  asked = [];
  tab.page.back();
  await wait(2500);
  holds(
    "a web page that Back brings again was brought again",
    tab.heard("console").length > 0,
    true,
  );
  holds("and gets nothing of a site", [tab.at, got()], [`${WEB}/?do=again`, []]);
  const { loads } = tab;
  tab.page.forward();
  await until(() => tab.loads > loads);
  holds("Forward leads to it", tab.at, PIXEL);
  tab.page.reload();
  await until(() => tab.loads > loads + 1);
  holds("and Reload", tab.at, PIXEL);
  tab.close();
};
cases["redirect"] = async () => {
  const tab = await new Tab().to(`${WEB}/`);
  tab.page.load(`${WEB}/to`);
  await until(() => tab.heard("failed").length > 0);
  await wait(300);
  holds("a redirect to a site is refused, and said", [tab.heard("failed").length, got()], [1, []]);
  const site = await new Tab().to(`${SITE}/home`);
  asked = [];
  site.page.load(`${WEB}/to`);
  await until(() => site.heard("failed").length > 0);
  holds("from a site too", [site.heard("failed").length, asked], [1, []]);
  site.close();
  // What Surf shows then, whose Reload is the user's word.
  await tab.shows("<title>failed</title>");
  tab.page.html(
    "<title>failed</title><script>setTimeout(() => location.reload(), 200)</script>",
    "",
    PIXEL,
  );
  await wait(1200);
  holds("the page that says so does not go there by itself", got(), []);
  await tab.shows(failurePage("It did not load", "why", PIXEL));
  await tab.page.evaluate(`document.querySelector("button").click(); 1`);
  await until(() => tab.heard("outside").length > 0, 2000);
  holds("its button asks the app", tab.heard("outside"), [{ type: "outside", address: RELOAD }]);
  tab.page.html("<title>failed</title>", "", PIXEL);
  await wait(300);
  tab.page.reload();
  await until(() => got().length > 1, 3000);
  holds("Reload goes there", got()[0], "+/v?visitor=1");
  tab.close();
};
cases["frame"] = async () => {
  const tab = await new Tab().to(`${WEB}/?do=frameto`);
  await wait(1200);
  holds("a frame's redirect to a site is refused", got(), []);
  holds(
    "and does not take the page away",
    [tab.heard("failed").length, tab.at],
    [0, `${WEB}/?do=frameto`],
  );
  tab.close();
};
cases["windows"] = async () => {
  const opens = await new Tab().to(`${SITE}/opens`);
  await opens.press();
  await until(() => opens.opened?.at === `${SITE}/second`);
  holds("a site's window goes where the site sends it", opens.opened?.at, `${SITE}/second`);
  asked = [];
  const fills = await new Tab().to(`${SITE}/fills`);
  await fills.press();
  await until(() => got().includes("/filled"));
  holds("and what it writes there is the site's", got().includes("/filled"), true);
  const shows = await new Tab().to(`${SITE}/shows`);
  await until(() => got().includes("/picture"));
  holds("a site may show another's picture", got().includes("/picture"), true);
  asked = [];
  const again = await new Tab().to(`${SITE}/again`);
  await again.to(`${WEB}/`);
  again.page.back();
  await until(() => got().includes("/mine.png"));
  holds("and is itself when Back brings it again", got().includes("/mine.png"), true);
  const route = await new Tab().to(`${SITE}/home`);
  await route.page.evaluate(`history.pushState(0, "", "/route"); 1`);
  await until(() => route.at.endsWith("/route"));
  await route.to(`${WEB}/`);
  route.page.back();
  await until(() => route.at.endsWith("/route"));
  await wait(300);
  holds("Back leads to where a site's script was", await route.title(), "/home");
  for (const tab of [opens, fills, shows, again, route]) tab.close();
};
cases["content"] = async () => {
  const KEEP = "http://document.invalid/";
  const tries: Record<string, string> = {
    refresh: `<meta http-equiv="refresh" content="0;url=${WEB}/away">`,
    "refresh to nothing": `<meta http-equiv="refresh" content="0;url=about:blank">`,
    location: `<script>setTimeout(() => { location.href = "${WEB}/away" }, 100)</script>`,
    blank: `<script>setTimeout(() => { location.href = "about:blank" }, 100)</script>`,
    "part of blank": `<script>setTimeout(() => { location.href = "about:blank#x" }, 100)</script>`,
    "blank with more": `<meta http-equiv="refresh" content="0;url=about:blank?x">`,
    blob: `<script>setTimeout(() => { location.href = URL.createObjectURL(new Blob(["<title>away</title>"], { type: "text/html" })) }, 100)</script>`,
    data: `<script>setTimeout(() => { location.href = "data:text/html,<title>away</title>" }, 100)</script>`,
    reload: `<script>setTimeout(() => { location.reload() }, 100)</script>`,
    link: `<script>setTimeout(() => { const a = document.createElement("a"); a.href = "${WEB}/away"; document.body.append(a); a.click() }, 100)</script>`,
    form: `<form action="${WEB}/away"></form><script>setTimeout(() => { document.forms[0].submit() }, 100)</script>`,
    frame: `<iframe src="${WEB}/?run=${encodeURIComponent(`top.location.href = "${WEB}/away"`)}"></iframe>`,
    back: `<script>setTimeout(() => { history.back() }, 100)</script>`,
    site: `<script>setTimeout(() => { location.href = "${SITE}/away" }, 100)</script>`,
  };
  for (const [name, html] of Object.entries(tries)) {
    const scripts = !name.startsWith("refresh");
    const tab = new Tab({ content: true, private: true, noScripts: !scripts, bridge: "0" });
    await tab.shows("<title>first</title>", KEEP);
    await tab.shows(`<title>given</title><body>${html}`, KEEP);
    await wait(900);
    const is = [await tab.title(), got(), tab.heard("failed").length];
    holds(`a WebView stays on what it was given (${name})`, is, ["given", [], 0]);
    tab.close();
  }
  const tab = new Tab({ content: true, private: true, bridge: "0" });
  await tab.shows(`<title>given</title><iframe src="${WEB}/framed"></iframe>`, KEEP);
  await until(() => seen.some(({ path }) => path === "/framed"));
  holds(
    "its frames load",
    seen.some(({ path }) => path === "/framed"),
    true,
  );
  await tab.to(`${WEB}/on`);
  holds(
    "its app sends it on, redirects and all",
    [tab.at, await tab.title()],
    [`${WEB}/?do=on`, "web"],
  );
  await tab.shows("<title>again</title>");
  holds("and gives it another document", await tab.title(), "again");
  await tab.to(`${SITE}/home`);
  holds("or a site", [tab.at, await tab.title()], [`${SITE}/home`, "/home"]);
  tab.page.reload();
  await until(() => got().length > 1);
  holds("and has it again", got(), ["+/home", "+/home"]);
  tab.close();
};
cases["files"] = async () => {
  const tab = await new Tab().to(`${FILES}/a.html`);
  await wait(500);
  holds("a page of this computer's gets what is beside it, and what pages are made of", got(), [
    "+/home/u/pages/a.html",
    "/home/u/pages/b.png",
    "/home/u/c.png",
  ]);
  asked = [];
  await tab.page.evaluate(`location.href = "../else/x.html"; 1`);
  await until(() => asked.length > 2);
  holds("where it leads to has no more", got(), ["/home/u/else/x.html", "/home/u/else/y.png"]);
  asked = [];
  tab.page.reload();
  await until(() => asked.length > 2);
  await wait(200);
  holds("nor when it is had again", got(), ["/home/u/else/x.html", "/home/u/else/y.png"]);
  await tab.to(`${WEB}/`);
  asked = [];
  tab.page.back();
  await until(() => tab.at.endsWith("/x.html"));
  await wait(300);
  await tab.page.evaluate(`new Image().src = "notes.txt"; 1`);
  await until(() => asked.length > 0, 2000);
  holds("nor by Back", [asked.length > 0, got().includes("/home/u/else/notes.txt")], [true, false]);
  await tab.to(`${FILES}/link.html`);
  await tab.press();
  await until(() => tab.at.endsWith("/notes.txt"));
  holds("a link pressed in it opens any file", got().slice(-2), [
    "+/home/u/pages/link.html",
    "+/home/u/else/notes.txt",
  ]);
  await tab.to(`${FILES}/apart.html`);
  await tab.press();
  await until(() => asked.at(-1)?.address.endsWith("/paper.txt") ?? false);
  holds("in a page of its own too", got().at(-1), "+/home/u/else/paper.txt");
  asked = [];
  await tab.to(`${WEB}/?run=${encodeURIComponent(`new Image().src = "/x?lie=${FILES}/b.png"`)}`);
  await until(() => asked.length > 0, 2000);
  holds("a web page that has taken over its process gets no file", [asked.length, got()], [1, []]);
  tab.close();
};
cases["reads"] = async () => {
  const tab = new Tab();
  const says = async () => {
    for (let i = 0; i < 100 && (await tab.title()) === "?"; i++) await wait(100);
    return tab.title();
  };
  await tab.to(`${WEB}/beside/reads.html`);
  const all = "script style fetch xhr frame worker blob storage";
  holds("a page of the web reads what is beside it", await says(), all);
  await tab.to(`${FILES}/reads.html`);
  holds("one of this computer's only shows it", await says(), "script style storage");
  holds("its pictures too", got().includes("/home/u/pages/b.png"), true);
  await tab.to(`${FILES}/keeps.html`);
  holds("what it keeps another file's page has", await says(), "1");
  await tab.to(`${FILES.replace("//local/", "//site/")}/keeps.html`);
  holds("and the user's own site has not", await says(), "nothing");
  tab.close();
};
cases["claims"] = async () => {
  const run = encodeURIComponent(
    `setTimeout(() => { new Image().src = U; location.href = U }, 600)`,
  );
  const tab = await new Tab().to(`${WEB}/?run=${run}&claim=${SITE}`);
  await wait(1500);
  holds("nor is it a site because it says so", [tab.at.startsWith(WEB), got()], [true, []]);
  const post = `fetch("/x?lie=${SITE}/vote", { method: "POST", body: "1" }).catch(() => {}); 1`;
  await tab.to(`${OTHER}/home`);
  asked = [];
  await tab.page.evaluate(post).catch(() => {});
  await until(() => asked.length > 0, 2000);
  holds("a site does not post to another", [asked.length, got()], [1, []]);
  asked = [];
  await tab.to(`${SITE}/posts`);
  await until(() => got().includes("/vote"));
  holds("only to itself", got(), ["+/posts", "/vote"]);
  tab.close();
};
cases["forged"] = async () => {
  // A press that nobody made.
  const next = `${WEB}/?press=${encodeURIComponent(PIXEL)}`;
  const site = await new Tab().to(next);
  const file = await new Tab().to(
    `${FILES}/goes.html?press=${encodeURIComponent("yore-file://local/home/u/secret.txt")}`,
  );
  await until(() => asked.length > 1, 3000);
  await wait(500);
  holds("a press only the page tells of leads to no site", site.at.startsWith(WEB), true);
  const files = got().map((path) => path.replace(/\?.*/, ""));
  holds("nor to a file", files, ["+/home/u/pages/goes.html"]);
  // One made in the page before.
  asked = [];
  const link = `b.outerHTML = '<a href="${next}" style="position:fixed;inset:0">x</a>'`;
  const after = await new Tab().to(`${WEB}/?run=${encodeURIComponent(link)}`);
  await after.press();
  await until(() => after.at === next);
  await until(() => asked.length > 0, 2000);
  holds("nor does one the page before was given", [after.at, got()], [next, []]);
  for (const tab of [site, file, after]) tab.close();
};
cases["flood"] = async () => {
  const tab = new Tab();
  let longest = 0;
  let last = performance.now();
  // What an app does with each line.
  tab.listens = () => {
    for (const end = performance.now() + 0.2; performance.now() < end; );
  };
  const beat = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 5);
  tab.page.load(`${WEB}/?do=flood`);
  await until(() => tab.heard("console").length > 0);
  await wait(5000);
  // Its answer waits behind all it said.
  const told = await Promise.race([
    tab.page.evaluate("Date.now()", true).then(Number),
    wait(8000).then(() => 0),
  ]);
  const late = Date.now() - told;
  clearInterval(beat);
  holds("nor what else it has to say", late < 2000, true);
  holds("and its title is heard", tab.heard("title").length > 5, true);
  holds("a page that never stops talking does not hold up the app", longest < 250, true);
  console.log(`     ${String(Math.round(longest))} ms, and ${told ? String(late) : "never"} ms`);
  tab.close();
};
cases["large"] = async () => {
  const tab = await new Tab().to(`${SITE}/sends`);
  await wait(1500);
  holds("what a page sends has an end", got(), ["+/sends"]);
  await tab.to(`${SITE}/home`);
  await until(() => tab.at === `${SITE}/home`);
  holds("and the page is heard after it", tab.at, `${SITE}/home`);
  tab.close();
};
cases["end"] = async () => {
  const ping = (name: string) => `setInterval(() => fetch("/${name}"), 50)`;
  const heard = (name: string) => seen.filter((each) => each.path === `/${name}`).length;
  const opens = `b.onclick = () => window.open("/?run=" + encodeURIComponent(${JSON.stringify(ping("tock"))}))`;
  const tab = await new Tab().to(`${WEB}/?run=${encodeURIComponent(`${ping("tick")}; ${opens}`)}`);
  await tab.press();
  await until(() => heard("tick") > 2 && heard("tock") > 2);
  tab.opened?.close();
  await wait(500);
  const tock = heard("tock");
  const tick = heard("tick");
  await wait(1000);
  holds("a closed window has ended", [tock > 2, heard("tock") - tock], [true, 0]);
  holds("and not the one it is from", heard("tick") > tick, true);
  tab.close();
  await wait(500);
  const last = heard("tick");
  await wait(1000);
  holds("until that is closed", heard("tick") - last, 0);
};
cases["close"] = async () => {
  const tab = await new Tab().to(`${WEB}/?do=save`);
  await until(() => tab.heard("asked").length > 0);
  holds("a download asks where to", [tab.heard("asked").length, given, dropped], [1, 1, 0]);
  tab.close();
  await until(() => dropped > 0, 4000);
  holds("and ends with its page, unanswered", dropped, 1);
};
cases["save"] = async () => {
  const tab = await new Tab().to(`${WEB}/`);
  const save = async (path: string, how: readonly string[] = [], from = "/small") => {
    const before = tab.heard("asked").length;
    tab.page.download(`${WEB}${from}`);
    await until(() => tab.heard("asked").length > before);
    const question = tab.heard("asked").at(-1);
    if (question?.type === "asked") tab.page.answer(question.question, true, path, ...how);
    await wait(700);
    return readFileSync(path, "utf8");
  };
  const path = join(kept, "small.txt");
  holds("a download goes where the user says", await save(path), "small");
  writeFileSync(path, "mine");
  holds("over no file that came to be there since", await save(path), "mine");
  holds("which is said", tab.heard("downloaded").at(-1), {
    type: "downloaded",
    path,
    why: "File exists",
  });
  holds("but where the user says so", await save(path, ["replace"]), "small");
  holds("once there is all of it", replaced, ["small.txt.part"]);
  const beside = () =>
    readdirSync(kept)
      .filter((name) => name.startsWith("small.txt"))
      .sort();
  holds("and nothing is left beside it", beside(), ["small.txt"]);
  writeFileSync(path, "mine");
  holds("one that breaks off replaces nothing", await save(path, ["replace"], "/broken"), "mine");
  const said = tab.heard("downloaded").at(-1);
  holds("which is said too", said?.type === "downloaded" && [said.path, said.why !== ""], [
    path,
    true,
  ]);
  holds("and leaves nothing", beside(), ["small.txt"]);
  writeFileSync(`${path}.part`, "another's");
  holds("a file of that name stays", await save(path, ["replace"]), "small");
  holds("as it is", readFileSync(`${path}.part`, "utf8"), "another's");
  // Its page goes before it is there.
  writeFileSync(path, "mine");
  const before = tab.heard("asked").length;
  tab.page.download(`${WEB}/slow`);
  await until(() => tab.heard("asked").length > before);
  const question = tab.heard("asked").at(-1);
  if (question?.type === "asked") tab.page.answer(question.question, true, path, "replace");
  await wait(200);
  tab.close();
  holds("the old file stays meanwhile", readFileSync(path, "utf8"), "mine");
  await wait(2000);
  holds("a download outlives its page", readFileSync(path).length, 50 * 4096);
  // The app ends before they are there.
  writeFileSync(path, "mine");
  const last = await new Tab().to(`${WEB}/`);
  const fresh = join(kept, "small.txt-new");
  for (const [to, ...how] of [[path, "replace"], [fresh]] as const) {
    const asked = last.heard("asked").length;
    last.page.download(`${WEB}/slow`);
    await until(() => last.heard("asked").length > asked);
    const one = last.heard("asked").at(-1);
    if (one?.type === "asked") last.page.answer(one.question, true, to, ...how);
  }
  await wait(300);
  holds("there is something of both", beside().length > 2, true);
  engine.end();
  holds("nothing stays of a download when the app ends", beside(), ["small.txt", "small.txt.part"]);
  holds("and the old file does", readFileSync(path, "utf8"), "mine");
};
cases["private"] = async () => {
  const one = await new Tab({ private: true, content: true }).to(`${WEB}/one`);
  const two = await new Tab({ private: true, content: true }).to(`${WEB}/two`);
  await two.to(`${WEB}/three`);
  const cookies = ["/one", "/two", "/three"].map(
    (path) => seen.find((each) => each.path === path)?.cookie,
  );
  holds("what one WebView keeps no other has", cookies, ["", "", "who=me"]);
  one.close();
  two.close();
};
/** A letter that asks for things in every way there is. */
const letter = (door: number) => `<!doctype html><html><head><title>Letter</title>
<link rel="dns-prefetch" href="http://named.invalid"><link rel="preconnect" href="http://localhost:${String(door)}">
<link rel="prefetch" href="${WEB}/letter/prefetch"><link rel="preload" as="image" href="${WEB}/letter/preload">
<link rel="stylesheet" href="${WEB}/letter/sheet"><link rel="icon" href="${WEB}/letter/icon">
<meta http-equiv="refresh" content="1;url=${WEB}/letter/refresh">
<style>@import "${WEB}/letter/import"; @font-face { font-family: f; src: url(${WEB}/letter/font) }
body { font-family: f; background: url(${WEB}/letter/back) } p { cursor: url(${WEB}/letter/cursor), auto }</style></head>
<body background="${WEB}/letter/background"><p>Dear reader</p><img src="${WEB}/letter/picture">
<img srcset="${WEB}/letter/set 1x"><picture><source srcset="${WEB}/letter/source"><img></picture>
<svg><image href="${WEB}/letter/drawn" width="9" height="9"/><use href="${WEB}/letter/use#a"/></svg>
<video poster="${WEB}/letter/poster" src="${WEB}/letter/film" preload="auto"></video><audio src="${WEB}/letter/sound" preload="auto"></audio>
<iframe src="${WEB}/letter/frame"></iframe><object data="${WEB}/letter/object"></object><embed src="${WEB}/letter/embed">
<input type="image" src="${WEB}/letter/button"></body></html>`;
cases["held"] = async () => {
  let knocks = 0;
  const door = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open() {
        knocks++;
      },
      data() {},
    },
  });
  const shown = async (html: string, options: Partial<WebPageOptions>) => {
    seen.length = knocks = 0;
    const tab = new Tab({ private: true, content: true, noScripts: true, ...options });
    tab.page.html(html);
    await wait(3000);
    tab.close();
    const paths = seen.map(({ path }) => path.replace("/letter/", ""));
    return [...new Set([...paths, ...(knocks ? ["a connection"] : [])])].sort();
  };
  const plain = letter(door.port);
  const held = heldPage(plain);
  const policy = pagePolicy({}, true);
  // Each of the two that keep it is enough.
  holds("a letter that is held asks for nothing", await shown(held, { policy, offline: true }), []);
  holds("by its policy alone", await shown(held, { policy }), []);
  holds("and offline whatever is in it", await shown(plain, { offline: true }), []);
  const app = pagePolicy({ sameOrigin: true }, true);
  holds("one the app reaches into too", await shown(held, { policy: app }), []);
  const all = await shown(plain, { policy: pagePolicy({}, false) });
  console.log(`     once it is not: ${all.join(" ")}`);
  const pictures = ["picture", "set", "poster", "sheet", "import", "font", "back"];
  holds(
    "and once it is not, for its pictures",
    pictures.filter((it) => !all.includes(it)),
    [],
  );
  door.stop(true);
  // A link in it leads nowhere by itself: the app is told, and decides.
  seen.length = 0;
  const cover = `<title>held</title><a href="${WEB}/letter/pressed" style="position:fixed;inset:0">x</a>`;
  const linked = new Tab({ private: true, content: true, noScripts: true, offline: true, policy });
  await linked.shows(heldPage(cover));
  await linked.press();
  await wait(1500);
  holds("a link pressed in it is not followed", [await linked.title(), seen.length], ["held", 0]);
  linked.close();
  // Why it has to be in the policy that the app gives.
  const strict = async (options: Partial<WebPageOptions>) => {
    seen.length = 0;
    const tab = await new Tab({ private: true, content: true, ...options }).to(`${WEB}/strict`);
    await wait(500);
    tab.close();
    return seen.some(({ path }) => path === "/letter/strict");
  };
  const asks = [await strict({}), await strict({ policy: pagePolicy({}, false) })];
  holds("beside the app's policy a page's own counts for nothing", asks, [false, true]);
};
cases["origin"] = async () => {
  // What an app may ask for a document that runs scripts, and what it gets.
  const page =
    `<a href="place" style="position:fixed;inset:0">x</a><script>` +
    `let kept = "kept"; try { localStorage.a = 1 } catch { kept = "nothing" }` +
    `document.title = origin + " " + kept</script>`;
  for (const sandbox of [{ scripts: true }, { scripts: true, sameOrigin: true }]) {
    const tab = new Tab({
      private: true,
      content: true,
      policy: pagePolicy(sandbox, false),
      bridge: contentBridge(sandbox),
    });
    await tab.shows(page, "https://document.invalid/");
    const asked = Object.keys(sandbox).join(" and ");
    holds(`a document with ${asked} has an origin of its own`, await tab.title(), "null nothing");
    await tab.press();
    await wait(500);
    const told = tab.heard("message").map((event) => event.type === "message" && event.text);
    holds("and its links are the app's", told, ['[{"type":"link","href":"place"}]']);
    tab.close();
  }
};
cases["places"] = async () => {
  // A link to a place in the page, over all of what is seen of it.
  const page = (more = "") =>
    `<style>* { margin: 0 }</style><a href="#there" style="position:fixed;inset:0">x</a>` +
    `<p style="height:2000px"></p><h1 id="there">There</h1><p style="height:2000px"></p>${more}`;
  const pressed = async (sandbox: WebViewSandbox, html: string) => {
    const { policy, noScripts } = sandboxPolicy(sandbox);
    const bridge = contentBridge(sandbox);
    const tab = new Tab({ private: true, content: true, noScripts, policy, bridge });
    await tab.shows(html, "https://document.invalid/");
    await tab.press();
    await wait(500);
    const went = await tab.page.evaluate("String(Math.round(scrollY))", true).catch(String);
    const told = tab.heard("message").length;
    tab.close();
    return [went, told];
  };
  const within = { scripts: true };
  holds("a link to a place goes there, and is told", await pressed(within, page()), ["2000", 1]);
  holds("without scripts too", await pressed({ sameOrigin: true }, page()), ["2000", 1]);
  const elsewhere = `<base href="${WEB}/else/">${page(`<img name="getElementById">`)}`;
  holds("a base and names in the markup change nothing of it", await pressed(within, elsewhere), [
    "2000",
    1,
  ]);
  const answer = page(`<script>document.onclick = () => false</script>`);
  holds("one the page answers itself stays", await pressed(within, answer), ["0", 1]);
};
cases["no-media"] = async () => {
  // Where nothing plays, WebKit would end each of these pages.
  holds("GStreamer says that nothing plays", await playsMedia(), false);
  const inside = `const f = document.createElement("iframe"); document.body.append(f); new f.contentWindow.Audio("/a.ogg")`;
  for (const what of [`new Audio("/a.ogg").play()`, `new Audio("/a.ogg")`, inside]) {
    const tab = await new Tab().to(`${WEB}/`);
    await tab.page.evaluate(`try { ${what} } catch {}; ""`).catch(() => {});
    await wait(1500);
    holds(`a page stays when it says ${what}`, [tab.at, tab.heard("gone").length], [`${WEB}/`, 0]);
    tab.close();
  }
  const film = `<video src="/a.webm" autoplay muted></video><audio controls></audio><audio></audio>`;
  const says = `[...document.body.children].map((e) => getComputedStyle(e, "::before").content).join("|")`;
  for (const noScripts of [false, true]) {
    const tab = new Tab({ noScripts });
    tab.page.html(film, `${WEB}/`);
    await wait(1500);
    holds(
      `a film says that it can't play${noScripts ? ", without scripts too" : ""}`,
      await tab.page.evaluate(says, true).catch(String),
      `"This video can't play. See Surf's Help."|"This sound can't play. See Surf's Help."|none`,
    );
    tab.close();
  }
};
// The last: what its page began goes on for a while.
cases["race"] = async () => {
  // A page that guesses where the user is on the way to.
  const tab = await new Tab().to(`${WEB}/?do=races`);
  tab.page.load(PIXEL);
  await wait(1500);
  const framed = asked.filter(({ address }) => address.endsWith("/framed"));
  holds("a frame gets no site by the user's word", framed, []);
  tab.close();
};

for (const [name, run] of Object.entries(cases)) {
  if (only ? !only.split(",").includes(name) : name === "no-media") continue;
  asked = [];
  await run().catch((reason: unknown) => {
    failures++;
    console.log(`FAIL ${name}:`, reason);
  });
}
console.log(failures ? `${String(failures)} rules do not hold` : "every rule holds");
process.exit(failures ? 1 : 0);
