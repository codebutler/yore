// Butler model eval — runs the scenario suite (apps/butler/eval/suite.js)
// against EVERY model option, tools-off and tools-on, in a REAL browser with
// WebGPU, and prints a comparison scorecard + writes eval-report.json.
//
// This needs a GPU (WebLLM inference) and downloads each model's weights on
// first run, so it CANNOT run in the CI sandbox — run it on a machine with a
// GPU. See scripts/eval/README.md.
//
//   # start a no-store dev server first:  python3 dev-server.py 8000
//   node scripts/eval/butler-model-eval.mjs [--base http://localhost:8000]
//                                           [--models Llama-3.2-3B,Qwen3.5-4B]
//                                           [--context 8192]
//                                           [--out eval-report.json]
//
// On a headless GPU box, wrap with a virtual display + WebGPU flags:
//   xvfb-run -a node scripts/eval/butler-model-eval.mjs
//
// The tools are SIMULATED (no real windows open) — the eval measures each
// model's tool-calling DECISIONS, deterministically. Persona mirrors Butler's
// live system prompt closely enough for comparison.

import { chromium } from "playwright";
import { writeFileSync } from "node:fs";

/** @param {string} name
 * @param {string} def */
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const BASE = arg("base", "http://localhost:8000").replace(/\/$/, "");
const MODEL_FILTER = arg("models", "");
const OUT = arg("out", "eval-report.json");
const CONTEXT_WINDOW = Number(arg("context", "8192"));
if (!Number.isSafeInteger(CONTEXT_WINDOW) || CONTEXT_WINDOW <= 0)
  throw new Error("--context must be a positive integer");

// This runs INSIDE the page (browser context): load one model, run every
// scenario, return raw per-scenario results. Kept self-contained.
/** @param {{modelId:string,filter:readonly string[] | null,contextWindow:number}} options */
async function evalModelInPage({ modelId, filter, contextWindow }) {
  /** @template T
   * @param {string} path
   * @param {()=>Promise<T>} loadModule */
  const load = async (path, loadModule) => {
    try {
      return await loadModule();
    } catch (error) {
      throw new Error(
        `Cannot load ${path}: ${String(error instanceof Error ? error.stack : error)}`,
      );
    }
  };
  const llm = await load("/apps/butler/llm.ts", () => import("/apps/butler/llm.ts"));
  const { webLlmToolEngine } = await load(
    "/apps/butler/webllm-tool-engine.ts",
    () => import("/apps/butler/webllm-tool-engine.ts"),
  );
  const { runScenario } = await load(
    "/apps/butler/eval/run-scenario.ts",
    () => import("/apps/butler/eval/run-scenario.ts"),
  );
  const { SCENARIOS, simulatedTools } = await load(
    "/apps/butler/eval/suite.ts",
    () => import("/apps/butler/eval/suite.ts"),
  );
  const { TOOLS } = await load("/apps/butler/tools.ts", () => import("/apps/butler/tools.ts"));
  const { z } = await load("/vendor/zod/zod.mjs", () => import("/vendor/zod/zod.mjs"));
  const { APP_TABLE } = await load("/shell/app-table.ts", () => import("/shell/app-table.ts"));
  const { listDictionaries } = await load(
    "/sdk/system/scripting/dictionary.ts",
    () => import("/sdk/system/scripting/dictionary.ts"),
  );

  // Rebuild Butler's tool specs (mirror of index.js toolSpecs): zod → JSON
  // schema, strip $schema, constrain any `app` param to shipped windowed apps.
  // The source catalog is available before desktop composition finishes.
  const appEntries = Object.entries(APP_TABLE).filter(([, manifest]) => manifest.kind === "app");
  const appIds = appEntries.map(([id]) => id);
  const appListing = appEntries.map(([id, manifest]) => ({
    id,
    label: manifest.label,
    description: manifest.description || null,
    keywords: manifest.keywords || [],
  }));
  const dictionaries = listDictionaries(APP_TABLE).map((d) => ({
    appId: d.appId,
    label: d.label,
    description: d.description,
    verbs: Object.fromEntries(
      Object.entries(d.verbs).map(([name, decl]) => [
        name,
        {
          description: decl.description,
          args: Object.fromEntries(
            Object.entries(decl.args).map(([arg, spec]) => [
              arg,
              spec.optional ? `${String(spec.type)}?` : spec.type,
            ]),
          ),
        },
      ]),
    ),
  }));
  const specs = Object.entries(TOOLS).map(([name, t]) => {
    if (!(t.inputSchema instanceof z.ZodType))
      throw new Error(`Tool ${name} must use a Zod schema`);
    const parameters = z.toJSONSchema(t.inputSchema);
    delete parameters.$schema;
    const appProp = parameters.properties?.app;
    if (appProp && typeof appProp === "object" && appProp.type === "string" && appIds.length)
      appProp.enum = appIds;
    return { name, description: t.description ?? "", parameters };
  });

  const persona =
    "You are B.U.T.L.E.R. (Basic User Tool for Lookup, Explanation & Reference), a friendly " +
    "chatbot inside pc, a retro simulation of an early-2000s personal computer. Today is " +
    "Tuesday, July 8, 2003. Reply briefly, in one or two short sentences.";
  const extra = modelId.startsWith("Qwen3") ? { extra_body: { enable_thinking: false } } : {};

  const t0 = performance.now();
  await llm.loadModel(modelId, () => {}, { contextWindowSize: contextWindow });
  const loadMs = performance.now() - t0;
  const engine = llm.getRawEngine();
  if (!engine) throw new Error("no engine after load");

  const scenarios = filter ? SCENARIOS.filter((s) => filter.includes(s.id)) : SCENARIOS;
  const results = [];
  for (const scenario of scenarios) {
    try {
      const r = await runScenario(scenario, {
        engine: webLlmToolEngine(engine),
        execToolCall: simulatedTools(appIds, dictionaries, appListing),
        specs,
        persona: scenario.tools ? persona : persona, // same persona both ways
        extra,
      });
      results.push({
        id: scenario.id,
        desc: scenario.desc,
        tools: scenario.tools,
        pass: r.grade.pass,
        notes: r.grade.notes,
        ms: Math.round(r.ms),
        calls: r.calls.map((c) => ({ name: c.name, arguments: c.arguments })),
        reply: r.reply.slice(0, 240),
      });
    } catch (e) {
      results.push({
        id: scenario.id,
        tools: scenario.tools,
        pass: false,
        notes: `ERROR: ${String(e)}`,
      });
    }
  }
  await llm.unload();
  return { modelId, loadMs: Math.round(loadMs), results };
}

async function main() {
  console.log(`[eval] base=${BASE}`);
  async function openEvalPage() {
    const browser = await chromium.launch({
      headless: false,
      // Apple Silicon can run inference on its GPU. Forcing SwiftShader there
      // exposes navigator.gpu but fails when WebLLM allocates a large model.
      args:
        process.platform === "darwin"
          ? []
          : [
              "--no-sandbox",
              "--enable-unsafe-webgpu",
              "--enable-features=Vulkan",
              "--use-angle=swiftshader",
              "--enable-unsafe-swiftshader",
            ],
    });
    const page = await browser.newPage();
    page.on("console", (m) => {
      const t = m.text();
      if (/\[eval\]|error|failed/i.test(t)) console.log("  page:", t.slice(0, 160));
    });
    await page.goto(`${BASE}/?user=eval&saver=0&welcome=0`, { waitUntil: "domcontentloaded" });
    // First boot registers the service worker and reloads the page. Importing
    // app modules before it controls the page would parse raw TypeScript.
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, {
      timeout: 60_000,
    });
    if (!(await page.evaluate(() => !!navigator.gpu))) {
      await browser.close();
      throw new Error("navigator.gpu is not available — this machine has no WebGPU");
    }
    return { browser, page };
  }
  let { browser, page } = await openEvalPage();

  // Discover the model list from the app itself.
  let models = await page.evaluate(async () => {
    const { MODELS } = await import("/apps/butler/models.ts");
    return MODELS.map((m) => ({ id: m.id, label: m.label, sizeMb: m.sizeMb }));
  });
  if (MODEL_FILTER) {
    const want = MODEL_FILTER.split(",").map(/** @param {string} s */ (s) => s.trim());
    models = models.filter((m) => want.some((w) => m.id.includes(w) || m.label.includes(w)));
  }
  const scenFilter = arg("scenarios", "")
    ? arg("scenarios", "")
        .split(",")
        .map(/** @param {string} s */ (s) => s.trim())
    : null;

  console.log(`[eval] models: ${models.map((m) => m.label).join(", ")}`);
  /** @type {ModelReport[]} */
  const report = [];
  for (const [index, m] of models.entries()) {
    // A model's worker and GPU allocations do not always release promptly on
    // unload. Give every candidate a fresh browser process for a fair run.
    if (index > 0) {
      await browser.close();
      ({ browser, page } = await openEvalPage());
    }
    console.log(`\n[eval] ── ${m.label} (${m.id}) — loading + running…`);
    try {
      const out = await page.evaluate(evalModelInPage, {
        modelId: m.id,
        filter: scenFilter,
        contextWindow: CONTEXT_WINDOW,
      });
      report.push({ ...m, ...out });
      const passed = out.results.filter((r) => r.pass).length;
      console.log(
        `[eval] ${m.label}: ${String(passed)}/${String(out.results.length)} passed, load ${String(out.loadMs)}ms`,
      );
    } catch (e) {
      console.error(`[eval] ${m.label} FAILED:`, String(e));
      report.push({ ...m, error: String(e) });
    }
  }
  await browser.close();

  writeFileSync(OUT, JSON.stringify(report, null, 2));
  console.log(`\n[eval] wrote ${String(OUT)}`);
  printScorecard(report);
}

/** @typedef {{id:string,label:string,sizeMb:number} & (Awaited<ReturnType<typeof evalModelInPage>> | {error:string})} ModelReport */
/** @param {readonly ModelReport[]} report */
function printScorecard(report) {
  /** @param {readonly {pass:boolean}[]} rs */
  const rate = (rs) =>
    rs.length ? Math.round((rs.filter((r) => r.pass).length / rs.length) * 100) : 0;
  console.log("\n=== SCORECARD ===");
  console.log("| Model | Chat % | Tools % | Overall % | Avg tool ms | Load ms |");
  console.log("|---|---|---|---|---|---|");
  for (const m of report) {
    if ("error" in m) {
      console.log(`| ${m.label} | — | — | — | — | ERROR |`);
      continue;
    }
    const chat = m.results.filter((r) => !r.tools);
    const tool = m.results.filter((r) => r.tools);
    const toolMs = tool.length
      ? Math.round(tool.reduce((s, r) => s + (r.ms || 0), 0) / tool.length)
      : 0;
    console.log(
      `| ${m.label} | ${String(rate(chat))} | ${String(rate(tool))} | ${String(rate(m.results))} | ${String(toolMs)} | ${String(m.loadMs)} |`,
    );
  }
  console.log("\nPer-scenario failures:");
  for (const m of report) {
    if ("error" in m) continue;
    for (const r of m.results.filter((r) => !r.pass)) {
      console.log(`  ✗ ${m.label} / ${r.id}: ${r.notes || ""}`);
    }
  }
}

main().catch(
  /** @param {unknown} e */ (e) => {
    console.error(e);
    process.exit(1);
  },
);
