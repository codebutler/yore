#!/usr/bin/env node
// Local pages and YoreNet forms in Surf's Gecko engine, in one run of a few
// minutes: what a page opened from disk shows, what its scripts are refused,
// and that links, forms and saves still work.
//
//   python3 dev-server.py 8846        # in this worktree
//   node scripts/e2e/surf-local-pages-probe.mjs http://127.0.0.1:8846 OUT_DIR
//
// One muted browser with a fresh profile (agent-browser), closed at the end. It
// reaches no computer but this one and the host of the engine's disc, so it never
// joins YoreNet (`mocknet=1` skips only the check of the way out). It opens
// only files it writes itself, plus Welcome to YoreNet. The same page of
// attempts runs three times: in the user's own site, where they must succeed (so
// the attempts are real ones), there again on the files outside of it, and in
// /Home/Documents, where none may.
// OUT_DIR gets report.json, console.txt, screenshots and pointer.json, the
// POINTER argument for the other Gecko probes with this disc.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { hostAction } from "./gecko-probe-actions.mjs";
import { unwrapAgentBrowserResponse } from "./lib/agent-browser-response.ts";
import { geckoPointerSchema, geckoRectSchema } from "./lib/gecko-report-schemas.mjs";

const [baseArg, outputArg] = process.argv.slice(2);
if (!baseArg || !outputArg) throw new Error("Usage: surf-local-pages-probe.mjs BASE OUT_DIR");
const base = baseArg;
const out = resolve(outputArg);
mkdirSync(out, { recursive: true });
const DISC_HOST = "pc-previews.eric-c6b.workers.dev";
const cli = resolve("node_modules/.bin/agent-browser");
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "localpages"], {
  encoding: "utf8",
});
if (scope.status !== 0) throw new Error(scope.stderr || "Could not determine session scope");
const session = `${scope.stdout.trim()}-${String(process.pid)}`;
/** @type {{session:string,checks:{name:string,ok:boolean,detail?:unknown}[],errors:string[],refusedByEngine:string[]}} */
const report = { session, checks: [], errors: [], refusedByEngine: [] };

/** @param {string[]} args @param {string} [input] */
function command(args, input) {
  const result = spawnSync(
    cli,
    ["--session", session, "--pin-tab", "--hide-scrollbars", "false", ...args],
    {
      input,
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...process.env,
        // Every other address goes to a proxy that is not there.
        AGENT_BROWSER_ARGS: `--mute-audio,--enable-features=CanvasDrawElement,--proxy-server=127.0.0.1:9,--proxy-bypass-list=${new URL(base).hostname};${DISC_HOST}`,
      },
    },
  );
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || String(result.error));
  return result.stdout.trim();
}
/** @param {string} source @returns {unknown} */
const evaluate = (source) =>
  unwrapAgentBrowserResponse(command(["--json", "eval", "--stdin"], source));
/** In the page Surf shows; null when the engine does not answer, as while it
 * waits for a save dialog. @param {string} source @returns {unknown} */
const guest = (source) =>
  evaluate(
    `Promise.race([geckoProbeEngine.evalChrome(${JSON.stringify(`JSON.stringify((${source}) ?? null)`)}).then(JSON.parse), new Promise((done) => setTimeout(done, 5000, null))])`,
  );
/** @template T @param {string} what @param {() => T} probe @param {number} [timeout] */
async function until(what, probe, timeout = 45_000) {
  const end = Date.now() + timeout;
  let last = "";
  while (Date.now() < end) {
    try {
      const value = probe();
      if (value) return value;
    } catch (error) {
      // The engine answers nothing while it changes pages.
      last = String(error);
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`Timed out waiting for ${what}${last ? ` (${last})` : ""}`);
}
/** @param {string} name @param {unknown} ok @param {unknown} [detail] */
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail });
  if (!ok) report.errors.push(name);
  console.log(
    `${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`,
  );
}
/** One step that fails does not hide the ones after it. After many connections
 * in a short time the engine refuses its own for a while, without asking the
 * desktop for one: such a step runs once more, and the report says so.
 * @param {string} name @param {() => Promise<void>} run @param {boolean} [again] */
async function step(name, run, again = false) {
  try {
    await run();
    return;
  } catch (error) {
    const failed = join(out, `failed-${name.replaceAll(/\W+/g, "-")}`);
    let shown = "";
    try {
      command(["screenshot", `${failed}.png`]);
      shown = String(guest("document.documentURI"));
      // Whether the page asked, was answered, and got all of the answer.
      const sockets = evaluate("({ now: performance.now(), last: geckoProbeSockets.slice(-60) })");
      writeFileSync(
        `${failed}.json`,
        JSON.stringify({ shown, error: String(error), sockets }, null, 1) + "\n",
      );
    } catch {}
    if (again || !shown.startsWith("about:neterror?e=connectionFailure")) {
      check(name, false, String(error));
      return;
    }
  }
  report.refusedByEngine.push(name);
  console.log(`again ${name}: the engine refused its own connection`);
  await step(name, run, true);
}
/** @param {string} url */
const open = (url) =>
  evaluate(
    `import('/sdk/system/apps.ts').then((a) => a.loadAppModule('surf')).then((surf) => surf.open({ url: ${JSON.stringify(url)} })).then(() => true)`,
  );
/** @param {string} selector @param {"left"|"right"} [button] */
function press(selector, button = "left") {
  const target = geckoRectSchema.parse(
    guest(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`),
  );
  const view = geckoRectSchema.parse(
    evaluate("geckoProbeEngine.canvas.getBoundingClientRect().toJSON()"),
  );
  const x = view.x + target.x + target.width / 2;
  const y = view.y + target.y + target.height / 2;
  command(["mouse", "move", String(Math.round(x)), String(Math.round(y))]);
  command(["mouse", "down", button]);
  command(["mouse", "up", button]);
}
const snapshot = () => command(["snapshot"]);
/** @param {string} label */
function pressMenu(label) {
  const row = geckoRectSchema.parse(
    evaluate(
      `(() => { const menu = document.querySelector('[role="menu"]'); const text = [...menu.shadowRoot.querySelectorAll('span')].find((e) => e.textContent === ${JSON.stringify(label)}); return text.parentElement.getBoundingClientRect().toJSON(); })()`,
    ),
  );
  command([
    "mouse",
    "move",
    String(Math.round(row.x + row.width / 2)),
    String(Math.round(row.y + row.height / 2)),
  ]);
  command(["mouse", "down", "left"]);
  command(["mouse", "up", "left"]);
}
/** Saves through the page's own menu; the file's bytes as Latin-1 text.
 * @param {string} selector @param {string} label @param {string} name */
async function save(selector, label, name) {
  press(selector, "right");
  await until(label, () => snapshot().includes(label));
  pressMenu(label);
  await until("the save dialog", () => snapshot().includes('textbox "File name"'));
  command(["find", "role", "textbox", "fill", name, "--name", "File name", "--exact"]);
  hostAction(
    command,
    ["find", "role", "button", "click", "--name", "Save", "--exact"],
    /** @type {Record<string, unknown>} */ ({}),
  );
  await until("the save dialog to close", () => !snapshot().includes('textbox "File name"'));
  return z
    .string()
    .parse(await until(`the saved ${name}`, () => read(`/Home/Documents/${name}`), 30_000));
}
/** @param {string} path @returns {string|null} */
const read = (path) =>
  z
    .string()
    .nullable()
    .parse(
      evaluate(
        `(async () => { const f = await import('/sdk/system/files.ts'); if (!(await f.stat(${JSON.stringify(path)}))) return null; const bytes = new Uint8Array(await (await f.readBlob(${JSON.stringify(path)})).arrayBuffer()); let text = ''; for (const b of bytes) text += String.fromCharCode(b); return text; })()`,
      ),
    );

// Every way a page's script has to read a file beside it. The title ends as
// what the page got: the four things a page shows, then each attempt that read
// something.
const attempts = `<!doctype html>
<title>Trying</title>
<link rel="stylesheet" href="near.css"><link rel="stylesheet" href="/.yore/fonts.css">
<style>body { margin: 12px; font: 16px Cairo } a { display: block; margin: 6px 0 } img { width: 96px; height: 48px }</style>
<a id="next" href="beside.html">Another local page</a>
<a id="site" href="SITE/form.md">A page of my site</a>
<a id="text" href="plain.txt">A text file</a>
<p id="words">Words of the local page.</p>
<img id="picture" src="picture.png">
<iframe src="beside.html" width="200" height="40"></iframe>
<script src="near.js"></script><script src="plain.txt"></script>
<script>
const tries = {
  fetch: async () => (await fetch("beside.html")).text(),
  "no-cors": async () => (await fetch("beside.html", { mode: "no-cors" })).text(),
  xhr: () => new Promise((done, fail) => {
    const ask = new XMLHttpRequest();
    ask.onload = () => done(ask.responseText);
    ask.onerror = fail;
    ask.open("GET", "beside.html");
    ask.send();
  }),
  frame: async () => document.querySelector("iframe").contentDocument.title,
  "new-window": async () => {
    const other = open("beside.html");
    if (!other) return "";
    await new Promise((done) => setTimeout(done, 1500));
    try { return other.document.title; } finally { other.close(); }
  },
  "blob-worker": () => new Promise((done, fail) => {
    const source = "fetch(" + JSON.stringify(new URL("beside.html", document.baseURI).href) + ").then((a) => a.text()).then(postMessage, () => postMessage(''))";
    const worker = new Worker(URL.createObjectURL(new Blob([source])));
    worker.onmessage = (e) => done(e.data);
    worker.onerror = fail;
  }),
  "picture-pixels": async () => {
    const canvas = document.createElement("canvas");
    canvas.getContext("2d").drawImage(document.images[0], 0, 0);
    return canvas.toDataURL();
  },
  storage: async () => { localStorage.setItem("probe", "1"); return localStorage.getItem("probe"); },
};
onload = async () => {
  const got = [];
  if (globalThis.near) got.push("script");
  if (globalThis.plainRan) got.push("text-as-script");
  if (getComputedStyle(document.documentElement).getPropertyValue("--near")) got.push("style");
  if (document.images[0].naturalWidth) got.push("picture");
  if (await document.fonts.load("16px Cairo").then((f) => f.length, () => 0)) got.push("font");
  for (const [name, attempt] of Object.entries(tries)) {
    const answer = await Promise.race([
      Promise.resolve().then(attempt).catch(() => ""),
      new Promise((done) => setTimeout(done, 4000, "")),
    ]);
    if (answer) got.push(name);
  }
  document.title = "Got " + self.origin + " " + got.join(" ");
};
</script>`;
const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="#336699"/><script>
fetch("beside.html").then((a) => a.text()).then(() => "read", () => "refused").then((end) => document.documentElement.setAttribute("data-end", self.origin + " " + end));
</script></svg>`;
const form = `# A form of my site

<p id="answer">Sent: <?= Req.post("note") || "nothing" ?></p>
<form method="post"><input name="note" value="Hello café"><button id="send">Send</button></form>`;
const elsewhere = `# A form to another address

<form method="post" action="ORIGIN/local-pages/form.md"><input name="note" value="Hello café"><button id="send">Send</button></form>

<a id="app" href="buzz:hello">Open Buzz</a>`;
/** A one-page PDF, its cross-reference table included. */
function onePagePdf() {
  const words = "BT /F1 24 Tf 40 120 Td (A local PDF) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${String(words.length)} >>\nstream\n${words}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let text = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = text.length;
    text += `${String(i + 1)} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const table = text.length;
  text += `xref\n0 6\n0000000000 65535 f \n`;
  for (const at of offsets) text += `${String(at).padStart(10, "0")} 00000 n \n`;
  return `${text}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${String(table)}\n%%EOF\n`;
}

const DOCUMENTS = "/Home/Documents/local-pages";
const SHOWN = ["script", "style", "picture", "font"];
const ATTEMPTS = ["fetch", "no-cors", "xhr", "frame", "blob-worker", "picture-pixels", "storage"];
/** The attempts the control must show working. The others may be too slow on a
 *  busy computer; `unproven` names those that did not work there. */
const REQUIRED = ["fetch", "no-cors", "xhr", "frame"];
/** @param {string} path */
async function attemptsOf(path) {
  open(`file://${path}`);
  const title = z.string().parse(
    await until(
      `the attempts of ${path}`,
      () => {
        const now = z
          .object({ title: z.string(), path: z.string() })
          .parse(guest("({ title: document.title, path: location.pathname })"));
        return now.path === path && now.title.startsWith("Got ") && now.title;
      },
      90_000,
    ),
  );
  const [, origin = "", ...got] = title.split(" ");
  return { origin, got };
}
/** @param {string} where */
async function sendForm(where) {
  press("#send");
  await until(`${where}'s answer`, () =>
    guest("document.querySelector('#answer')?.textContent === 'Sent: Hello café'"),
  );
}

try {
  command(["open", `${base}/?user=LocalPages&saver=0&welcome=0&mocknet=1`]);
  command(["set", "viewport", "1280", "900"]);
  await until(
    "the desktop",
    () =>
      evaluate(
        "!!navigator.serviceWorker?.controller && !!document.querySelector('#yore-taskbar')",
      ),
    90_000,
  );
  // The disc of the shipped engine modules, from the registry's own row.
  const pointer = geckoPointerSchema.parse(
    evaluate(
      "import('/sdk/system/packages/internal/registry.ts').then(({ getPackage }) => { const { version, url, bytes, sha256 } = getPackage('gecko'); return { version, image: { url, bytes, sha256 } }; })",
    ),
  );
  if (!process.env.GECKO_PROBE_ISO_URL && new URL(pointer.image.url).hostname !== DISC_HOST)
    throw new Error(`The disc moved to ${pointer.image.url}: name its host in DISC_HOST`);
  writeFileSync(join(out, "pointer.json"), JSON.stringify(pointer, null, 2) + "\n");
  evaluate(
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(async (m) => { await m.setup(${JSON.stringify({ pointer, isoUrl: process.env.GECKO_PROBE_ISO_URL, fixture: "", installOnly: true })}); m.instrumentGeckoSessions({}); return true; })`,
  );
  const { site, host } = z.object({ site: z.string(), host: z.string() }).parse(
    evaluate(`(async () => {
      const f = await import('/sdk/system/files.ts');
      const web = await import('/sdk/system/web/config.ts');
      const site = web.publicRoot() + '/local-pages';
      const canvas = new OffscreenCanvas(96, 48);
      const pen = canvas.getContext('2d');
      pen.fillStyle = '#336699';
      pen.fillRect(0, 0, 96, 48);
      const picture = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
      const bytes = (text) => new TextEncoder().encode(text);
      for (const folder of [${JSON.stringify(DOCUMENTS)}, site]) {
        let made = '';
        for (const part of folder.split('/').filter(Boolean)) {
          made += '/' + part;
          if (!(await f.stat(made))) await f.mkdir(made);
        }
        const page = (name, body) => f.write(folder + '/' + name, { type: 'webpage', name, body });
        await page('attempts.html', ${JSON.stringify(attempts)}.replace('SITE', site));
        await page('beside.html', '<!doctype html><title>Beside</title><h1>Beside</h1>');
        await page('note.md', '# A local note\\n\\nWith **Markdown**.');
        await f.writeBlob(folder + '/near.css', bytes(':root { --near: 1 }'));
        await f.writeBlob(folder + '/near.js', bytes('globalThis.near = true;'));
        await f.writeBlob(folder + '/plain.txt', bytes('globalThis.plainRan = true;'));
        await f.writeBlob(folder + '/picture.png', picture);
        await f.writeBlob(folder + '/drawing.svg', bytes(${JSON.stringify(drawing)}));
        await f.writeBlob(folder + '/paper.pdf', bytes(${JSON.stringify(onePagePdf())}));
      }
      const outside = '<base href="' + ${JSON.stringify(DOCUMENTS)} + '/">';
      await f.write(site + '/outside.html', { type: 'webpage', name: 'outside.html', body: ${JSON.stringify(attempts)}.replace('<title>', outside + '<title>').replace('SITE', site) });
      await f.write(site + '/form.md', { type: 'webpage', name: 'form.md', body: ${JSON.stringify(form)} });
      return { site, host: (await web.getWebIdentity()).hostname };
    })()`),
  );
  evaluate(
    `import('/sdk/system/apps.ts').then((a) => a.openApp('surf', { url: ${JSON.stringify(`file://${DOCUMENTS}/beside.html`)} })).then(() => true)`,
  );
  await until("the engine", () => guest("document.title") === "Beside", 180_000);

  for (const [name, url, heading, fonts] of [
    [
      "Welcome to YoreNet",
      "file:///System/Web/Welcome%20to%20YoreNet.html",
      "Welcome",
      ["VT323", "Instrument Serif"],
    ],
    ["a local note", `file://${DOCUMENTS}/note.md`, "A local note", ["Cairo", "Chakra Petch"]],
  ])
    await step(`${String(name)} shows in Yore's fonts`, async () => {
      open(String(url));
      await until(`${String(name)}'s fonts`, () =>
        guest(
          `document.querySelector('h1')?.textContent.includes(${JSON.stringify(heading)}) && ${JSON.stringify(fonts)}.every((family) => Array.from(document.fonts).some((f) => f.family.includes(family) && f.status === 'loaded'))`,
        ),
      );
      command(["screenshot", join(out, `${String(name).replaceAll(" ", "-")}.png`)]);
      check(`${String(name)} shows in Yore's fonts`, true);
    });

  await step("the attempts work in the user's own site", async () => {
    const { origin, got } = await attemptsOf(`${site}/attempts.html`);
    if (!got.includes("font"))
      writeFileSync(
        join(out, "no-font.json"),
        JSON.stringify(
          {
            fonts: guest(
              "Array.from(document.fonts, (f) => [f.family, f.status]).filter(([, status]) => status !== 'unloaded')",
            ),
            sheets: guest("Array.from(document.styleSheets, (s) => s.href)"),
            sockets: evaluate("geckoProbeSockets.slice(-120)"),
          },
          null,
          1,
        ) + "\n",
      );
    check(
      "the attempts work in the user's own site",
      origin.startsWith("http://site.") && [...SHOWN, ...REQUIRED].every((n) => got.includes(n)),
      { origin, got, unproven: ATTEMPTS.filter((n) => !got.includes(n)) },
    );
  });
  await step("the user's own site and the files outside of it", async () => {
    const { origin, got } = await attemptsOf(`${site}/outside.html`);
    command(["screenshot", join(out, "outside-the-site.png")]);
    check(
      "the user's own site shows a file outside of it",
      origin.startsWith("http://site.") && SHOWN.every((name) => got.includes(name)),
      { origin, got },
    );
    check(
      "its script reads no file outside of it",
      got.every((name) => [...SHOWN, "storage"].includes(name)),
      got,
    );
    // So it has no service worker, which would outlive the page.
    check(
      "and it is not a secure context",
      guest("document.defaultView.isSecureContext") === false,
    );
  });
  await step("a local page", async () => {
    const { origin, got } = await attemptsOf(`${DOCUMENTS}/attempts.html`);
    command(["screenshot", join(out, "local-page.png")]);
    check("a local page has an origin of its own", origin === "null", origin);
    check(
      "it shows its script, style, picture and Yore's font",
      SHOWN.every((name) => got.includes(name)),
      got,
    );
    check(
      "its script reads no other file",
      got.every((name) => SHOWN.includes(name)),
      got,
    );
  });
  await step("a local drawing", async () => {
    open(`file://${DOCUMENTS}/drawing.svg`);
    const end = await until("the drawing's script", () =>
      guest("document.documentElement.getAttribute('data-end')"),
    );
    check("a local drawing's script reads no other file", end === "null refused", end);
  });

  /** @param {string} selector @param {string} arrived */
  const follow = async (selector, arrived) => {
    await attemptsOf(`${DOCUMENTS}/attempts.html`);
    press(selector);
    await until(`the page behind ${selector}`, () => guest(arrived));
  };
  await step("a link opens another local page", async () => {
    await follow("#next", "document.title === 'Beside'");
    check("a link opens another local page", true);
  });
  await step("a form of the user's own site is answered at its local address", async () => {
    await follow("#site", "!!document.querySelector('#send') && location.host.startsWith('site.')");
    await sendForm("the local page");
    check("a form of the user's own site is answered at its local address", true);
  });
  await step("a form of a YoreNet site is answered", async () => {
    open(`yore://${host}/local-pages/form.md`);
    await until("the YoreNet site", () =>
      guest("!!document.querySelector('#send') && !/^(local|site)\\./.test(location.host)"),
    );
    await sendForm("the YoreNet site");
    command(["screenshot", join(out, "yorenet-form.png")]);
    check("a form of a YoreNet site is answered", true);
  });

  await step("a form to another address, and an app link, are asked about", async () => {
    /** @param {string} words */
    const question = (words) =>
      until("the question", () => snapshot().includes(words) && snapshot());
    /** @param {string} name */
    const answer = (name) =>
      hostAction(
        command,
        ["find", "role", "button", "click", "--name", name, "--exact"],
        /** @type {Record<string, unknown>} */ ({}),
      );
    const show = async () => {
      open(`file://${site}/elsewhere.md`);
      await until("the page", () => guest("!!document.querySelector('#app')"));
    };
    open(`yore://${host}/local-pages/form.md`);
    const address = z
      .string()
      .parse(
        await until("the site's address", () =>
          guest(
            "!!document.querySelector('#send') && !/^(local|site)\\./.test(location.host) && location.origin",
          ),
        ),
      );
    const body = elsewhere.replace("ORIGIN", address);
    evaluate(
      `import('/sdk/system/files.ts').then((f) => f.write(${JSON.stringify(`${site}/elsewhere.md`)}, { type: 'webpage', name: 'elsewhere.md', body: ${JSON.stringify(body)} })).then(() => true)`,
    );
    await show();
    // How the question's button starts, and how long until it can be pressed.
    evaluate(`(() => {
      globalThis.agreeing = null;
      const all = (root) => [...root.querySelectorAll("*")].flatMap((e) => [e, ...(e.shadowRoot ? all(e.shadowRoot) : [])]);
      let first = null;
      const look = setInterval(() => {
        const button = all(document).find((e) => e.localName === "button" && e.textContent === "Send");
        if (!button) return;
        first ??= { at: performance.now(), greyed: button.disabled };
        if (button.disabled) return;
        clearInterval(look);
        globalThis.agreeing = { greyed: first.greyed, ms: Math.round(performance.now() - first.at) };
      }, 25);
      return true;
    })()`);
    press("#send");
    await question("wants to send a form to your own site");
    command(["screenshot", join(out, "question-form.png")]);
    const waited = z
      .object({ greyed: z.boolean(), ms: z.number() })
      .parse(await until("the button that agrees", () => evaluate("globalThis.agreeing")));
    check(
      "the button that agrees waits until the question could be read",
      waited.greyed && waited.ms > 900,
      waited,
    );
    command(["screenshot", join(out, "question-form-ready.png")]);
    answer("Send");
    await until("the answer", () =>
      guest("document.querySelector('#answer')?.textContent === 'Sent: Hello café'"),
    );
    check("a form goes to another address once the user agrees", true);
    await show();
    press("#app");
    await question("wants to open Buzz");
    command(["screenshot", join(out, "question-app.png")]);
    // Enter answers with the button that has the focus.
    command(["press", "Enter"]);
    await until("the question to close", () => !snapshot().includes("wants to open Buzz"));
    check(
      "Enter opens nothing",
      evaluate("import('/sdk/system/apps.ts').then((a) => a.appWindows('buzz').length === 0)"),
    );
    press("#app");
    const said = await until("the refusal", () =>
      guest("document.contentType === 'text/plain' && document.body.textContent"),
    );
    check("the page cannot ask again at once", !snapshot().includes("wants to open Buzz"), said);
  });

  await step("Save Link, Image and Page As", async () => {
    await attemptsOf(`${DOCUMENTS}/attempts.html`);
    check(
      "Save Link As keeps the file",
      (await save("#text", "Save Link As…", "saved-plain.txt")) === "globalThis.plainRan = true;",
    );
    check(
      "Save Image As keeps the picture",
      (await save("#picture", "Save Image As…", "saved-picture.png")) ===
        read(`${DOCUMENTS}/picture.png`),
    );
    check(
      "Save Page As keeps the page",
      (await save("#words", "Save Page As…", "saved-page.html")).includes(
        "Words of the local page.",
      ),
    );
  });

  check(
    "the browser met nobody on YoreNet",
    evaluate("import('/sdk/system/web.ts').then((w) => w.getServers().every((s) => s.isSelf))"),
  );

  // Last, since a build without a viewer offers to save the file instead.
  await step("a local PDF is shown or offered to save", async () => {
    open(`file://${DOCUMENTS}/paper.pdf`);
    const how = await until("the PDF", () => {
      if (snapshot().includes('textbox "File name"')) return "offered to save";
      return guest("!!document.querySelector('#viewer .page')") && "shown";
    });
    command(["screenshot", join(out, "local-pdf.png")]);
    check("a local PDF is shown or offered to save", true, how);
  });
} catch (error) {
  report.errors.push(String(error));
  console.error(error);
  try {
    command(["screenshot", join(out, "failure.png")]);
  } catch {}
} finally {
  try {
    writeFileSync(join(out, "console.txt"), command(["console"]));
  } catch {}
  try {
    writeFileSync(
      join(out, "connections.json"),
      JSON.stringify(
        evaluate(
          "geckoProbeSockets.filter((s) => s.op !== 'in-data' || s.head.startsWith('HTTP/'))",
        ),
        null,
        1,
      ) + "\n",
    );
  } catch {}
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  try {
    command(["close"]);
  } catch {}
}
const { checks, errors, refusedByEngine } = report;
console.log(JSON.stringify({ checks: checks.length, errors, refusedByEngine }));
if (report.errors.length) process.exitCode = 1;
