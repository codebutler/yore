# Butler model eval

Compares every Butler model option across our real use cases — **chat**
(tools off) and **tool calling** (tools on) — and prints a scorecard so we can
pick models on evidence instead of vibes.

## What it measures

The suite lives in [`apps/butler/eval/suite.ts`](../../apps/butler/eval/suite.ts):

- **Chat scenarios** (tools off): greeting coherence, general knowledge
  (`Paris`), in-head arithmetic (`144`), staying in the 2003 persona.
- **Tool scenarios** (tools on): open the right app, compose a Mail draft,
  call `get_time`, discover apps, **not** over-use tools for trivial
  math, write into a text doc, and continue in an already-open app.

Each scenario has an objective grader. **Tools are simulated** — the eval
records which tool the model chose with what args and returns a canned result
using the shipped app and scripting catalogs, *without opening real windows*.
So it grades the model's tool-calling **decisions**, deterministically and
side-effect-free. Metrics per model: chat pass %, tool pass %, overall %, avg
latency, model load time.

## Running it — needs a GPU

WebLLM inference needs WebGPU, and each model downloads its weights on first
run, so this **cannot** run in CI/headless-without-GPU. Run it on a machine
with a working GPU (or an Apple-silicon Mac).

```sh
# 1. serve pc with the no-store dev server (so .ts transpiles + no stale cache)
python3 dev-server.py 8000

# 2. run the eval (opens a real browser window; first run downloads weights)
node scripts/eval/butler-model-eval.mjs --base http://localhost:8000
```

Options:

- `--models Llama-3.2-3B,Qwen3.5-4B` — only these (substring match on id/label).
- `--scenarios tool-compose,tool-continuation` — only these scenario ids.
- `--context 8192` — KV cache context for tool scenarios (default 8192, matching tools-on; try 4096 to diagnose model loading at the plain-chat setting).
- `--out report.json` — where to write the full JSON (default `eval-report.json`).

On a **headless GPU box**, wrap with a virtual display + WebGPU flags:

```sh
xvfb-run -a node scripts/eval/butler-model-eval.mjs
```

It prints a markdown scorecard and per-scenario failures, and writes the full
transcript (chosen tool calls + replies) to the JSON for inspection.

## Trusting the numbers

The scoring pipeline (tool loop → simulated tools → graders) is unit-tested
headless with a **mock engine** in
[`apps/butler/eval/suite.test.ts`](../../apps/butler/eval/suite.test.ts) —
a correct model response scores pass and a wrong one scores fail — so only the
model inference itself is unverified until you run it on a GPU.

## Extending

Add scenarios to `SCENARIOS` in `suite.ts` (pure data + a `grade(result)`
function). Keep graders objective; for subjective chat quality, prefer a
concrete check (a fact the answer must contain) over a judgment call. Re-run
`bun test apps/butler/eval` to keep the pipeline green.
