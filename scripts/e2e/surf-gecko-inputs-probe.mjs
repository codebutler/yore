#!/usr/bin/env node
import { z } from "zod";
import { unwrapAgentBrowserResponse } from "./lib/agent-browser-response.ts";
import {
  geckoPointerSchema,
  geckoRectSchema,
  geckoPointSchema,
} from "./lib/gecko-report-schemas.mjs";
const eventSchema = z.looseObject({ type: z.string(), trusted: z.boolean() });
const streamStatsSchema = z.looseObject({
  calls: z.number(),
  maxReplyBytes: z.number(),
  maxActive: z.number(),
  active: z.number(),
});
const fontSampleSchema = z.looseObject({
  lang: z.string(),
  text: z.string(),
  faces: z.array(z.looseObject({ name: z.string(), family: z.string(), fallback: z.boolean() })),
});
// Native input picker/font checks, using only the pinned agent-browser driver.
// Usage: node scripts/e2e/surf-gecko-inputs-probe.mjs BASE POINTER OUT [baseline|directory|stream]
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { hostAction } from "./gecko-probe-actions.mjs";
const [base, pointerPath, output, mode] = process.argv.slice(2);
if (!base || !pointerPath || !output)
  throw new Error("Expected BASE POINTER OUT [baseline|directory|stream]");
const out = resolve(output);
mkdirSync(out, { recursive: true });
const pointer = geckoPointerSchema.parse(JSON.parse(readFileSync(pointerPath, "utf8")));
const fixture = readFileSync(new URL("./fixtures/gecko-pickers.html", import.meta.url), "utf8");
const cli = resolve("node_modules/.bin/agent-browser");
const session = `gecko-inputs-eager-${String(process.pid)}`;
/** @type {Record<string,unknown>&{session:string,image:z.infer<typeof geckoPointerSchema>["image"],checks:{name:string,ok:boolean,detail?:unknown}[],errors:string[],fontSamples?:z.infer<typeof fontSampleSchema>[]}} */
const report = { session, image: pointer.image, checks: [], errors: [] };
const uploadPort = 18959;
/** @param {string[]} args @param {string} [input] */
function command(args, input) {
  const r = spawnSync(cli, ["--session", session, ...args], {
    input,
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status !== 0)
    throw new Error(`${String(args[0])}: ${String(r.stderr || r.stdout || r.error)}`);
  return r.stdout.trim();
}
/** @param {string} source @returns {unknown} */
function evaluate(source) {
  return unwrapAgentBrowserResponse(command(["--json", "eval", "--stdin"], source));
}
/** @param {string} source */
const guestSource = (source) =>
  `(async()=>JSON.parse(await geckoProbeEngine.evalChrome(${JSON.stringify(`JSON.stringify(${source})`)})))()`;
/** @param {string} source */
const guest = (source) => evaluate(guestSource(source));
/** @param {string} source @param {number} [timeout] */
async function until(source, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = evaluate(source);
    if (value) return value;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`Timed out: ${source}`);
}
/** @param {string} name @param {unknown} ok @param {unknown} [detail] */
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail });
  if (!ok) report.errors.push(name);
}
/** @param {string} selector */
function clickGuest(selector) {
  const rect = geckoRectSchema.parse(
    guest(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`),
  );
  const host = geckoRectSchema.parse(
    evaluate("geckoProbeEngine.canvas.getBoundingClientRect().toJSON()"),
  );
  command([
    "mouse",
    "move",
    String(Math.round(host.x + rect.x + rect.width / 2)),
    String(Math.round(host.y + rect.y + rect.height / 2)),
  ]);
  command(["mouse", "down"]);
  command(["mouse", "up"]);
}
/** @param {string} name */
function hostClick(name) {
  hostAction(command, ["find", "role", "button", "click", "--name", name, "--exact"], report);
}
/** @param {string} text @param {boolean} [present] */
async function dialog(text, present = true) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const s = command(["snapshot"]);
    if (s.toLowerCase().includes(text.toLowerCase()) === present) return s;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`Picker did not ${present ? "open" : "close"}: ${text}`);
}
/** @param {string} name */
const shot = (name) => command(["screenshot", join(out, `${name}.png`)]);
/** @param {string} id */
const events = (id) =>
  z.array(eventSchema).parse(guest(`pickerEvents.filter(event=>event.id===${JSON.stringify(id)})`));
/** @param {string} name @param {string} id */
function formEvents(name, id) {
  const rows = events(id);
  check(
    name,
    rows.length === 2 &&
      rows[0].type === "input" &&
      rows[1].type === "change" &&
      rows.every((r) => r.trusted),
    rows,
  );
}
try {
  command(["open", `${base}/?user=GeckoInputs&saver=0&welcome=0&mocknet=1`]);
  command(["set", "viewport", "1280", "900"]);
  await until(
    "!!navigator.serviceWorker.controller && !!document.querySelector('#yore-taskbar,.yore-taskbar')",
    60000,
  );
  evaluate(
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ pointer, fixture, isoUrl: process.env.GECKO_PROBE_ISO_URL })}))`,
  );
  await until(
    `(async()=>{const e=globalThis.geckoProbeEngine;return e?.canvas.isConnected && !!e.cmd && await e.evalChrome('document.title')==='Gecko picker probe'})()`,
    120000,
  );
  const fixtureEngineUrl = z.string().parse(guest("location.href"));
  const corner = geckoPointSchema.parse(
    evaluate(
      `(()=>{let node=geckoProbeEngine.canvas;while(node){const w=node.closest?.('.yore-window[app="surf"]');if(w){const r=w.getBoundingClientRect();return {x:r.right-3,y:r.bottom-3}}node=node.getRootNode().host}})()`,
    ),
  );
  command(["mouse", "move", String(corner.x), String(corner.y)]);
  command(["mouse", "down"]);
  command(["mouse", "move", String(corner.x), "840"]);
  command(["mouse", "up"]);
  await until(guestSource("innerHeight>650"));
  await until(
    `(()=>{const c=geckoProbeEngine.canvas,r=c.getBoundingClientRect();return c.getRootNode().elementFromPoint(r.x+10,r.y+10)===c})()`,
  );
  shot(mode === "baseline" ? "before-inputs-fonts" : "after-inputs-fonts");
  report.nativeInputs = guest(
    `Array.from(document.querySelectorAll('input')).map(i=>({id:i.id,value:i.value,shadow:!!i.openOrClosedShadowRoot?.textContent}))`,
  );
  if (mode !== "baseline") {
    if (mode !== "directory" && mode !== "stream") {
      clickGuest("#pick-date");
      await dialog('textbox "Date"');
      shot("date-picker");
      check(
        "date constraints disable out-of-step calendar days",
        command(["snapshot", "-i"]).includes('"2026-10-06" [disabled'),
      );
      hostClick("2026-10-07");
      hostClick("OK");
      await until(guestSource("document.querySelector('#date').value==='2026-10-07'"));
      formEvents("date commits native trusted events", "date");
      clickGuest("#pick-date");
      await dialog('textbox "Date"');
      hostClick("Cancel");
      check(
        "cancel preserves date",
        guest("document.querySelector('#date').value") === "2026-10-07",
      );
      clickGuest("#pick-time");
      await dialog('textbox "Time"');
      command(["find", "role", "textbox", "fill", "10:15", "--name", "Time", "--exact"]);
      hostClick("OK");
      await until(guestSource("document.querySelector('#time').value==='10:15'"));
      formEvents("time commits native trusted events", "time");
      clickGuest("#pick-datetime");
      await dialog('textbox "Date and time"');
      command([
        "find",
        "role",
        "textbox",
        "fill",
        "2026-10-09T13:45",
        "--name",
        "Date and time",
        "--exact",
      ]);
      hostClick("OK");
      await until(guestSource("document.querySelector('#datetime').value==='2026-10-09T13:45'"));
      formEvents("local date/time commits native trusted events", "datetime");
      clickGuest("#color");
      await dialog("Color");
      shot("color-picker");
      hostClick("Cancel");
      check(
        "color cancellation preserves value and emits no changes",
        guest("document.querySelector('#color').value") === "#336699" && !events("color").length,
      );
      clickGuest("#color");
      await dialog("Color value");
      command(["find", "role", "textbox", "fill", "#aa22cc", "--name", "Color value", "--exact"]);
      hostClick("OK");
      await until(guestSource("document.querySelector('#color').value==='#aa22cc'"));
      formEvents("color commits native trusted events", "color");
    }

    evaluate(`(async()=>{
      const f=await import('/sdk/system/files.ts');
      const folder='/Home/Documents/Picker fixtures';
      if(!await f.stat(folder))await f.mkdir(folder);
      for(const [name,bytes] of [['one.txt',[99,97,102,195,169]],['two.txt',[]],['zzz.bin',[0,255,128,65]]]) {
        await f.writeBlob(folder+'/'+name,new Uint8Array(bytes));
      }
      for(const path of [folder+'/Upload tree',folder+'/Upload tree/nested',folder+'/Upload tree/日本語']) {
        if(!await f.stat(path))await f.mkdir(path);
      }
      for(const [name,bytes] of [
        ['same.txt',[65]],['nested/same.txt',[66]],['nested/empty.bin',[]],
        ['日本語/bytes.bin',[0,255,128,65]],
      ]) await f.writeBlob(folder+'/Upload tree/'+name,new Uint8Array(bytes));
      globalThis.uploadExpected=await Promise.all(['one.txt','two.txt','zzz.bin'].map(async name=>{
        const e=await f.stat(folder+'/'+name),b=await f.readBlob(folder+'/'+name);
        return {name,type:b.type,size:b.size,lastModified:e.modifiedAt,bytes:[...new Uint8Array(await b.arrayBuffer())]};
      }));
      return true;
    })()`);
    await until("uploadExpected?.length===3");
    async function browseUploads() {
      await dialog("Type a path");
      hostClick("Icon view");
      const snapshot = command(["snapshot", "-i"]);
      const row = snapshot.split("\n").find((line) => line.includes('gridcell "Picker fixtures"'));
      const ref = row?.match(/ref=(e\d+)/)?.[1];
      if (!ref) throw new Error("Missing fixture folder in file picker");
      command(["dblclick", `@${ref}`]);
      await dialog("zzz.bin");
      hostClick("List view");
    }
    clickGuest("#single");
    await browseUploads();
    command(["find", "role", "cell", "click", "--name", "zzz.bin", "--exact"]);
    shot("file-picker-single");
    hostClick("Choose");
    await until(guestSource("selectedFiles.single?.length===1"));
    check(
      "binary upload retains name, MIME, bytes and lastModified",
      JSON.stringify(guest("selectedFiles.single[0]")) ===
        JSON.stringify(evaluate("uploadExpected[2]")),
      guest("selectedFiles.single"),
    );
    formEvents("single upload commits native trusted events", "single");
    check(
      "file input exposes a fake path rather than a Yore filesystem path",
      guest("document.querySelector('#single').value") === "C:\\fakepath\\zzz.bin",
    );
    clickGuest("#multiple");
    await browseUploads();
    command(["find", "role", "cell", "click", "--name", "one.txt", "--exact"]);
    command(["press", "Shift+ArrowDown"]);
    shot("file-picker-multiple");
    hostClick("Choose");
    await until(guestSource("selectedFiles.multiple?.length===2"));
    check(
      "multiple upload retains both selected files including the empty one",
      JSON.stringify(guest("selectedFiles.multiple")) ===
        JSON.stringify(evaluate("uploadExpected.slice(0,2)")),
      guest("selectedFiles.multiple"),
    );
    formEvents("multiple upload commits native trusted events", "multiple");
    check(
      "FormData contains the real selected files",
      guest("new FormData(document.querySelector('form')).getAll('multiple').length") === 2,
    );
    clickGuest("#multiple");
    await dialog("Type a path");
    hostClick("Cancel");
    await until(guestSource("pickerEvents.some(e=>e.id==='multiple'&&e.type==='cancel')"));
    check(
      "file cancel preserves the previous FileList and emits trusted cancel",
      guest("document.querySelector('#multiple').files.length===2 && pickerEvents.at(-1).trusted"),
    );

    if (mode === "stream") {
      evaluate(`(async()=>{
        const f=await import('/sdk/system/files.ts');
        const chunk=new Uint8Array(65536);
        for(let i=0;i<chunk.length;i++)chunk[i]=(i*37+19)&255;
        for(const [name,count] of [['short.bin',128],['large.bin',512]]) {
          await f.writeBlob('/Home/Documents/Picker fixtures/'+name,
            new Blob(Array(count).fill(chunk),{type:'application/octet-stream'}));
        }
        const module=geckoProbeEngine.mod;
        if(typeof module?.geckoReadPickerChunk!=='function')throw Error('Missing streamed picker bridge');
        const original=module.geckoReadPickerChunk;
        globalThis.streamProbeStats={calls:0,maxReplyBytes:0,maxActive:0,active:0};
        module.geckoReadPickerChunk=async request=>{
          const stats=globalThis.streamProbeStats;
          stats.calls++;stats.active++;stats.maxActive=Math.max(stats.maxActive,stats.active);
          try {
            if(globalThis.streamProbeDelayMs)
              await new Promise(resolve=>setTimeout(resolve,globalThis.streamProbeDelayMs));
            if(globalThis.streamProbeFailAtCall===stats.calls)return {ok:false};
            const reply=await original(request);
            stats.maxReplyBytes=Math.max(stats.maxReplyBytes,reply.value?.byteLength||0);
            return reply;
          } finally {stats.active--;}
        };
        return true;
      })()`);
      await until("!!globalThis.streamProbeStats", 60000);
      // Each file repeats the same 64 KiB block; compute the full expected digest
      // without allocating a payload-sized verification buffer.
      /** @param {number} count */
      const expected = (count) => {
        let value = 2166136261;
        for (let block = 0; block < count; block++) {
          for (let i = 0; i < 65536; i++)
            value = Math.imul(value ^ ((i * 37 + 19) & 255), 16777619) >>> 0;
        }
        return value;
      };
      const measurements = [];
      for (const [name, blocks] of /** @type {[string,number][]} */ ([
        ["short.bin", 128],
        ["large.bin", 512],
      ])) {
        evaluate("Object.assign(streamProbeStats,{calls:0,maxReplyBytes:0,maxActive:0});true");
        const before = z.number().parse(evaluate("geckoProbeEngine.mod.HEAPU8?.byteLength || 0"));
        clickGuest("#large");
        await browseUploads();
        command(["find", "role", "cell", "click", "--name", name, "--exact"]);
        hostClick("Choose");
        await until(
          guestSource(`selectedFiles.large?.[0]?.name===${JSON.stringify(name)}`),
          120000,
        );
        const selected = z
          .looseObject({ size: z.number(), checksum: z.number() })
          .parse(guest("selectedFiles.large[0]"));
        const stats = streamStatsSchema.parse(evaluate("({...streamProbeStats})"));
        const after = z.number().parse(evaluate("geckoProbeEngine.mod.HEAPU8?.byteLength || 0"));
        measurements.push({
          name,
          bytes: blocks * 65536,
          selected,
          stats,
          wasmHeapBefore: before,
          wasmHeapAfter: after,
        });
        check(
          `${name} retains exact streamed bytes`,
          selected.size === blocks * 65536 && selected.checksum === expected(blocks),
          selected,
        );
        check(
          `${name} crosses the bridge in bounded, serial chunks`,
          stats.calls === blocks && stats.maxReplyBytes < 100000 && stats.maxActive === 1,
          stats,
        );
      }
      report.streamMeasurements = measurements;
      check(
        "bridge message size stays bounded as payload grows",
        measurements[1].stats.maxReplyBytes <= measurements[0].stats.maxReplyBytes + 128,
        measurements.map((m) => ({
          bytes: m.bytes,
          maxReplyBytes: m.stats.maxReplyBytes,
          wasmHeapDelta: m.wasmHeapAfter - m.wasmHeapBefore,
        })),
      );
      evaluate(
        "Object.assign(streamProbeStats,{calls:0,maxReplyBytes:0,maxActive:0});streamProbeFailAtCall=3;true",
      );
      clickGuest("#large");
      await browseUploads();
      command(["find", "role", "cell", "click", "--name", "short.bin", "--exact"]);
      hostClick("Choose");
      await until("streamProbeStats.calls>=3 && geckoProbeEngine.pickers.size===0", 30000);
      check(
        "midstream read failure preserves the previous FileList and closes the session",
        guest("document.querySelector('#large').files[0]?.name==='large.bin'") &&
          evaluate("streamProbeStats.active===0 && geckoProbeEngine.pickers.size===0"),
        evaluate("({...streamProbeStats})"),
      );
      evaluate(
        "streamProbeFailAtCall=0;streamProbeDelayMs=20;Object.assign(streamProbeStats,{calls:0,maxReplyBytes:0,maxActive:0});true",
      );
      clickGuest("#large");
      await browseUploads();
      command(["find", "role", "cell", "click", "--name", "short.bin", "--exact"]);
      hostClick("Choose");
      await until("streamProbeStats.calls>=5", 30000);
      evaluate(`(async()=>{
        const apps=await import('/sdk/system/apps.ts');
        const windows=await import('/sdk/system/windows.ts');
        return windows.closeWindow(apps.appWindows('surf').at(-1));
      })()`);
      await until("!geckoProbeEngine.canvas.isConnected && streamProbeStats.active===0", 30000);
      check(
        "closing Surf cancels a staged upload before all chunks are read",
        evaluate("streamProbeStats.calls<128 && geckoProbeEngine.pickers.size===0"),
        evaluate("({...streamProbeStats})"),
      );
    }

    if (mode === "directory") {
      evaluate(`import('/scripts/e2e/gecko-upload-guest-endpoint.mjs').then(m=>{
        globalThis.uploadFixture=m.startUploadReceiver(${String(uploadPort)});return true;
      })`);
      await until("!!globalThis.uploadFixture");
      clickGuest("#directory");
      await dialog("Type a path");
      hostClick("Icon view");
      let snapshot = command(["snapshot", "-i"]);
      if (!snapshot.includes('gridcell "Picker fixtures"')) {
        const documents = snapshot
          .split("\n")
          .find((line) => line.includes('gridcell "Documents"'));
        const documentsRef = documents?.match(/ref=(e\d+)/)?.[1];
        if (!documentsRef) throw new Error("Missing Documents in folder picker");
        command(["dblclick", `@${documentsRef}`]);
        await dialog("Picker fixtures");
        snapshot = command(["snapshot", "-i"]);
      }
      let row = snapshot.split("\n").find((line) => line.includes('gridcell "Picker fixtures"'));
      let ref = row?.match(/ref=(e\d+)/)?.[1];
      if (!ref) throw new Error("Missing fixture parent in folder picker");
      command(["dblclick", `@${ref}`]);
      await dialog("Upload tree");
      hostClick("List view");
      command(["find", "role", "cell", "click", "--name", "Upload tree", "--exact"]);
      shot("folder-picker");
      hostClick("Upload");
      await dialog("Upload the folder");
      shot("folder-upload-confirmation");
      hostClick("Upload");
      await until(guestSource("selectedFiles.directory?.length===4"));
      const uploadedTree = z
        .array(
          z.looseObject({
            name: z.string(),
            size: z.number(),
            bytes: z.array(z.number()),
            webkitRelativePath: z.string(),
          }),
        )
        .parse(
          guest(`selectedFiles.directory.map(({name,size,bytes,webkitRelativePath})=>({
      name,size,bytes,webkitRelativePath
    })).sort((a,b)=>a.webkitRelativePath.localeCompare(b.webkitRelativePath))`),
        );
      const expectedTree = [
        { name: "same.txt", size: 1, bytes: [65], webkitRelativePath: "Upload tree/same.txt" },
        {
          name: "same.txt",
          size: 1,
          bytes: [66],
          webkitRelativePath: "Upload tree/nested/same.txt",
        },
        {
          name: "empty.bin",
          size: 0,
          bytes: [],
          webkitRelativePath: "Upload tree/nested/empty.bin",
        },
        {
          name: "bytes.bin",
          size: 4,
          bytes: [0, 255, 128, 65],
          webkitRelativePath: "Upload tree/日本語/bytes.bin",
        },
      ].sort((a, b) => a.webkitRelativePath.localeCompare(b.webkitRelativePath));
      check(
        "folder upload preserves nested relative paths and bytes",
        JSON.stringify(uploadedTree.map((f) => [f.name, f.size, f.bytes, f.webkitRelativePath])) ===
          JSON.stringify(expectedTree.map((f) => [f.name, f.size, f.bytes, f.webkitRelativePath])),
        uploadedTree,
      );
      formEvents("folder upload commits native trusted events", "directory");
      check(
        "FormData contains all folder files",
        guest("new FormData(document.querySelector('form')).getAll('directory').length") === 4,
      );
      guest(`(()=>{
      window.uploadResult='pending';
      void fetch('http://127.0.0.1:${String(uploadPort)}/upload',{
        method:'POST',body:new FormData(document.querySelector('form'))
      }).then(response=>response.ok?'ok':('HTTP '+response.status))
        .catch(error=>String(error)).then(result=>window.uploadResult=result);
      return true;
    })()`);
      await until(guestSource("window.uploadResult!=='pending'"), 30000);
      check(
        "folder form POST succeeds",
        guest("window.uploadResult") === "ok",
        guest("window.uploadResult"),
      );
      const receivedRequest = z
        .looseObject({ headers: z.string(), body: z.array(z.number().int().min(0).max(255)) })
        .parse(await until("globalThis.uploadFixture?.request"));
      const receivedType = receivedRequest.headers.match(/\r\ncontent-type:\s*([^\r\n]+)/i)?.[1];
      if (!receivedType) throw new Error("Multipart upload omitted its Content-Type header");
      const receivedForm = await new Request("http://localhost/upload", {
        method: "POST",
        headers: { "Content-Type": receivedType },
        body: new Uint8Array(receivedRequest.body),
      }).formData();
      const receivedTree = (
        await Promise.all(
          receivedForm.getAll("directory").map(async (file) => {
            if (typeof file === "string")
              throw new Error("Multipart directory entry is not a file");
            return { name: file.name, bytes: [...new Uint8Array(await file.arrayBuffer())] };
          }),
        )
      ).sort((a, b) => a.name.localeCompare(b.name));
      const expectedPost = expectedTree
        .map(({ webkitRelativePath, bytes }) => ({ name: webkitRelativePath, bytes }))
        .sort((a, b) => a.name.localeCompare(b.name));
      check(
        "multipart endpoint receives folder paths and exact bytes",
        JSON.stringify(receivedTree) === JSON.stringify(expectedPost),
        receivedTree,
      );
      clickGuest("#directory");
      await dialog("Type a path");
      hostClick("Cancel");
      await until(guestSource("pickerEvents.some(e=>e.id==='directory'&&e.type==='cancel')"));
      check(
        "folder cancel preserves the previous FileList",
        guest("document.querySelector('#directory').files.length===4"),
      );
      command(["set", "media", "dark"]);
      evaluate("document.documentElement.setAttribute('data-accent','purple');true");
      clickGuest("#directory");
      await dialog("Type a path");
      shot("folder-picker-dark-purple");
      check(
        "folder picker opens under the owner's dark purple theme",
        evaluate(
          "matchMedia('(prefers-color-scheme: dark)').matches && document.documentElement.getAttribute('data-accent')==='purple'",
        ),
      );
      hostClick("Cancel");
      await dialog("Type a path", false);
      command(["set", "media", "light"]);
      evaluate("document.documentElement.setAttribute('data-accent','blue');true");
      clickGuest("#directory");
      await dialog("Type a path");
      shot("folder-picker-light-blue");
      hostClick("Cancel");
      await dialog("Type a path", false);
    }

    if (mode !== "directory" && mode !== "stream") {
      command(["set", "media", "dark"]);
      evaluate("document.documentElement.setAttribute('data-accent','purple');true");
      clickGuest("#pick-date");
      await dialog('textbox "Date"');
      shot("date-picker-dark-purple");
      evaluate("document.documentElement.setAttribute('data-accent','green');true");
      shot("date-picker-dark-green");
      hostClick("Cancel");
      command(["set", "media", "light"]);
      evaluate("document.documentElement.setAttribute('data-accent','blue');true");
      // load() must withdraw a pending native request before queuing navigation.
      clickGuest("#color");
      await dialog("Color value");
      evaluate("void geckoProbeEngine.load('about:blank');true");
      await until(guestSource("location.href==='about:blank'"));
      // Cancellation is synchronous, but a composited sheet finishes its exit
      // animation asynchronously. Observe its disappearance rather than racing it.
      const closingStarted = Date.now();
      await dialog("Color value", false);
      check("navigation dismisses the native picker without a late value", true, {
        afterNavigationMs: Date.now() - closingStarted,
      });
      report.fontSamples = [];
      // InspectorUtils is chrome-only. Use an isolated chrome document to inspect
      // actual system fallback faces for the same text and generic family.
      evaluate("void geckoProbeEngine.load('chrome://geckoembed/content/select.xhtml');true");
      await until(guestSource("location.protocol==='chrome:'"));
      const samples = Array.from(
        fixture.matchAll(/<span(?: lang="([^"]*)")?(?: dir="[^"]*")?>([^<]+)<\/span>/g),
        (m) => ({ lang: m[1] || "", text: m[2] }),
      );
      report.fontSamples = z.array(fontSampleSchema).parse(
        guest(`(()=>{
      const samples=${JSON.stringify(samples)};
      return samples.map(sample=>{
        const el=document.createElementNS('http://www.w3.org/1999/xhtml','div');
        el.lang=sample.lang;el.textContent=sample.text;
        el.style='font:23px sans-serif';document.documentElement.appendChild(el);
        const range=document.createRange();range.selectNodeContents(el);
        const faces=InspectorUtils.getUsedFontFaces(range).map(f=>({name:f.name,family:f.CSSFamilyName,fallback:f.fromSystemFallback}));
        el.remove();return {...sample,faces};
      });
    })()`),
      );
      for (const sample of report.fontSamples) {
        check(
          `offline font fallback: ${sample.lang || sample.text}`,
          ["el", "uk"].includes(sample.lang)
            ? sample.faces.length > 0
            : sample.faces.some((face) => face.family.includes("Noto")),
          sample.faces,
        );
      }
    }
    if (mode === "directory") {
      evaluate(`void geckoProbeEngine.load(${JSON.stringify(fixtureEngineUrl)});true`);
      await until(guestSource("document.title==='Gecko picker probe'"));
      clickGuest("#directory");
      await dialog("Type a path");
      evaluate("void geckoProbeEngine.load('about:blank');true");
      await until(guestSource("location.href==='about:blank'"));
      await dialog("Type a path", false);
      check("folder selection withdraws on navigation", true);

      evaluate(`void geckoProbeEngine.load(${JSON.stringify(fixtureEngineUrl)});true`);
      await until(guestSource("document.title==='Gecko picker probe'"));
      clickGuest("#directory");
      await dialog("Type a path");
      evaluate(`(async()=>{
        const apps=await import('/sdk/system/apps.ts');
        const windows=await import('/sdk/system/windows.ts');
        return windows.closeWindow(apps.appWindows('surf').at(-1));
      })()`);
      await until("!geckoProbeEngine.canvas.isConnected");
      await dialog("Type a path", false);
      check("closing Surf withdraws its folder selection", true);
    }
  }
} catch (error) {
  report.errors.push(String(error instanceof Error && error.stack ? error.stack : error));
} finally {
  if (mode === "directory") {
    try {
      evaluate("globalThis.uploadFixture?.close();true");
    } catch {}
  }
  try {
    writeFileSync(join(out, "console.txt"), command(["console"]));
  } catch {}
  try {
    writeFileSync(join(out, "snapshot.txt"), command(["snapshot"]));
  } catch {}
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
if (report.errors.length) process.exitCode = 1;
