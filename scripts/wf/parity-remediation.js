// parity-remediation — the self-driving, gate-enforced workflow that brings every
// already-"ported" v2 surface to true v1 parity, then ports the remaining apps.
// Drives from docs/superpowers/MASTER-PLAN.md (§2 gate, §3 surfaces) + the v1 source
// in legacy/ + the existing parity tooling. Start it cold with:
//   Workflow({ scriptPath: "scripts/wf/parity-remediation.js" })
//
// WHY THIS EXISTS: 16 apps were marked "✅ parity" in STATUS.md off functional checks
// + one eyeballed screenshot, never a computed v1 pixel overlay. Stickies/dial-up/
// taskbar icons/tray menus all shipped visibly wrong. This workflow makes "done"
// impossible to fake: per surface it AUDITS from v1 source, FIXES, runs a MECHANICAL
// gate, has an INDEPENDENT adversary try to refute it, and only COMMITS on a green
// JS conditional — never an agent's opinion. Surfaces run sequentially (the live
// gate/render agents each drive dev-server.py + chromium; concurrent runs clash on
// ports). It's long by design; watch via /workflows.

export const meta = {
  name: 'parity-remediation',
  description: 'Re-audit + fix EVERY already-ported v2 surface (16 apps + chrome + floating + widgets) to v1 parity through the mechanical gate (v1-ref + pixel-overlay + element-measure + icon + interaction-e2e), with an independent adversarial refutation gating a script-conditional commit; then port the remaining non-game v1 apps. Drives from docs/superpowers/MASTER-PLAN.md + v1 source in legacy/. Self-driving + resumable; commits per surface only when gate-green AND adversary-clean.',
  phases: [
    { title: 'Setup', detail: 'ensure v1 worktree (:8098) + v2 (:8099) + read MASTER-PLAN §2 gate' },
    { title: 'A: apps', detail: 'audit→fix→gate→adversarial→commit per ported app, worst-first' },
    { title: 'A: chrome+floating', detail: 'taskbar/start/desktop/dial-up/tray + dialogs/menus/pickers' },
    { title: 'A: widgets', detail: 'the 39 pixel-parity widgets via the gallery harness' },
    { title: 'B: port new apps', detail: 'remaining non-game apps, full spec-from-v1 → build → gate' },
  ],
}

// ── Shared procedure text (MASTER-PLAN §2 + port-parity-audit-procedure.md) ──
const CWD = 'cwd /home/exedev/code/pc. v1 truth = legacy/ (served on :8098 via the origin/main worktree at .git/parity-v1-wt — capture with scripts/visual/ref-v1.sh / ref-v1-chrome.sh); v2 = the working tree (:8099 via python3 dev-server.py 8099). Playwright chromium --no-sandbox, ?user=test&mocknet=1, double-navigate then poll __pcBoot, pierce shadow with page.locator / __pcBoot.winRoot(marker).';

const AUDIT_RULES = ' RULES (drive from v1, never flatter v2): read the ENTIRE v1 source line-by-line AND the ENTIRE v2 unit. For EVERY v1 behavior/style/handler/state/persisted-value/edge-case/icon, locate its v2 equivalent and classify: matched (cite BOTH v1 file:line AND v2 file:line + exact values — a matched with no v2 ref is INVALID → missing), divergent (v1 value vs v2 value, both refs), missing (v1 ref, absent in v2), or FAKED (a comment/code CLAIMS the feature but no live runtime path exists). Assume v2 is incomplete until proven. Every row carries a real file:line on v1 and file:line-or-"absent" on v2.';

const STYLE_RULES = ' STYLING API: any styling you ADD or CHANGE must use the recipe()/styled() API (js/ui/recipe.ts) — recipe() for a widget with size/variant axes, styled(Base, {...}) for a one-off styled shape, and a bare inline style={{...}} ONLY for a truly local one-off. Do NOT add new top-level `const X_STYLE: StyleObject = {...}` constants passed to style={} (the apps drifted into this anti-pattern; do not perpetuate it). Colours via theme tokens (--bg-window, rgb(var(--c-fg)/α)), cursors via var(--cursor-*). (Wholesale refactor of an existing StyleObject-const pile is a SEPARATE quality pass — do not risk a visual diff mid-parity-fix; just do not add more.)';

const GATE_RULES = ' Run the MECHANICAL gate (MASTER-PLAN §2), do NOT eyeball. G1+G2 are DETERMINISTIC — run `bun scripts/visual/parity-gate.mjs <id> --json` (it reads the v1 ref scripts/visual/ref-v1/<id>.png; if MISSING capture it first with `bun shoot-windows.mjs --url http://localhost:8098 --out ref-v1 --only <id>` against the v1 worktree, then re-run — a missing ref is a HARD FAIL). Parse its JSON: refExists, diffPct, intrinsicMatch (v2 window size == v1), diffPng. THEN inspect diffPng for clusters (every cluster is a defect-until-explained), and add the agent checks the script does not do: G3 getBoundingClientRect + computed style for key elements on BOTH sides (box ≤1px, color/font exact) → elementMismatches; G4 compare every manifest + in-surface icon to v1 (px- prefix cosmetic) → iconMismatches; G6 exercise EVERY control with REAL page.mouse/page.keyboard (never dispatchEvent): click/right-click/menu-select/drag, assert it fires + correct + not z-occluded → deadInteractions. pass = (parity-gate pass: refExists && intrinsicMatch && diffPct<=threshold) && all diff clusters explained && elementMismatches==0 && iconMismatches==0 && deadInteractions==0. MEASUREMENT LESSON (do NOT repeat the stickies miss — 2026-06-07): (a) STATE-MATCH — capture v1 + v2 in the SAME state (window active/focus state, content, scroll) and AWAIT document.fonts.ready before screenshotting. A state mismatch (e.g. the v1 ref captured INACTIVE vs v2 ACTIVE after launch) reads as a large FAKE diff (~6% on stickies that was actually 0.04%). If the surface has active/inactive or other states, capture v2 in the SAME state the v1 ref is in — or re-capture BOTH fresh in a matched state — before trusting diffPct. (b) A content block uniformly INSET on all sides = a CONTAINER padding (e.g. the Window bodyPadding), which is INVISIBLE in a child computed style. Measure the content's POSITION relative to its FRAME on both sides + walk UP from the symptom element to its containers; NEVER conclude "identical leaf styles, mysterious diff" — and when a measurement probe fails (wrong shadow level), FIX the probe, do NOT downgrade to a weaker comparison. ALSO run the CODE gates (CLAUDE.md mandate, NON-negotiable every surface): `bunx tsc --noEmit` (0 errors), `bun run lint` (clean — oxlint + lint-dom-ban), and `bun test` (0 fail); AND if this surface fix touched any pc-os/** facade or other SES-boundary file (check `git diff --name-only`), run `node scripts/visual/escape-e2e.mjs` and require it reports "ALL BLOCKED". pass ALSO requires tscClean && lintClean && testsPass && (no boundary file changed || escapeBlocked). Return the verdict; notes MUST cite the pixel diffPct, the `bun test` result (X pass / Y fail), and the escape-e2e state if run.';

const PUNCH = { type: 'object', additionalProperties: false, required: ['surface','rows','matched','total'], properties: { surface: { type: 'string' }, rows: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['unit','classification','v1Ref','v2Ref','detail'], properties: { unit: { type: 'string' }, classification: { type: 'string', enum: ['matched','divergent','missing','faked'] }, v1Ref: { type: 'string' }, v2Ref: { type: 'string' }, detail: { type: 'string' } } } }, matched: { type: 'number' }, total: { type: 'number' } } };
const FIXED = { type: 'object', additionalProperties: false, required: ['surface','fixedCount','remaining','tscClean','notes'], properties: { surface: { type: 'string' }, fixedCount: { type: 'number' }, remaining: { type: 'array', items: { type: 'string' } }, tscClean: { type: 'boolean' }, notes: { type: 'string' } } };
const VERDICT = { type: 'object', additionalProperties: false, required: ['surface','refExists','diffPct','elementMismatches','iconMismatches','deadInteractions','pass','notes'], properties: { surface: { type: 'string' }, refExists: { type: 'boolean' }, diffPct: { type: 'number' }, elementMismatches: { type: 'number' }, iconMismatches: { type: 'number' }, deadInteractions: { type: 'number' }, pass: { type: 'boolean' }, notes: { type: 'string' } } };
const ADV = { type: 'object', additionalProperties: false, required: ['verdict','fakesFound','deadInteractions','spuriousArtifacts','ruleCandidates','notes'], properties: { verdict: { type: 'string', enum: ['clean','holes'] }, fakesFound: { type: 'array', items: { type: 'string' } }, deadInteractions: { type: 'array', items: { type: 'string' } }, spuriousArtifacts: { type: 'array', items: { type: 'string' } }, ruleCandidates: { type: 'array', items: { type: 'string' } }, notes: { type: 'string' } } };
const COMMIT = { type: 'object', additionalProperties: false, required: ['committed','files','subsetClean','sha','notes'], properties: { committed: { type: 'boolean' }, files: { type: 'array', items: { type: 'string' } }, subsetClean: { type: 'boolean' }, sha: { type: 'string' }, notes: { type: 'string' } } };

// ── Part A: every already-"ported" surface (worst-first; stickies was visibly wrong) ──
// v1Src / v2Unit are starting hints — the auditor enumerates v1's full file set itself.
const APPS = [
  { id: 'stickies', v1Src: 'legacy/apps/stickies/{index.js,style.css}', v2Unit: 'js/apps/stickies/index.tsx' },
  { id: 'paint',    v1Src: 'legacy/apps/paint/{index.js,template.html,style.css}', v2Unit: 'js/apps/paint/' },
  { id: 'groove',   v1Src: 'legacy/apps/groove/{index.js,template.html,style.css}', v2Unit: 'js/apps/groove/' },
  { id: 'flick',    v1Src: 'legacy/apps/flick/{index.js,template.html,style.css}', v2Unit: 'js/apps/flick/' },
  { id: 'calendar', v1Src: 'legacy/apps/calendar/*', v2Unit: 'js/apps/calendar/ (+ calendar-parity-spec.md)' },
  { id: 'viewer',   v1Src: 'legacy/apps/viewer/*', v2Unit: 'js/apps/viewer/ (+ viewer-parity-audit.md)' },
  { id: 'glyphs',   v1Src: 'legacy/apps/glyphs/*', v2Unit: 'js/apps/glyphs/' },
  { id: 'tasks',    v1Src: 'legacy/apps/tasks/*', v2Unit: 'js/apps/tasks/' },
  { id: 'page',     v1Src: 'legacy/apps/page/*', v2Unit: 'js/apps/page/' },
  { id: 'text',     v1Src: 'legacy/apps/text/*', v2Unit: 'js/apps/text/ (+ text-parity-audit.md)' },
  { id: 'filer',    v1Src: 'legacy/apps/filer/*', v2Unit: 'js/apps/filer/ (+ filer-parity-audit.md)' },
  { id: 'mines',    v1Src: 'legacy/apps/mines/*', v2Unit: 'js/apps/mines/' },
  { id: 'clock',    v1Src: 'legacy/apps/clock/*', v2Unit: 'js/apps/clock/' },
  { id: 'calc',     v1Src: 'legacy/apps/calc/*', v2Unit: 'js/apps/calc/' },
];
const CHROME = [
  { id: 'taskbar',   v1Src: 'legacy/taskbar/* + css/cb-taskbar.css', v2Unit: 'js/chrome/taskbar/ (+ taskbar-parity-audit.md — re-run; it found ~54% real parity once)' },
  { id: 'start-menu',v1Src: 'legacy/taskbar/start-menu.js + css/cb-start-menu.css', v2Unit: 'js/chrome/start-menu/' },
  { id: 'desktop',   v1Src: 'legacy/components/cb-desktop.js + canvas-grid.js + css', v2Unit: 'js/chrome/desktop/' },
  { id: 'dial-up',   v1Src: 'legacy/network/{template.html,style.css,index.js}', v2Unit: 'js/runtime/chrome-host/network-chrome.tsx (just re-ported, NEVER gated vs v1)' },
];
const FLOATING = [
  { id: 'dialogs',      v1Src: 'legacy/dialog.js + css', v2Unit: 'js/ui dialog widgets + js/runtime dialog policy', openV2: 'alertDialog/confirmDialog/promptDialog/customDialog' },
  { id: 'context-menu', v1Src: 'legacy/menu.js + context-menu.js + css', v2Unit: 'js/runtime/menu/ + js/ui menu widgets', openV2: 'openContextMenu(x,y,items)' },
  { id: 'file-picker',  v1Src: 'legacy/file-picker.js + css', v2Unit: 'the v2 file picker', openV2: 'pickPath({...})' },
];

async function remediate(s, phaseTitle) {
  // Guarantee a CLEAN tree before this surface: stash any uncommitted leftovers from a
  // prior surface that failed its gate. Without this a failed attempt's abandoned changes
  // (which can sprawl into SHARED files) poison every subsequent surface's diff + commit.
  await agent(`Before auditing "${s.id}": ensure a CLEAN working tree. If git status --porcelain shows ANY uncommitted change, stash it (git stash push -u -m "leftover before ${s.id}" — recoverable) so this surface starts clean. Confirm git status is clean afterward. NEVER touch committed work.`, { label: `clean:${s.id}`, phase: phaseTitle, model: 'haiku' });
  let last = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const tag = `${s.id}${attempt > 1 ? '#' + attempt : ''}`;
    const punch = await agent(`AUDIT the v2 surface "${s.id}" against v1 for parity. ${CWD} v1 source: ${s.v1Src}. v2 unit: ${s.v2Unit}.${s.openV2 ? ' Open the v2 surface via ' + s.openV2 + '.' : ''} Enumerate v1's full unit set and classify each.${AUDIT_RULES} Return the punch-list.`, { label: `audit:${tag}`, phase: phaseTitle, schema: PUNCH, model: 'opus' });
    const open = punch.rows.filter((r) => r.classification !== 'matched');
    log(`${s.id}: ${punch.matched}/${punch.total} matched, ${open.length} to fix (attempt ${attempt})`);
    if (open.length) {
      await agent(`FIX every divergent/missing/faked row for v2 surface "${s.id}", porting EXACTLY from v1 source (${s.v1Src}) — never invent, match v1 to the pixel/behavior. ${CWD} The punch-list:\n${JSON.stringify(open)}\nApply the fixes to ${s.v2Unit}.${STYLE_RULES} If parity genuinely requires changing a SHARED file (a js/ui primitive/widget, a pc-os capability, a chrome/menu/tray file), change it CORRECTLY and FORWARD — NEVER add a backward-compat shim, an "optional for compatibility" arg, or a dual path (CLAUDE.md: fix forward, migrate EVERY consumer in the SAME change); migrate the consumers too, and the shared change commits WITH this surface. Keep bunx tsc --noEmit + bun run lint clean. Return what you fixed + any rows you could NOT fix (with why).`, { label: `fix:${tag}`, phase: phaseTitle, schema: FIXED, model: 'sonnet' });
    }
    const verdict = await agent(`GATE the v2 surface "${s.id}" against v1.${GATE_RULES} ${CWD}`, { label: `gate:${tag}`, phase: phaseTitle, schema: VERDICT, model: 'sonnet' });
    last = verdict;
    if (!verdict.pass) { log(`${s.id}: GATE RED (diff ${verdict.diffPct}% el ${verdict.elementMismatches} icon ${verdict.iconMismatches} dead ${verdict.deadInteractions}) — looping back`); continue; }
    const adv = await agent(`ADVERSARIAL re-audit of v2 "${s.id}" — assume it is STILL wrong and try to REFUTE the gate's pass. ${CWD} You are fed v1 source (${s.v1Src}) + the running app. Independently RE-READ v1, RE-DERIVE the pixel/element/icon deltas (do not trust the gate), hunt FAKES (a claim with no live path), DEAD interactions (a control that renders but does nothing / is z-occluded), SPURIOUS artifacts (something v2 shows that v1 does not), and BACKWARD-COMPAT shims (an "optional for compatibility" arg / dual path / kept-old-pattern in any file the fix touched — a DEFECT against CLAUDE.md fix-forward; emit verdict 'holes'). Default = NOT done unless it survives. Emit verdict 'clean' only if you cannot find a real defect. ruleCandidates = any class-of-bug worth a GATE lint.`, { label: `adv:${tag}`, phase: phaseTitle, schema: ADV, model: 'opus' });
    const clean = adv.verdict === 'clean' && adv.fakesFound.length === 0 && adv.deadInteractions.length === 0;
    if (clean) {
      const c = await agent(`COMMIT the v2 "${s.id}" parity fixes. ${CWD} Derive the file set from git status --porcelain + git diff --name-only; stage ALL files this fix touched by explicit path (never git add -A) — INCLUDING any shared primitive/capability/chrome/menu/tray file the parity fix legitimately required (each verified correct, forward-only, no backward-compat). Run the committed-subset build: git stash push --keep-index && bunx tsc --noEmit && git stash pop — it MUST be clean. Then commit (conventional message, end with the Co-Authored-By line) + push. Return committed/files/subsetClean/sha.`, { label: `commit:${s.id}`, phase: phaseTitle, schema: COMMIT, model: 'haiku' });
      return { surface: s.id, committed: c.committed, verdict, adv, sha: c.sha };
    }
    log(`${s.id}: ADVERSARIAL HOLES — fakes=${adv.fakesFound.length} dead=${adv.deadInteractions.length} spurious=${adv.spuriousArtifacts.length} — looping back`);
  }
  return { surface: s.id, committed: false, verdict: last, notes: 'did not reach clean in 2 attempts — surfaced for manual review' };
}

// ── Setup ──
phase('Setup')
await agent(`Prepare the parity harness. ${CWD} (1) Ensure the v1 worktree exists + is served on :8098 (scripts/visual/ref-v1.sh sets up .git/parity-v1-wt; start python3 dev-server.py 8098 in it if not serving). (2) Ensure v2 is served on :8099 (python3 dev-server.py 8099). (3) cd scripts/visual && bun install + bunx playwright install chromium if missing. (4) Read docs/superpowers/MASTER-PLAN.md §2 (the gate) + port-parity-audit-procedure.md so the procedure is loaded. Confirm both servers return 200.`, { label: 'setup', phase: 'Setup', model: 'sonnet' })

// ── Part A: ported surfaces, worst-first, sequential (live gate needs exclusive ports) ──
const results = []
phase('A: apps')
for (const s of APPS) results.push(await remediate(s, 'A: apps'))
phase('A: chrome+floating')
for (const s of CHROME) results.push(await remediate(s, 'A: chrome+floating'))
for (const s of FLOATING) results.push(await remediate(s, 'A: chrome+floating'))

phase('A: widgets')
const widgets = await agent(`Re-audit the 39 pixel-parity widgets vs their v1 gallery render. ${CWD} Run scripts/visual/widgets/parity.mjs, treat every widget's diff as a surface: any non-zero diff or measurement mismatch is a defect — fix it from the v1 widget source, re-run until each widget is clean. Commit per logical batch (explicit paths, committed-subset build). Report which widgets you fixed + the residual diffs. Do NOT mark a widget done without the computed diff being clean.`, { label: 'widgets', phase: 'A: widgets', model: 'opus' })

// ── Part B: port the remaining non-game v1 apps (full spec-from-v1 → build → gate) ──
phase('B: port new apps')
const portPlan = await agent(`Read docs/superpowers/app-port-backlog.md + docs/superpowers/MASTER-PLAN.md §4. ${CWD} Return the ORDERED list of remaining NON-GAME v1 apps to port (Tier 1 first), each with its blocking capability (if any). Games + screensavers are LAST — exclude them here. Just the plan; build happens next.`, { label: 'port-plan', phase: 'B: port new apps', model: 'opus', schema: { type: 'object', additionalProperties: false, required: ['apps','notes'], properties: { apps: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id','blockedBy'], properties: { id: { type: 'string' }, blockedBy: { type: 'string' } } } }, notes: { type: 'string' } } } })
log(`Part B: ${portPlan.apps.length} non-game apps to port: ${portPlan.apps.map((a) => a.id).join(', ')}`)
for (const a of portPlan.apps) {
  if (a.blockedBy && a.blockedBy !== 'none' && a.blockedBy !== '') {
    await agent(`Build the blocking capability "${a.blockedBy}" for app "${a.id}" per docs/superpowers/app-port-backlog.md + MASTER-PLAN §5. ${CWD} It is a pc-os facade: NO DOM-lib type in any exported signature; project host objects to FROZEN inert values (reuse the existing inert projections); add an escape-e2e probe vector. tsc/lint/escape-e2e green. Commit by explicit path + push.`, { label: `cap:${a.blockedBy}`, phase: 'B: port new apps', model: 'sonnet' })
  }
  await agent(`PORT the v1 app "${a.id}" to v2 (full path). ${CWD} (1) SPEC-FROM-V1: read legacy/apps/${a.id}/* line-by-line, emit a two-column will-implement/deferred contract (every command/shortcut/default/edge-case). (2) BUILD it in js/apps/${a.id}/ (.tsx JSX, machine-readable keys, no DOM-lib types crossing pc-os) + register it in js/runtime/boot/app-registry.ts.${STYLE_RULES} (3) GATE it (MASTER-PLAN §2 — ref+overlay+measure+icon+interaction). Commit by explicit path (incl. the registry edit — committed-subset build) + push only when gate-green.`, { label: `port:${a.id}`, phase: 'B: port new apps', model: 'sonnet' })
}

const committed = results.filter((r) => r.committed)
return {
  partA: { surfaces: results.length, committed: committed.length, green: committed.map((r) => r.surface), needsReview: results.filter((r) => !r.committed).map((r) => r.surface) },
  widgets: widgets.slice ? 'see log' : widgets,
  partB: { ported: portPlan.apps.map((a) => a.id) },
}
