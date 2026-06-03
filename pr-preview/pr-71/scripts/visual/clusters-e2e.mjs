// Phase 1 Task 8 Step 6 — cluster adapter 2-window smoke
// (run: `bun scripts/visual/clusters-e2e.mjs`).
//
// Proves the clusters adapter (js/system/window-manager/clusters.ts) binds the
// v2 Window cluster props to the carried-from-v1 window-clusters.js algorithm:
// two `cb-window` frames (a lead + a subordinate docked to its RIGHT) are
// stamped with the carried attribute shape via applyClusterAttrs, then the
// carried reflowCluster snaps the subordinate's left edge to the lead's right
// edge. Driven HOST-SIDE in document.body (light DOM) because the carried
// `document.querySelectorAll('cb-window[group]')` cannot pierce the per-app
// shadow roots v2 mounts apps into — full in-shadow multi-window cluster reflow
// is deferred to the Amp port (Phase 8), per the plan. Standalone Playwright
// (named *-e2e so `bun test` doesn't launch a browser); mirrors window-e2e.mjs.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8747;
const BASE = `http://localhost:${PORT}`;

function startServer() {
  return spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
}
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/index.html`);
      if (r.ok) return;
    } catch {}
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error("dev server did not start");
}

const assertions = [];
function check(name, cond, detail) {
  assertions.push({ name, ok: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}

const server = startServer();
let exitCode = 0;
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push("PAGEERROR: " + e.message));

  // Cold load registers the SW + reloads (so .ts modules serve transpiled).
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  // Expose the adapter on window via a module script (static import is fine in
  // the locked main realm; only SES-evaluated-string dynamic import is blocked).
  await page.addScriptTag({
    type: "module",
    content: `
      import { applyClusterAttrs, reflowCluster, getClusterState, closeCascade, findDockTarget }
        from "/js/runtime/chrome-host/window-manager/clusters.ts";
      window.__clusters = { applyClusterAttrs, reflowCluster, getClusterState, closeCascade, findDockTarget };
    `,
  });
  await page.waitForFunction(() => !!window.__clusters);

  // Build a lead + a right-docked subordinate as cb-window frames in light DOM.
  const result = await page.evaluate(() => {
    const { applyClusterAttrs, reflowCluster, getClusterState, closeCascade } = window.__clusters;
    const mk = (left, top, w, h) => {
      const el = document.createElement("cb-window");
      el.style.position = "absolute";
      el.style.left = left + "px";
      el.style.top = top + "px";
      el.style.width = w + "px";
      el.style.height = h + "px";
      document.body.appendChild(el);
      return el;
    };
    const lead = mk(100, 100, 200, 150);
    const sub = mk(500, 400, 120, 90); // far away; reflow should snap it.
    applyClusterAttrs(lead, { title: "Amp", group: "amp", groupLead: true });
    applyClusterAttrs(sub, { title: "Playlist", group: "amp", dockTo: "Amp", dockSide: "right", dockAlign: "start" });

    // Attrs landed as the carried code expects.
    const attrsOk =
      lead.getAttribute("name") === "Amp" &&
      lead.getAttribute("group") === "amp" &&
      lead.hasAttribute("group-lead") &&
      sub.getAttribute("name") === "Playlist" &&
      sub.dataset.dockTo === "Amp" &&
      sub.dataset.dockSide === "right";

    // The carried reflow snaps the subordinate to the lead's right edge (and,
    // for dock-align start on a left/right dock, top-aligns it).
    reflowCluster("amp");
    const leadL = parseFloat(lead.style.left), leadT = parseFloat(lead.style.top);
    const leadR = leadL + lead.offsetWidth;
    const subL = parseFloat(sub.style.left), subT = parseFloat(sub.style.top);
    const snappedRight = Math.abs(subL - leadR) <= 1;
    const topAligned = Math.abs(subT - leadT) <= 1;

    // The read-only cluster state reflects membership + topology.
    const state = getClusterState("amp");
    const stateOk =
      state.lead && state.lead.name === "Amp" &&
      state.members.length === 2 &&
      state.members.some((m) => m.name === "Playlist" && m.dockTo === "Amp" && m.dockSide === "right");

    // Lead close cascades to the whole cluster (returns sub-then-lead).
    const cascade = closeCascade(lead).map((m) => m.getAttribute("name"));
    const cascadeOk = cascade.length === 2 && cascade[cascade.length - 1] === "Amp";

    // A group name with CSS-special chars (a `"`) must NOT throw — getClusterState
    // / closeCascade query `cb-window[group]` and filter in JS, not interpolate the
    // name into a selector (regression for the unescaped-interpolation finding).
    let injectionThrew = false;
    let injectionState = null;
    try {
      const evil = mk(700, 100, 100, 80);
      applyClusterAttrs(evil, { title: "Evil", group: 'a"]b', groupLead: true });
      injectionState = getClusterState('a"]b');
      closeCascade(evil);
      evil.remove();
    } catch {
      injectionThrew = true;
    }
    const injectionOk =
      !injectionThrew && injectionState && injectionState.members.length === 1;

    return { attrsOk, snappedRight, topAligned, subL, subT, leadR, leadT, stateOk, cascade, cascadeOk, injectionOk };
  });

  check("applyClusterAttrs stamps the carried attribute shape", result.attrsOk);
  check("reflowCluster snaps subordinate to the lead's right edge", result.snappedRight,
    `subL=${result.subL} leadR=${result.leadR}`);
  check("dock-align start top-aligns the subordinate", result.topAligned,
    `subT=${result.subT} leadT=${result.leadT}`);
  check("getClusterState reports lead + 2 members + dock topology", result.stateOk);
  check("lead close cascades to the whole cluster (lead last)", result.cascadeOk,
    JSON.stringify(result.cascade));
  check("group name with CSS-special chars does not throw the cluster query", result.injectionOk);
  check("zero console errors", consoleErrors.length === 0, consoleErrors.join(" | "));

  await browser.close();
} catch (e) {
  console.error("spec error:", e);
  exitCode = 1;
} finally {
  server.kill();
}

if (assertions.some((a) => !a.ok)) exitCode = 1;
process.exit(exitCode);
