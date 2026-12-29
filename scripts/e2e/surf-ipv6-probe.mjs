#!/usr/bin/env node
import { z } from "zod";
import { geckoPointerSchema, geckoRectSchema } from "./lib/gecko-report-schemas.mjs";
const peerSchema = z.looseObject({
  pubkey: z.string(),
  hostname: z.string(),
  ipv6: z.string(),
  named: z.string(),
  keyed: z.string(),
});
const rawSchema = z.looseObject({ status: z.string(), page: z.boolean(), publisher: z.boolean() });
// Real YoreNet HTTP through Surf's installed Gecko socket bridge.
// node scripts/e2e/surf-ipv6-probe.mjs BASE POINTER_JSON OUT_DIR
// YORE_PROBE_PEERS=1 publishes in a separate browser with real WebRTC transport
// and a relay of this script's own on this computer.
// YORE_PROBE_PREFLIGHT=1 uses normal connectivity probes and so the PUBLIC
// YoreNet, where others see these desktops; without it nothing leaves this
// computer. HTTP responses are never mocked.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { startLocalRelay } from "./lib/local-relay.mjs";

const [base, pointerPath, output] = process.argv.slice(2);
if (!base || !pointerPath || !output)
  throw Error("Usage: surf-ipv6-probe.mjs BASE POINTER_JSON OUT_DIR");
const cli = resolve("node_modules/.bin/agent-browser");
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "ipv6"], {
  encoding: "utf8",
  timeout: 10000,
});
if (scope.status !== 0) throw Error(scope.stderr);
const reader = `${scope.stdout.trim()}-${String(process.pid)}`;
const peerMode = process.env.YORE_PROBE_PEERS === "1";
const preflight = process.env.YORE_PROBE_PREFLIGHT === "1";
const publisher = peerMode ? `${reader}-publisher` : reader;
const relay = peerMode && !preflight ? await startLocalRelay() : null;
// The same on every call: agent-browser starts another browser for new ones.
const launch = relay ? ["--args", `--mute-audio,${relay.browserArgs}`] : [];
const pointer = geckoPointerSchema.parse(JSON.parse(readFileSync(pointerPath, "utf8")));
/** @type {Record<string,unknown>&{image:z.infer<typeof geckoPointerSchema>["image"],peerMode:boolean,preflight:boolean,checks:{name:string,ok:boolean,detail?:unknown}[],errors:string[],raw?:z.infer<typeof rawSchema>}} */
const report = { image: pointer.image, peerMode, preflight, checks: [], errors: [] };
mkdirSync(output, { recursive: true });
/** @param {string} target @param {string[]} args @param {string} [input] */
function cmd(target, args, input) {
  const result = spawnSync(cli, ["--session", target, ...launch, ...args], {
    input,
    encoding: "utf8",
    timeout: 70000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0) throw Error(result.stderr || result.stdout || String(result.error));
  return result.stdout.trim();
}
/** @param {string} target @param {string} source @param {number} [timeout] @returns {unknown} */
function ev(target, source, timeout = 20000) {
  const result = z
    .looseObject({
      success: z.boolean(),
      error: z.string().nullable().optional(),
      data: z.looseObject({ result: z.unknown().optional() }).optional(),
    })
    .parse(
      JSON.parse(
        cmd(
          target,
          ["--json", "eval", "--stdin"],
          `Promise.race([(${source}),new Promise((_,reject)=>setTimeout(()=>reject(Error('Evaluation timeout')),${String(timeout)}))])`,
        ),
      ),
    );
  if (!result.success) throw Error(result.error ?? "agent-browser evaluation failed");
  if (!result.data) throw new Error("agent-browser evaluation omitted its data envelope");
  return result.data.result;
}
/** @param {string} source @returns {unknown} */
function doc(source) {
  return /** @type {unknown} */ (
    JSON.parse(
      z
        .string()
        .parse(
          ev(
            reader,
            `geckoProbeEngine.evalChrome(${JSON.stringify(`JSON.stringify(${source})`)})`,
            5000,
          ),
        ),
    )
  );
}
/** @param {string} name @param {unknown} ok @param {unknown} [detail] */
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail });
  if (!ok) report.errors.push(name);
}
/** @param {()=>unknown} fn @param {number} [timeout] */
async function until(fn, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((done) => setTimeout(done, 500));
  }
  throw Error("Timed out waiting for page or peer");
}
// The worker session paints into a transferred canvas, which the page cannot
// read back, so the evidence is the desktop screenshot of each page.
/** @param {string} selector */
function click(selector) {
  const rect = geckoRectSchema.parse(
    doc(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`),
  );
  const canvas = geckoRectSchema.parse(
    ev(reader, "geckoProbeEngine.canvas.getBoundingClientRect().toJSON()"),
  );
  cmd(reader, [
    "mouse",
    "move",
    String(Math.round(canvas.x + rect.x + rect.width / 2)),
    String(Math.round(canvas.y + rect.y + rect.height / 2)),
  ]);
  cmd(reader, ["mouse", "down", "left"]);
  cmd(reader, ["mouse", "up", "left"]);
}
try {
  for (const target of new Set([publisher, reader])) {
    cmd(target, [
      "--pin-tab",
      "open",
      `${base}/?user=${target}&saver=0&welcome=0${preflight ? "" : `&${relay ? relay.flags : "mocknet=1"}`}`,
    ]);
    await until(() =>
      ev(
        target,
        "!!navigator.serviceWorker.controller && !!document.querySelector('.yore-taskbar,#yore-taskbar')",
      ),
    );
    if (preflight) ev(target, 'localStorage["yore.network.discoveryDebug"]="1"');
    ev(target, "import('/sdk/system/web.ts').then(w=>{w.ensureNetworkForBrowse();return true})");
  }
  cmd(reader, ["set", "viewport", "1280", "900"]);
  const peer = peerSchema.parse(
    ev(
      publisher,
      `(async()=>{
    const id=await(await import('/sdk/system/web/config.ts')).getWebIdentity();
    const a=await import('/sdk/system/vnet/internal/yore6-addr.ts');
    const d=await import('/sdk/system/vnet/internal/proxy/dns.ts');
    return {...id,ipv6:a.toIpv6(a.IDENTITY_YORE,id.pubkey),named:d.formatProxyNodeUrl({...id,zone:'yore.internal'}),keyed:d.formatProxyNodeUrl({...id,hostname:'',zone:'yore.internal'})};
  })()`,
    ),
  );
  report.publisher = peer;
  const fixture = `# IPv6 socket bridge verified

<p id="publisher" hidden>${peer.pubkey}</p>
<p>Published through YoreNet HTTP.</p>
<p id="request">Request: <?= Req.query("case") || "none" ?></p>

| Layer | Result |
| --- | --- |
| Markdown | Rendered by publisher |
| TCP | YoreNet virtual network |

<a id="relative" href="next.md?case=relative">Follow relative link</a>
<form method="get" action="next.md"><input name="case" value="form"><button id="submit">Submit GET</button></form>
`;
  ev(
    publisher,
    `(async()=>{
    const f=await import('/sdk/system/files.ts');
    const dir='/Home/Library/web/Public/ipv6-probe';
    if(!await f.stat(dir))await f.mkdir(dir);
    for(const name of ['index.md','next.md'])await f.write(dir+'/'+name,{type:'webpage',name,body:${JSON.stringify(fixture)}});
    return true;
  })()`,
  );
  if (peerMode) {
    await until(
      () =>
        ev(
          reader,
          `import('/sdk/system/web.ts').then(w=>w.getServers().some(s=>!s.isSelf&&s.pubkey===${JSON.stringify(peer.pubkey)}))`,
        ),
      90000,
    );
    check(
      "reader has no local fixture",
      ev(
        reader,
        "import('/sdk/system/files.ts').then(f=>f.stat('/Home/Library/web/Public/ipv6-probe/index.md')).then(v=>!v)",
      ),
    );
    report.topology =
      "Independent browser profiles on one host; actual signaling, WebRTC and virtual TCP. Not a cross-NAT test.";
  }
  if (preflight) {
    for (const target of new Set([publisher, reader])) {
      const log = cmd(target, ["console"]);
      const left = log.indexOf("[network-discovery] relay-probe-left");
      const join = log.indexOf("[network-discovery] room-join");
      check(
        `${target === publisher ? "publisher" : "reader"}: probe cleanup precedes application rooms`,
        left >= 0 && join > left,
      );
    }
  }
  report.raw = rawSchema.parse(
    ev(
      reader,
      `(async()=>{
    const socket=await(await import('/sdk/system/vnet.ts')).hostConnect(${JSON.stringify(peer.ipv6)},80,"browser");
    return await new Promise((resolve,reject)=>{
      let text='';const timer=setTimeout(()=>{socket.close();reject(Error('HTTP timeout'))},10000);
      socket.onData=bytes=>text+=new TextDecoder().decode(bytes);
      socket.onClose=error=>{clearTimeout(timer);error?reject(Error('HTTP socket error')):resolve({status:text.split('\\r\\n')[0],page:text.includes('IPv6 socket bridge verified'),publisher:text.includes(${JSON.stringify(peer.pubkey)})})};
      socket.send(new TextEncoder().encode(${JSON.stringify(`GET /ipv6-probe/ HTTP/1.1\r\nHost: [${peer.ipv6}]\r\nConnection: close\r\n\r\n`)}));
    });
  })()`,
      30000,
    ),
  );
  check(
    "raw IPv6 HTTP reaches the publisher",
    report.raw.status === "HTTP/1.1 200 OK" && report.raw.page && report.raw.publisher,
    report.raw,
  );
  ev(
    reader,
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ pointer, isoUrl: process.env.GECKO_PROBE_ISO_URL, fixture: "<!doctype html><title>Ready</title><h1>Ready</h1>", chromeTrace: true, env: process.env.GECKO_PROBE_MOZ_LOG ? { MOZ_LOG: process.env.GECKO_PROBE_MOZ_LOG } : undefined })}))`,
    60000,
  );
  await until(() => ev(reader, "!!globalThis.geckoProbeEngine?.cmd"));
  for (const [kind, root] of [
    ["named", peer.named],
    ["keyed", peer.keyed],
    ["ipv6", `http://[${peer.ipv6}]/`],
    ["friendly", `http://${peer.hostname.toLowerCase()}/`],
  ]) {
    const url = `${String(root)}ipv6-probe/?case=${String(kind)}`;
    ev(
      reader,
      `import('/sdk/system/apps.ts').then(a=>a.loadAppModule('surf')).then(m=>m.open({url:${JSON.stringify(url)}})).then(()=>true)`,
    );
    try {
      await until(() =>
        doc(
          `document.querySelector('#publisher')?.textContent===${JSON.stringify(peer.pubkey)} && document.querySelector('#request')?.textContent===${JSON.stringify(`Request: ${String(kind)}`)}`,
        ),
      );
      const page = z
        .looseObject({
          href: z.string(),
          h1: z.string().optional(),
          table: z.boolean(),
          fonts: z.array(z.string()),
        })
        .parse(
          doc(
            `({href:location.href,h1:document.querySelector('h1')?.textContent,table:!!document.querySelector('table'),fonts:Array.from(document.fonts).filter(f=>f.status==='loaded').map(f=>f.family)})`,
          ),
        );
      check(
        `${String(kind)}: page, query and original HTTP origin`,
        page.href === url && page.h1 === "IPv6 socket bridge verified" && page.table,
        page,
      );
      await until(() =>
        doc("Array.from(document.fonts).some(f=>f.status==='loaded'&&f.family.includes('Cairo'))"),
      );
      check(`${String(kind)}: font subresource loads`, true);
      cmd(reader, ["screenshot", join(output, `${String(kind)}.png`)]);
      click("#relative");
      await until(() =>
        doc("document.querySelector('#request')?.textContent==='Request: relative'"),
      );
      check(
        `${String(kind)}: relative navigation preserves origin`,
        doc("location.href") === `${String(root)}ipv6-probe/next.md?case=relative`,
      );
      click("#submit");
      await until(() => doc("document.querySelector('#request')?.textContent==='Request: form'"));
      check(
        `${String(kind)}: GET form preserves origin`,
        doc("location.href") === `${String(root)}ipv6-probe/next.md?case=form`,
      );
    } catch (error) {
      /** @type {unknown} */
      let state = null;
      try {
        state = doc(
          "({href:location.href,ready:document.readyState,request:document.querySelector('#request')?.textContent,fonts:Array.from(document.fonts).map(f=>f.family+':'+f.status)})",
        );
      } catch (stateError) {
        state = String(stateError);
      }
      check(`${String(kind)}: renders within deadline`, false, { error: String(error), state });
      cmd(reader, ["screenshot", join(output, `${String(kind)}-failure.png`)]);
    }
  }
} catch (error) {
  report.errors.push(String(error));
} finally {
  try {
    writeFileSync(join(output, "console.txt"), cmd(reader, ["console"]));
  } catch {}
  try {
    writeFileSync(
      join(output, "sockets.json"),
      z.string().parse(ev(reader, "JSON.stringify(globalThis.geckoProbeSockets ?? [])")),
    );
  } catch {}
  writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  for (const target of new Set([publisher, reader])) {
    try {
      cmd(target, ["close"]);
    } catch {}
  }
}
console.log(JSON.stringify(report, null, 2));
if (report.errors.length) process.exitCode = 1;
