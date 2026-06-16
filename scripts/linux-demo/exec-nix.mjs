import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { installDebugCapture } from "./debug.mjs";
const root="/home/vbvntv/Code/pc"; const port=8290;
const server=spawn("python3",["dev-server.py",String(port)],{cwd:root,stdio:"ignore"});
const stop=()=>{try{server.kill()}catch{}}; process.on("exit",stop);
await new Promise(r=>setTimeout(r,800));
const launch={headless:true,args:["--no-sandbox"]}; if(process.env.CHROME_BIN)launch.executablePath=process.env.CHROME_BIN;
const b=await chromium.launch(launch); const p=await b.newPage(); installDebugCapture(p,"exec-nix");
await p.goto(`http://localhost:${port}/scripts/linux-demo/exec-nix.html`,{waitUntil:"domcontentloaded"});
await p.waitForFunction(()=>window.__ready||window.__err,null,{timeout:120000}).catch(()=>{});
const initErr=await p.evaluate(()=>window.__err); if(initErr){console.log("init err:",initErr);await b.close();stop();process.exit(1);}
const buf=()=>p.evaluate(()=>window.__boot||""); const send=s=>p.evaluate(c=>window.__sendInput(c),s);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let booted=false;
for(let i=0;i<50;i++){await sleep(1000);const t=await buf();if(/panic/i.test(t)){console.log("BOOT PANIC");await b.close();stop();process.exit(2);}if(/[#$]\s*$/.test(t.trimEnd())){booted=true;break;}}
if(!booted){console.log("no prompt");await b.close();stop();process.exit(1);}
console.log("[booted] running nix --version ...");
await send("/mnt/pc/Home/nix --version 2>&1; echo R_NIX=$?\n");
for(let i=0;i<120;i++){await sleep(1000);if(/R_NIX=\d+/.test(await buf()))break;}
const o=await buf();
console.log("\n=== tail ===\n"+o.split("\n").slice(-20).join("\n"));
const m=o.match(/\bR_NIX=(\d+)/);
console.log("\nnix exit:", m?m[1]:"(no result)");
console.log(/nix \(Nix\) |nix.*2\.34/.test(o)?"*** nix --version RAN ***":"(no version string)");
await b.close(); stop(); process.exit(0);
