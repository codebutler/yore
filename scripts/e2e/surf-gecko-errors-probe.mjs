#!/usr/bin/env node
// Socket failure paths and IPv6 scopes through Surf's installed Gecko.
// node scripts/e2e/surf-gecko-errors-probe.mjs BASE POINTER_JSON OUT_DIR
//
// A refused connection and an unknown host must end on Gecko's error page
// rather than hang; the engine must receive the live L3 scope catalogue; and a
// scoped IPv6 URL is reported as Gecko treats it (Firefox's URL parser follows
// the WHATWG grammar, which has no zone identifiers). GECKO_PROBE_ISO_URL
// selects an exact local image.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";

const [base, pointerPath, output] = process.argv.slice(2);
if (!base || !pointerPath || !output)
  throw Error("Usage: surf-gecko-errors-probe.mjs BASE POINTER_JSON OUT_DIR");
const cli = resolve("node_modules/.bin/agent-browser");
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "errors"], {
  encoding: "utf8",
  timeout: 10000,
});
if (scope.status !== 0) throw Error(scope.stderr);
const session = `${scope.stdout.trim()}-${process.pid}`;
const pointer = JSON.parse(readFileSync(pointerPath, "utf8"));
const report = { image: pointer.image, checks: [], errors: [] };
mkdirSync(output, { recursive: true });
function cmd(args, input) {
  const result = spawnSync(cli, ["--session", session, ...args], {
    input,
    encoding: "utf8",
    timeout: 70000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0) throw Error(result.stderr || result.stdout || String(result.error));
  return result.stdout.trim();
}
function ev(source, timeout = 20000) {
  const result = JSON.parse(
    cmd(
      ["--json", "eval", "--stdin"],
      `Promise.race([(${source}),new Promise((_,reject)=>setTimeout(()=>reject(Error('Evaluation timeout')),${timeout}))])`,
    ),
  );
  if (!result.success) throw Error(result.error);
  return result.data.result;
}
function doc(source) {
  return JSON.parse(
    ev(`geckoProbeEngine.evalChrome(${JSON.stringify(`JSON.stringify(${source})`)})`, 5000),
  );
}
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail });
  if (!ok) report.errors.push(name);
}
async function until(fn, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((done) => setTimeout(done, 500));
  }
  return false;
}
const open = (url) =>
  ev(
    `import('/sdk/system/apps.ts').then(a=>a.loadAppModule('surf')).then(m=>m.open({url:${JSON.stringify(url)}})).then(()=>true)`,
  );
const page = () => doc("({href:location.href,uri:document.documentURI,title:document.title})");

try {
  cmd(["--pin-tab", "open", `${base}/?user=errors-${process.pid}&saver=0&welcome=0&mocknet=1`]);
  await until(() =>
    ev("!!navigator.serviceWorker.controller && !!document.querySelector('#yore-taskbar')"),
  );
  cmd(["set", "viewport", "1280", "900"]);
  ev("(localStorage['yore.gecko.sessionDebug']='1',true)");
  ev("import('/sdk/system/web.ts').then(w=>{w.ensureNetworkForBrowse();return true})");
  ev(
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ pointer, isoUrl: process.env.GECKO_PROBE_ISO_URL, fixture: "<!doctype html><title>Ready</title><h1>Ready</h1>" })}))`,
    60000,
  );
  check("engine starts", await until(() => ev("!!globalThis.geckoProbeEngine?.cmd"), 120000));
  await until(() => doc("document.title") === "Ready");

  // The page side pushes the catalogue every two seconds while unparked.
  await until(() => ev("(globalThis.geckoProbeEngine?.scopes?.length ?? 0) > 0"), 10000);
  const scopes = ev("JSON.stringify(globalThis.geckoProbeEngine.scopes)");
  const host = ev("import('/sdk/system/vnet.ts').then(v=>JSON.stringify(v.getHostScopes()))");
  report.scopes = JSON.parse(scopes);
  check(
    "engine receives the live L3 scope catalogue",
    report.scopes.length > 0 && scopes === host,
    { engine: report.scopes, host: JSON.parse(host) },
  );

  // Port 1 is on Gecko's blocked-port list; 8079 is an ordinary closed port.
  const home = async (from) => {
    const before = Date.now();
    open("file:///Home/Documents/gecko-probe.html");
    const back = await until(
      () => !/neterror/.test(page().uri) && doc("document.title") === "Ready",
      10000,
    );
    const detail = { back, ms: Date.now() - before, ...page() };
    (report.home ??= []).push(detail);
    check(`${from}: returns to the local page`, back, detail);
    cmd(["screenshot", join(output, `return-from-${from.replace(/ /g, "-")}.png`)]);
  };
  // pc's resolver answers every name under yore.internal, so an unknown name
  // fails at connect (after Gecko's HTTPS upgrade) rather than at DNS.
  let previous = "initial navigation";
  for (const [name, url, code] of [
    ["refused connection", "http://local.buzz.internal:8079/", "connectionFailure"],
    ["unknown yore.internal name", "http://no-such-host.yore.internal/", "connectionFailure"],
  ]) {
    await home(previous);
    const before = Date.now();
    const host = new URL(url).host;
    open(url);
    const ended = await until(() => {
      const state = page();
      return state.href.includes(host) && /about:neterror/.test(state.uri);
    }, 60000);
    const state = page();
    check(`${name}: ends on Gecko's error page`, ended && state.uri.includes(`e=${code}`), {
      ...state,
      ms: Date.now() - before,
    });
    cmd(["screenshot", join(output, `${name.replace(/ /g, "-")}.png`)]);
    previous = name;
  }

  // A zone identifier in an http URL: record what the engine does with it.
  await home(previous);
  await new Promise((done) => setTimeout(done, 3000));
  const connects = ev("geckoProbeSockets.filter(e=>e.op==='connect').length");
  const parsed = doc(
    "['http://[fe80::1%251]/','http://[fe80::1%25lan]/','http://[fe80::1%1]/'].map(u=>{try{return new URL(u).href}catch(e){return String(e)}})",
  );
  open("http://[fe80::1%251]/");
  await new Promise((done) => setTimeout(done, 5000));
  const after = page();
  const scopedConnects = ev(
    `geckoProbeSockets.slice(${connects}).filter(e=>e.op==='connect'&&/fe80/i.test(e.host)).map(e=>e.host+'/'+e.scope)`,
  );
  report.scopedUrl = { parsed, after, connects: scopedConnects };
  check(
    "scoped URL: rejected by the URL parser, no socket opened",
    parsed.every((value) => /TypeError/.test(value)) && scopedConnects.length === 0,
    report.scopedUrl,
  );
} catch (error) {
  report.errors.push(String(error));
} finally {
  try {
    writeFileSync(join(output, "console.txt"), cmd(["console"]));
  } catch {}
  try {
    writeFileSync(
      join(output, "sockets.json"),
      ev("JSON.stringify(globalThis.geckoProbeSockets ?? [])"),
    );
  } catch {}
  writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  try {
    cmd(["close"]);
  } catch {}
}
console.log(JSON.stringify(report, null, 2));
if (report.errors.length) process.exitCode = 1;
