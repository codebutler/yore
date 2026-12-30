#!/usr/bin/env node
import { z } from "zod";
import { geckoPointerSchema, geckoRectSchema } from "./lib/gecko-report-schemas.mjs";
const identitySchema = z.looseObject({ pubkey: z.string(), hostname: z.string() });
const styleSchema = z.looseObject({
  font: z.string(),
  fontSize: z.string(),
  color: z.string(),
  background: z.string(),
  padding: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
const sampleSchema = z.looseObject({
  h1: styleSchema,
  body: styleSchema,
  input: styleSchema,
  fonts: z.array(z.string()),
  script: z.string().nullable(),
});
const requestSchema = z.looseObject({ kind: z.string(), ok: z.boolean(), peer: z.string() });
// Published YoreNet documents in Surf’s Gecko browser. agent-browser only.
// node scripts/e2e/surf-yorenet-probe.mjs BASE POINTER_JSON OUT_DIR
// YORE_PROBE_PEERS=1 uses a second browser as publisher, over
// real WebRTC and a relay of this script's own on this computer.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { startLocalRelay } from "./lib/local-relay.mjs";
const [
  base = "http://127.0.0.1:8845",
  pointerPath = "docs/gecko/candidate-19cd322.json",
  output = "/tmp/yorenet-probe",
] = process.argv.slice(2);
const cli = resolve("node_modules/.bin/agent-browser");
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "yorenet"], {
  encoding: "utf8",
});
if (scope.status !== 0) throw Error(scope.stderr);
const session = `${scope.stdout.trim()}-${String(process.pid)}`;
const peerMode = process.env.YORE_PROBE_PEERS === "1";
const traceMode = process.env.GECKO_PROBE_CHROME_TRACE;
const publisher = peerMode ? `${session}-publisher` : session;
const relay = peerMode ? await startLocalRelay() : null;
// The same on every call: agent-browser starts another browser for new ones.
const launch = relay ? ["--args", `--mute-audio,${relay.browserArgs}`] : [];
mkdirSync(output, { recursive: true });
/** @type {Record<string,unknown>&{session:string,tracing:string|boolean,checks:{name:string,ok:boolean,detail?:unknown}[],errors:string[],samples:Partial<Record<string,z.infer<typeof sampleSchema>>>,clicks?:unknown[],peers?:{publisher:z.infer<typeof identitySchema>,reader:z.infer<typeof identitySchema>,topology:string,requests?:z.infer<typeof requestSchema>[],connections?:unknown}}} */
const report = { session, tracing: traceMode || false, checks: [], errors: [], samples: {} };
/** @param {string[]} args @param {string} [input] @param {string} [target] */
function cmd(args, input, target = session) {
  const r = spawnSync(cli, ["--session", target, ...launch, ...args], {
    input,
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (r.status !== 0) throw Error(r.stderr || r.stdout || String(r.error));
  return r.stdout.trim();
}
/** @param {string} source @param {string} [target] @returns {unknown} */
function ev(source, target = session) {
  const r = z
    .looseObject({
      success: z.boolean(),
      data: z.looseObject({ result: z.unknown().optional() }).optional(),
    })
    .parse(JSON.parse(cmd(["--json", "eval", "--stdin"], source, target)));
  if (!r.success) throw Error(JSON.stringify(r));
  if (!r.data) throw new Error("agent-browser evaluation omitted its data envelope");
  return r.data.result;
}
/** @param {string} source */
const publish = (source) => ev(source, publisher);
const engine = "gecko";
/** @param {string} source @returns {unknown} */
function doc(source) {
  return /** @type {unknown} */ (
    JSON.parse(
      z
        .string()
        .parse(
          ev(
            `geckoProbeEngine.evalChrome(${JSON.stringify(`JSON.stringify((${source}) ?? null)`)})`,
          ),
        ),
    )
  );
}
/** @param {()=>unknown} fn @param {number} [timeout] */
async function until(fn, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = fn();
    if (result) return result;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw Error("Timed out waiting for document state");
}
/** @param {string} name @param {unknown} ok @param {unknown} [detail] */
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail });
  if (!ok) report.errors.push(name);
}
/** @param {string} path */
async function nav(path) {
  ev(
    `(async()=>{await (await (await import('/sdk/system/apps.ts')).loadAppModule('surf')).open({url:'yore://'+probeIdentity.hostname+${JSON.stringify(path)}});return true;})()`,
  );
  await until(() =>
    doc(
      `document.querySelector('meta[name="yore-document"]') && ${path === "/" ? "document.querySelector('h1')?.textContent.startsWith('Welcome')" : "!!document.querySelector('#request')"}`,
    ),
  );
  if (path !== "/")
    await until(() =>
      doc(`document.querySelector('#request')?.textContent === 'Query: none; POST: none'`),
    );
}
/** @param {string} selector */
function click(selector) {
  const r = geckoRectSchema.parse(
    doc(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`),
  );
  const h = geckoRectSchema.parse(ev("geckoProbeEngine.canvas.getBoundingClientRect().toJSON()"));
  const visible = geckoRectSchema.parse(
    ev(
      `import('/sdk/platform/renderer/dom/compositor.ts').then(c=>{const w=document.querySelector('.yore-window[app="surf"]');return (c.windowHostBitmap(w)||w).getBoundingClientRect().toJSON()})`,
    ),
  );
  const x = r.x + r.width / 2;
  const y = r.y + r.height / 2;
  (report.clicks ??= []).push({ selector, target: r, viewport: h, visible });
  if (
    x < 0 ||
    y < 0 ||
    x >= h.width ||
    y >= h.height ||
    h.x + x < visible.left ||
    h.x + x >= visible.right ||
    h.y + y < visible.top ||
    h.y + y >= visible.bottom
  )
    throw Error(`Guest click is outside the visible viewport: ${selector}`);
  cmd(["mouse", "move", String(Math.round(h.x + x)), String(Math.round(h.y + y))]);
  cmd(["mouse", "down", "left"]);
  cmd(["mouse", "up", "left"]);
}
const inspect = `(()=>{const styles=selector=>{const e=document.querySelector(selector),s=getComputedStyle(e),r=e.getBoundingClientRect();return {font:s.fontFamily.replaceAll('"',''),fontSize:s.fontSize,color:s.color,background:s.backgroundColor,padding:s.padding,x:r.x,y:r.y,width:r.width,height:r.height};};return {h1:styles('h1'),body:styles('body'),input:styles('input'),fonts:Array.from(document.fonts).filter(f=>f.status==='loaded').map(f=>f.family.replaceAll('"','')),script:document.documentElement.dataset.clientScript||null};})()`;
try {
  const flags = `saver=0&welcome=0&${relay ? relay.flags : "mocknet=1"}`;
  if (peerMode) cmd(["open", `${base}/?user=YorePublisher&${flags}`], undefined, publisher);
  cmd(["open", `${base}/?user=YoreNetProbe&${flags}`]);
  cmd(["set", "viewport", "1280", "900"]);
  await until(() =>
    ev(
      "!!navigator.serviceWorker.controller && !!document.querySelector('.yore-taskbar,#yore-taskbar')",
    ),
  );
  if (peerMode) {
    for (const target of [publisher, session]) {
      await until(() =>
        ev(
          "!!navigator.serviceWorker.controller && !!document.querySelector('.yore-taskbar,#yore-taskbar')",
          target,
        ),
      );
      ev("import('/sdk/system/web.ts').then(w=>{w.ensureNetworkForBrowse();return true})", target);
    }
    const identity = identitySchema.parse(
      publish("import('/sdk/system/web/config.ts').then(m=>m.getWebIdentity())"),
    );
    await until(
      () =>
        ev(
          `import('/sdk/system/web.ts').then(w=>w.isReady()&&w.getServers().some(s=>!s.isSelf&&s.pubkey===${JSON.stringify(identity.pubkey)}))`,
        ),
      90000,
    );
    const readerIdentity = identitySchema.parse(
      ev("import('/sdk/system/web/config.ts').then(m=>m.getWebIdentity())"),
    );
    check(
      "reader and publisher have distinct identities",
      identity.pubkey !== readerIdentity.pubkey,
    );
    report.peers = {
      publisher: identity,
      reader: readerIdentity,
      topology: "independent browser processes on one host; a relay of their own and real WebRTC",
    };
  }
  const pointer = geckoPointerSchema.parse(JSON.parse(readFileSync(pointerPath, "utf8")));
  report.image = pointer.image;
  if (traceMode === "buffer") {
    // Capture the transport handoffs without flooding the automation console
    // with location-poll messages and changing the timing of every request.
    ev(
      `(()=>{globalThis.geckoProbeTransportTrace=[];const log=console.log.bind(console);console.log=(...args)=>{if(args[0]==='[gecko-chrome]'){if(args[1]==='transport'){geckoProbeTransportTrace.push({time:performance.now(),event:args[2]});if(geckoProbeTransportTrace.length>10000)geckoProbeTransportTrace.shift();}return;}log(...args);};return true;})()`,
    );
  }
  ev(
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ pointer, fixture: "<!doctype html><title>Ready</title><h1>Ready</h1>", glTrace: false, chromeTrace: traceMode === "1" || traceMode === "buffer" })}))`,
  );
  await until(() => ev("!!globalThis.geckoProbeEngine?.cmd"));
  ev(
    `(async()=>{globalThis.probeIdentity=await (await import('/sdk/system/web/config.ts')).getWebIdentity();globalThis.probeFind=(s,r=document)=>{const found=Array.from(r.querySelectorAll(s));for(const e of r.querySelectorAll('*'))if(e.shadowRoot)found.push(...probeFind(s,e.shadowRoot));return found;};return true;})()`,
  );
  // Resize through the window manager. A CSS write changes the child layout
  // without resizing its compositor bitmap, so later clicks can miss the window.
  const windowRect = geckoRectSchema.parse(
    ev("document.querySelector('.yore-window[app=surf]').getBoundingClientRect().toJSON()"),
  );
  cmd([
    "mouse",
    "move",
    String(Math.round(windowRect.right - 3)),
    String(Math.round(windowRect.bottom - 3)),
  ]);
  cmd(["mouse", "down", "left"]);
  cmd([
    "mouse",
    "move",
    String(Math.round(windowRect.x + 877)),
    String(Math.round(windowRect.y + 737)),
  ]);
  cmd(["mouse", "up", "left"]);
  await until(() => doc("innerHeight>600"));
  await until(() =>
    ev(
      `import('/sdk/platform/renderer/dom/compositor.ts').then(c=>{const w=document.querySelector('.yore-window[app="surf"]'),r=w.getBoundingClientRect(),s=c.windowHostSize(w);return !s||Math.abs(s.width-r.width)<1&&Math.abs(s.height-r.height)<1})`,
    ),
  );
  check("Surf resize updates its compositing host", true);
  if (peerMode) {
    if (!report.peers) throw new Error("Publisher peer identity is unavailable");
    ev(`globalThis.probeIdentity=${JSON.stringify(report.peers.publisher)}`);
  }
  let fixture = readFileSync(new URL("./fixtures/yorenet-document.md", import.meta.url), "utf8");
  const id = identitySchema.parse(ev("probeIdentity"));
  fixture = fixture.replaceAll("{{HOST}}", id.hostname).replaceAll("{{KEY}}", id.pubkey);
  publish(
    `(async()=>{const f=await import('/sdk/system/files.ts');if(!await f.stat('/Home/Library/web/Public/compare'))await f.mkdir('/Home/Library/web/Public/compare');for(const name of ['index.md','result.md'])await f.write('/Home/Library/web/Public/compare/'+name,{type:'webpage',name,body:${JSON.stringify(fixture)}});return true;})()`,
  );
  if (peerMode)
    check(
      "reader has no local copy of the published fixture",
      ev(
        "import('/sdk/system/files.ts').then(f=>f.stat('/Home/Library/web/Public/compare/index.md')).then(f=>!f)",
      ),
    );
  const wire = z
    .looseObject({ body: z.string() })
    .parse(
      ev(
        `(async()=>{const w=await import('/sdk/system/web.ts');return await w.fetchPage(probeIdentity.pubkey,'/compare/',{});})()`,
      ),
    );
  check(
    "publisher returns compiled HTML for directory index",
    wire.body.includes("<h1>YoreNet document check</h1>") && !wire.body.includes("<?wren"),
  );
  const counter =
    '<?wren\nvar count = (Store.get("head-probe") || 0) + 1\nStore.set("head-probe", count)\n?>\n<p id="count"><?= count ?></p>';
  const fullHtml =
    '<!doctype html><html><head><title>Authored HTML</title><style>body {margin:0;padding:12px;background:#ffe6f0;color:#a00050;font-family:Cairo,sans-serif} h1 {font-size:21px}</style></head><body data-authored="yes"><h1>Authored document</h1><p id="request">Query: none; POST: none</p><input value="Native control"><script>document.documentElement.dataset.clientScript="ran"</script></body></html>';
  publish(
    `(async()=>{const f=await import('/sdk/system/files.ts');await f.write('/Home/Library/web/Public/compare/counter.md',{type:'webpage',name:'counter.md',body:${JSON.stringify(counter)}});await f.write('/Home/Library/web/Public/compare/authored.html',{type:'webpage',name:'authored.html',body:${JSON.stringify(fullHtml)}});return true;})()`,
  );
  const head = z
    .looseObject({
      before: z.string(),
      after: z.string(),
      head: z.string(),
      missing: z.unknown().optional(),
    })
    .parse(
      ev(
        `(async()=>{const w=await import('/sdk/system/web.ts');const before=await w.fetchPage(probeIdentity.pubkey,'/compare/counter.md',{});const head=await w.fetchHead(probeIdentity.pubkey,'/compare/counter.md');const after=await w.fetchPage(probeIdentity.pubkey,'/compare/counter.md',{});let missing;try{await w.fetchHead(probeIdentity.pubkey,'/missing.md')}catch(e){missing=e.code}return {before:before.body,after:after.body,head:head.body,missing};})()`,
      ),
    );
  check(
    "HEAD preserves counter state and missing-file errors",
    head.before.includes('id="count">1</p>') &&
      head.after.includes('id="count">2</p>') &&
      head.head === "" &&
      head.missing === "ENOENT",
    head,
  );
  {
    cmd(["set", "media", "light"]);
    ev("import('/sdk/system/appearance.ts').then((m) => (m.setAccent('blue'), true))");
    await nav("/");
    await until(() =>
      doc(
        `Array.from(document.fonts).some(f=>f.family.includes('Cairo')&&f.status==='loaded') && Array.from(document.fonts).some(f=>f.family.includes('Chakra Petch')&&f.status==='loaded')`,
      ),
    );
    report.samples[`${engine}-starter`] = sampleSchema.parse(doc(inspect));
    cmd(["screenshot", `${output}/${engine}-starter.png`]);
    await nav("/compare/");
    await until(() => doc(`document.fonts.status==='loaded'`));
    check(
      `${engine}: Markdown heading and table`,
      doc(
        `document.querySelector('h1')?.textContent==='YoreNet document check' && !!document.querySelector('table')`,
      ),
    );
    check(
      `${engine}: page script runs`,
      doc(`document.documentElement.dataset.clientScript==='ran'`),
    );
    /** @type {readonly (readonly [string, string])[]} */
    const linkCases = [
      ["#relative", "relative"],
      ["#explicit", "explicit"],
      ["#key-link", "key"],
    ];
    for (const [selector, expected] of linkCases) {
      click(selector);
      await until(() =>
        doc(
          `document.querySelector('#request')?.textContent.includes(${JSON.stringify("Query: " + expected)})`,
        ),
      );
      check(`${engine}: ${selector} navigation`, true);
      await nav("/compare/");
    }
    /** @type {readonly (readonly [string, string])[]} */
    const formCases = [
      ["#get-form button", "Query: Hello world + café"],
      ["#post-form button", "POST: Hello world + café"],
      ["#override-form button", "Query: Override"],
    ];
    for (const [selector, expected] of formCases) {
      click(selector);
      await until(() =>
        doc(
          `document.querySelector('#request')?.textContent.includes(${JSON.stringify(expected)})`,
        ),
      );
      check(`${engine}: ${selector} action and encoded fields`, true);
      if (selector.includes("post-form"))
        check(
          `${engine}: POST retains action query`,
          doc(`document.querySelector('#request').textContent.includes('Query: action')`),
        );
      await nav("/compare/");
    }
    click("#choice");
    await until(() =>
      ev(
        `Array.from(document.querySelectorAll('body > div > canvas[tabindex="-1"]')).some(c=>c.clientWidth>0&&c.clientHeight>0)`,
      ),
    );
    check("gecko: sandboxed page opens native dropdown", true);
    cmd(["press", "ArrowDown"]);
    cmd(["press", "Enter"]);
    await until(() => doc(`document.querySelector('#choice').value==='Second'`));
    check(`${engine}: native dropdown selection`, true);
    doc(`delete document.documentElement.dataset.clientScript`);
    click("#inline-script");
    check(
      `${engine}: inline handler runs`,
      doc(`document.documentElement.dataset.clientScript==='ran'`),
    );
    report.samples[`${engine}-blue`] = sampleSchema.parse(doc(inspect));
    cmd(["screenshot", `${output}/${engine}-blue.png`]);
    click("#keep");
    cmd(["press", "Home"]);
    cmd(["press", "Shift+ArrowRight"]);
    const before = doc(
      `({value:document.querySelector('#keep').value,start:document.querySelector('#keep').selectionStart,end:document.querySelector('#keep').selectionEnd})`,
    );
    ev("import('/sdk/system/appearance.ts').then((m) => (m.setAccent('green'), true))");
    await until(() =>
      doc(`getComputedStyle(document.querySelector('h1')).color==='rgb(25, 105, 55)'`),
    );
    check(
      `${engine}: live accent keeps value and selection`,
      JSON.stringify(before) ===
        JSON.stringify(
          doc(
            `({value:document.querySelector('#keep').value,start:document.querySelector('#keep').selectionStart,end:document.querySelector('#keep').selectionEnd})`,
          ),
        ),
    );
    cmd(["set", "media", "dark"]);
    await until(() =>
      doc(`getComputedStyle(document.querySelector('h1')).color==='rgb(115, 215, 155)'`),
    );
    check(
      `${engine}: authored input color survives`,
      doc(`getComputedStyle(document.querySelector('#authored')).color==='rgb(160, 0, 80)'`),
    );
    report.samples[`${engine}-dark-green`] = sampleSchema.parse(doc(inspect));
    cmd(["screenshot", `${output}/${engine}-dark-green.png`]);
    await nav("/compare/authored.html");
    await until(() =>
      doc(`document.body.dataset.authored==='yes' && document.fonts.status==='loaded'`),
    );
    check(
      `${engine}: full HTML retains authored document`,
      doc(
        `!document.body.classList.contains('md-doc') && getComputedStyle(document.body).backgroundColor==='rgb(255, 230, 240)' && getComputedStyle(document.querySelector('h1')).fontSize==='21px'`,
      ),
    );
    check(
      `${engine}: full HTML script runs`,
      doc(`document.documentElement.dataset.clientScript==='ran'`),
    );
    report.samples[`${engine}-authored`] = sampleSchema.parse(doc(inspect));
    cmd(["screenshot", `${output}/${engine}-authored.png`]);
  }
  for (const [mode, color, background] of [
    ["blue", "rgb(40, 70, 140)", "rgb(242, 246, 250)"],
    ["dark-green", "rgb(115, 215, 155)", "rgb(17, 34, 23)"],
  ]) {
    const sample = report.samples[`gecko-${String(mode)}`];
    if (!sample) throw new Error(`Missing ${String(mode)} document sample`);
    check(
      `${String(mode)}: document theme`,
      sample.h1.color === color && sample.body.background === background,
      sample,
    );
    check(
      `${String(mode)}: document fonts`,
      sample.h1.font === '"Chakra Petch", sans-serif' &&
        sample.body.font === "Cairo, sans-serif" &&
        sample.input.font === "VT323, sans-serif",
      sample,
    );
  }
  check("Surf has no host iframe renderer", ev("probeFind('iframe').length === 0"));
  const localMarkdown = "# Local document\n\nLocal **Markdown** with bundled fonts.";
  ev(
    `(async()=>{const f=await import('/sdk/system/files.ts');await f.write('/Home/Documents/default-browser.md',{type:'note',name:'default-browser.md',body:${JSON.stringify(localMarkdown)}});await (await (await import('/sdk/system/apps.ts')).loadAppModule('surf')).open({url:'file:///Home/Documents/default-browser.md'});return true;})()`,
  );
  await until(() =>
    doc(
      `document.querySelector('h1')?.textContent==='Local document' && document.fonts.status==='loaded'`,
    ),
  );
  await until(() =>
    doc(
      `Array.from(document.fonts).some(f=>f.family.includes('Cairo')&&f.status==='loaded') && Array.from(document.fonts).some(f=>f.family.includes('Chakra Petch')&&f.status==='loaded')`,
    ),
  );
  check("local Markdown uses bundled fonts", true);
  await until(() => cmd(["snapshot"]).includes("DEFAULT-BROWSER.MD"));
  check("local document title reaches Surf", doc("document.title==='default-browser.md'"));
  check(
    "local Markdown follows the current accent",
    doc(`getComputedStyle(document.querySelector('h1')).color==='rgb(115, 215, 155)'`),
  );
  cmd(["screenshot", `${output}/gecko-local-markdown.png`]);
  ev(
    `(async()=>{const surf=await (await import('/sdk/system/apps.ts')).loadAppModule('surf');await surf.open({url:'unsupported:example'});return true;})()`,
  );
  check(
    "unsupported addresses use native status UI",
    cmd(["snapshot"]).includes("Unsupported address") && ev("probeFind('iframe').length===0"),
  );
  ev(
    `(async()=>{await (await (await import('/sdk/system/apps.ts')).loadAppModule('surf')).reload();return true;})()`,
  );
  check("Reload retries the attempted address", cmd(["snapshot"]).includes("Unsupported address"));
  cmd(["screenshot", `${output}/surf-native-status.png`]);
  ev(
    `(async()=>{await (await (await import('/sdk/system/apps.ts')).loadAppModule('surf')).back();return true;})()`,
  );
  check(
    "Back dismisses status without changing the document",
    doc(`document.querySelector('h1')?.textContent==='Local document'`) &&
      ev("geckoProbeEngine.canvas.getBoundingClientRect().width>0"),
  );
  ev(
    `(async()=>{await (await (await import('/sdk/system/apps.ts')).loadAppModule('surf')).back();return true;})()`,
  );
  await until(() => doc(`document.body.dataset.authored==='yes'`));
  ev(
    `(async()=>{await (await (await import('/sdk/system/apps.ts')).loadAppModule('surf')).forward();return true;})()`,
  );
  await until(() => doc(`document.querySelector('h1')?.textContent==='Local document'`));
  check("engine Back and Forward survive a native status screen", true);
  if (peerMode) {
    const peers = report.peers;
    if (!peers) throw new Error("Publisher peer results are unavailable");
    peers.requests = z
      .array(requestSchema)
      .parse(publish("import('/sdk/system/web/request-log.ts').then(m=>m.getLog())"));
    // Gecko asks through the reader's own gateway, so every request reaches
    // the publisher over YoreNet, as the reader's.
    for (const kind of ["get", "head", "post"])
      check(
        `publisher served ${kind} requests`,
        peers.requests.some((r) => r.kind === kind && r.ok && r.peer !== "self"),
      );
    peers.connections = ev("import('/sdk/system/yorenet.ts').then(n=>n.getConnections())");
  }
} catch (error) {
  report.errors.push(String(error));
  try {
    report.failure = {
      page: doc(`({url:location.href,title:document.title,text:document.body.innerText})`),
      host: ev(
        `({url:location.href,engineDestroyed:geckoProbeEngine.destroyed,queue:geckoProbeEngine.queue.length})`,
      ),
    };
    writeFileSync(`${output}/console.txt`, cmd(["console"]));
    cmd(["screenshot", `${output}/failure.png`]);
  } catch {}
  throw error;
} finally {
  if (traceMode === "buffer") {
    try {
      writeFileSync(
        `${output}/transport.json`,
        JSON.stringify(ev("geckoProbeTransportTrace"), null, 2) + "\n",
      );
    } catch {}
  }
  writeFileSync(`${output}/report.json`, JSON.stringify(report, null, 2) + "\n");
  if (process.env.YORE_PROBE_KEEP_OPEN !== "1") {
    cmd(["close"]);
    if (peerMode) cmd(["close"], undefined, publisher);
  }
}
if (report.errors.length) process.exitCode = 1;
console.log(JSON.stringify({ checks: report.checks.length, errors: report.errors }));
