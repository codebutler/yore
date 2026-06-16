// exec-overlay.mjs — Plan 2 gate: PROVE overlayfs (read-only lower + writable
// upper) mounts and is writable on the NOMMU wasm kernel. The use case is a
// read-only /nix store (served over 9P) unioned with a writable layer so
// nix-env can install. tmpfs/shmem are NOT selectable on NOMMU, so the upper is
// RAMFS (always built in). Bonus: also tests a read-only 9P mount as lowerdir.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
const root = "/home/vbvntv/Code/pc";
const port = 8294;
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));
const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const b = await chromium.launch(launch);
const p = await b.newPage();
p.on("console", (m) => { if (/error/i.test(m.type())) console.log("[page]", m.text()); });
await p.goto(`http://localhost:${port}/scripts/linux-demo/exec-overlay.html`, { waitUntil: "domcontentloaded" });
await p.waitForFunction(() => window.__ready || window.__err, null, { timeout: 120000 }).catch(() => {});
const initErr = await p.evaluate(() => window.__err);
if (initErr) { console.log("init err:", initErr); await b.close(); stop(); process.exit(1); }
const buf = () => p.evaluate(() => window.__boot || "");
const send = (s) => p.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (re, n = 60) => { for (let i = 0; i < n; i++) { await sleep(1000); if (re.test(await buf())) return true; } return false; };

let booted = false;
for (let i = 0; i < 60; i++) { await sleep(1000); const t = await buf(); if (/panic/i.test(t)) { console.log("BOOT PANIC"); await b.close(); stop(); process.exit(2); } if (/[#$]\s*$/.test(t.trimEnd())) { booted = true; break; } }
if (!booted) { console.log("no prompt:\n" + (await buf()).split("\n").slice(-15).join("\n")); await b.close(); stop(); process.exit(1); }
console.log("[booted]");

// (0) What filesystems does this kernel know about?
await send(`grep -E 'overlay|tmpfs|ramfs' /proc/filesystems; echo R_FS=done\n`);
await waitFor(/R_FS=done/);

// (1) RAMFS lower + RAMFS upper overlay, all on the writable rootfs.
//     The rootfs is itself ramfs (writable), so /ov dirs are a fine base; we
//     ALSO mount a fresh ramfs for the upper to mirror the real shape (a
//     dedicated writable layer over the store).
console.log("[1] ramfs-lower + ramfs-upper overlay ...");
await send(`mkdir -p /ov/lower /ov/upper /ov/work /ov/merged; echo LOWERFILE > /ov/lower/a; echo R_SETUP=$?\n`);
await waitFor(/R_SETUP=\d/);
await send(`mount -t overlay -o lowerdir=/ov/lower,upperdir=/ov/upper,workdir=/ov/work overlay /ov/merged 2>&1; echo MRC=$?\n`);
await waitFor(/MRC=\d/);
// lower visible THROUGH the union
await send(`cat /ov/merged/a 2>&1; echo R_CATLOWER=$?\n`);
await waitFor(/R_CATLOWER=\d/);
// union is WRITABLE; the new file must land in the upper
await send(`echo UPPERWRITE > /ov/merged/b 2>&1; echo WRC=$?\n`);
await waitFor(/WRC=\d/);
await send(`cat /ov/merged/b 2>&1; echo '---upper---'; ls /ov/upper; echo R_VERIFY=$?\n`);
await waitFor(/R_VERIFY=\d/);
// whiteout: deleting a lower-only file through the union must hide it
await send(`rm /ov/merged/a 2>&1; echo DELRC=$?; ls /ov/merged 2>&1; echo R_WHITEOUT=done\n`);
await waitFor(/R_WHITEOUT=done/);

// (2) BONUS — the real shape: read-only 9P lower + ramfs upper.
//     /mnt/pc is the host VFS over 9P; OvLower/ was seeded in the HTML. Mount a
//     fresh read-only 9P view as the lowerdir to be explicit about ro.
console.log("[2] BONUS: read-only 9P lower + ramfs upper overlay ...");
await send(`mkdir -p /ov2/lower /ov2/upper /ov2/work /ov2/merged; mount -t 9p -o trans=cb,version=9p2000.L,msize=524288,aname=/,ro cb /ov2/lower 2>&1; echo NINEPRC=$?\n`);
await waitFor(/NINEPRC=\d/);
await send(`ls /ov2/lower/OvLower 2>&1; echo R_NINEPLS=done\n`);
await waitFor(/R_NINEPLS=done/);
await send(`mount -t overlay -o lowerdir=/ov2/lower/OvLower,upperdir=/ov2/upper,workdir=/ov2/work overlay /ov2/merged 2>&1; echo MRC2=$?\n`);
await waitFor(/MRC2=\d/);
await send(`cat /ov2/merged/ninep_a.txt 2>&1; echo R_CAT9P=$?\n`);
await waitFor(/R_CAT9P=\d/);
await send(`echo NINEP_UPPERWRITE > /ov2/merged/wrote_via_9p_overlay 2>&1; echo WRC2=$?; cat /ov2/merged/wrote_via_9p_overlay 2>&1; ls /ov2/upper; echo R_VERIFY2=done\n`);
await waitFor(/R_VERIFY2=done/);

const o = await buf();
const tail = o.split("\n").slice(-60).join("\n");
console.log("\n=== console tail ===\n" + tail);

const grab = (re) => { const m = o.match(re); return m ? m[1] : "(none)"; };
console.log("\n--- RESULTS ---");
console.log("/proc/filesystems overlay/tmpfs/ramfs:", (o.match(/^(nodev\s+)?(overlay|tmpfs|ramfs)$/gm) || []).join(", ") || "(see tail)");
console.log("[ramfs lower+upper]  mount overlay MRC =", grab(/MRC=(\d+)/));
console.log("[ramfs] cat lower thru union R_CATLOWER =", grab(/R_CATLOWER=(\d+)/), "(expect LOWERFILE above)");
console.log("[ramfs] write into union     WRC =", grab(/WRC=(\d+)/));
console.log("[9p-ro lower+ramfs upper] mount 9p NINEPRC =", grab(/NINEPRC=(\d+)/));
console.log("[9p-ro] mount overlay        MRC2 =", grab(/MRC2=(\d+)/));
console.log("[9p-ro] cat 9p-lower thru union R_CAT9P =", grab(/R_CAT9P=(\d+)/));
console.log("[9p-ro] write into union     WRC2 =", grab(/WRC2=(\d+)/));

const ramfsOK = grab(/MRC=(\d+)/) === "0" && grab(/WRC=(\d+)/) === "0" && /LOWERFILE/.test(o) && /UPPERWRITE/.test(o);
const ninepOK = grab(/MRC2=(\d+)/) === "0" && grab(/WRC2=(\d+)/) === "0" && /NINEP_LOWERFILE/.test(o) && /NINEP_UPPERWRITE/.test(o);
console.log("\nVERDICT ramfs lower + writable upper:", ramfsOK ? "WORKS" : "FAILED");
console.log("VERDICT 9p-ro lower + writable upper:", ninepOK ? "WORKS" : "FAILED/inconclusive");
await b.close(); stop(); process.exit(ramfsOK ? 0 : 1);
