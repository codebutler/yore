// Regenerate sdk/system/packages/internal/manifests/butler-*.ts — the pinned per-file
// manifests behind Butler's "files"-kind model packages (no mirroring:
// the installer downloads straight from the upstream mlc-ai Hugging Face
// repos + the binary-mlc-llm-libs wasm host, sha256-verifying every file).
//
// For each model in MODELS below it:
//   1. resolves the HF repo's current commit (the PIN — download URLs use
//      /resolve/<commit>/ so a later upstream push can't change what we
//      fetch),
//   2. lists the repo tree at that commit: LFS files carry their sha256
//      in the listing; small non-LFS files (json/txt) are downloaded here
//      and hashed,
//   3. extracts the model_lib wasm URL for the model from the vendored
//      web-llm bundle (vendor/web-llm/web-llm.mjs — the SAME bundle the
//      app runs, so the cache key always matches what WebLLM requests),
//      downloads it, and hashes it,
//   4. writes sdk/system/packages/internal/manifests/<pkgId>.ts.
//
// Each manifest row has BOTH `key` (the un-pinned URL WebLLM requests at
// runtime — the Cache API key the installer stores under) and `url` (the
// commit-pinned URL the installer downloads from). The wasm has no
// pinnable URL (the GitHub commits API isn't reachable from every dev
// env), so key === url there and the sha256 check is the integrity guard.
//
// The GGUF models are what a computer without a browser's engine runs
// (sdk/platform/native/linux/language-models/catalog.ts): one file each, from
// the repo that publishes it, kept under its own name in a folder.
//
// Run after bumping a model in sdk/platform/vendors/web-llm/models.ts or
// re-vendoring web-llm (the model_lib version is baked into the bundle):
//   node scripts/build-butler-model-manifests.mjs [<pkgId> …]
// Then bump `version` on the matching registry rows if content changed.

import { z } from "zod";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(ROOT, "sdk", "system", "packages", "internal", "manifests");
const HF = "https://huggingface.co";

// pkgId ↔ MLC model id. Keep in sync with sdk/platform/vendors/web-llm/models.ts.
const MODELS = [
  { pkgId: "butler-qwen3-0.6b", modelId: "Qwen3-0.6B-q4f16_1-MLC" },
  { pkgId: "butler-llama-3.2-1b", modelId: "Llama-3.2-1B-Instruct-q4f16_1-MLC" },
  { pkgId: "butler-llama-3.2-3b", modelId: "Llama-3.2-3B-Instruct-q4f16_1-MLC" },
  { pkgId: "butler-qwen2.5-3b", modelId: "Qwen2.5-3B-Instruct-q4f16_1-MLC" },
  { pkgId: "butler-qwen3.5-4b", modelId: "Qwen3.5-4B-q4f16_1-MLC" },
  { pkgId: "butler-qwen3.5-9b", modelId: "Qwen3.5-9B-q4f16_1-MLC" },
];

// pkgId, the repo and the file in it. Keep in sync with
// sdk/platform/native/linux/language-models/catalog.ts.
const GGUF = [
  {
    pkgId: "butler-gguf-qwen3-0.6b",
    repo: "unsloth/Qwen3-0.6B-GGUF",
    file: "Qwen3-0.6B-Q4_K_M.gguf",
  },
  {
    pkgId: "butler-gguf-llama-3.2-1b",
    repo: "bartowski/Llama-3.2-1B-Instruct-GGUF",
    file: "Llama-3.2-1B-Instruct-Q4_K_M.gguf",
  },
  {
    pkgId: "butler-gguf-qwen2.5-3b",
    repo: "Qwen/Qwen2.5-3B-Instruct-GGUF",
    file: "qwen2.5-3b-instruct-q4_k_m.gguf",
  },
  {
    pkgId: "butler-gguf-llama-3.2-3b",
    repo: "bartowski/Llama-3.2-3B-Instruct-GGUF",
    file: "Llama-3.2-3B-Instruct-Q4_K_M.gguf",
  },
  {
    pkgId: "butler-gguf-qwen3.5-4b",
    repo: "unsloth/Qwen3.5-4B-GGUF",
    file: "Qwen3.5-4B-Q4_K_M.gguf",
  },
  {
    pkgId: "butler-gguf-qwen3.5-9b",
    repo: "unsloth/Qwen3.5-9B-GGUF",
    file: "Qwen3.5-9B-Q4_K_M.gguf",
  },
];

// Repo housekeeping files WebLLM never requests.
const SKIP = new Set([".gitattributes", "README.md"]);

/** @param {string} url @param {RequestInit} [init] */
async function fetchOk(url, init) {
  const resp = await fetch(url, init);
  if (!resp.ok) throw new Error(`HTTP ${String(resp.status)} for ${url}`);
  return resp;
}

/** @param {string} url */
async function sha256Of(url) {
  const resp = await fetchOk(url);
  const hash = createHash("sha256");
  if (!resp.body) throw new Error(`Missing response body for ${url}`);
  for await (const chunk of resp.body) hash.update(chunk);
  return hash.digest("hex");
}

// The model_lib wasm URL is `modelLibURLPrefix + modelVersion + "/<file>"`
// inside the vendored bundle; read all three pieces out of the bundle
// itself so a web-llm re-vendor can't silently desync the cache key.
/** @param {string} modelId */ async function wasmUrlFor(modelId) {
  const bundle = await readFile(join(ROOT, "vendor", "web-llm", "web-llm.mjs"), "utf8");
  const prefix = bundle.match(/modelLibURLPrefix="([^"]+)"/)?.[1];
  const version = bundle.match(/modelVersion="([^"]+)"/)?.[1];
  const lib = bundle.match(
    new RegExp(
      `model_id:"${modelId.replaceAll(".", "\\.")}",model_lib:modelLibURLPrefix\\+modelVersion\\+"([^"]+)"`,
    ),
  )?.[1];
  if (!prefix || !version || !lib) {
    throw new Error(`model_lib for ${modelId} not found in vendor/web-llm/web-llm.mjs`);
  }
  return `${prefix}${version}${lib}`;
}

const modelSchema = z.looseObject({ sha: z.string() });
const treeSchema = z.array(
  z.looseObject({
    type: z.string(),
    path: z.string(),
    size: z.number().optional(),
    lfs: z.looseObject({ oid: z.string() }).optional(),
  }),
);
/** @param {{pkgId:string,modelId:string}} model */
async function buildManifest({ pkgId, modelId }) {
  const repo = `mlc-ai/${modelId}`;
  const { sha: revision } = modelSchema.parse(
    await (await fetchOk(`${HF}/api/models/${repo}`)).json(),
  );
  const tree = treeSchema.parse(
    await (await fetchOk(`${HF}/api/models/${repo}/tree/${revision}?recursive=true`)).json(),
  );

  const files = [];
  for (const f of tree) {
    if (f.type !== "file" || SKIP.has(f.path)) continue;
    if (f.size === undefined) throw new Error(`Missing file size for ${f.path}`);
    const url = `${HF}/${repo}/resolve/${revision}/${f.path}`;
    files.push({
      // WebLLM requests <model>/resolve/main/<path> (appendModelUrlSuffix
      // in the bundle) — that exact string is the Cache API key.
      key: `${HF}/${repo}/resolve/main/${f.path}`,
      url,
      scope: f.path === "mlc-chat-config.json" ? "webllm/config" : "webllm/model",
      bytes: f.size,
      sha256: f.lfs ? f.lfs.oid : await sha256Of(url),
    });
    process.stdout.write(`  ${f.path} ${f.lfs ? "(lfs)" : "(hashed)"}\n`);
  }

  const wasmUrl = await wasmUrlFor(modelId);
  process.stdout.write(`  ${String(wasmUrl.split("/").pop())} (hashing…)\n`);
  const wasmResp = await fetchOk(wasmUrl);
  const wasmBytes = Number(wasmResp.headers.get("content-length")) || 0;
  const hash = createHash("sha256");
  let counted = 0;
  if (!wasmResp.body) throw new Error(`Missing response body for ${wasmUrl}`);
  for await (const chunk of wasmResp.body) {
    hash.update(chunk);
    counted += chunk.length;
  }
  files.push({
    key: wasmUrl,
    url: wasmUrl,
    scope: "webllm/wasm",
    bytes: wasmBytes || counted,
    sha256: hash.digest("hex"),
  });

  const totalBytes = files.reduce((n, f) => n + f.bytes, 0);
  return { pkgId, modelId, revision, totalBytes, files };
}

/** @param {{pkgId:string,repo:string,file:string}} model */
async function buildGgufManifest({ pkgId, repo, file }) {
  const { sha: revision } = modelSchema.parse(
    await (await fetchOk(`${HF}/api/models/${repo}`)).json(),
  );
  const tree = treeSchema.parse(
    await (await fetchOk(`${HF}/api/models/${repo}/tree/${revision}`)).json(),
  );
  const found = tree.find((entry) => entry.path === file);
  if (!found?.lfs || found.size === undefined) throw new Error(`${repo} has no ${file}`);
  return {
    pkgId,
    modelId: file,
    revision,
    totalBytes: found.size,
    files: [
      {
        key: file,
        url: `${HF}/${repo}/resolve/${revision}/${file}`,
        scope: "models",
        bytes: found.size,
        sha256: found.lfs.oid,
      },
    ],
  };
}

/** @param {Awaited<ReturnType<typeof buildManifest>>} m @param {string} about */
function renderModule(m, about) {
  const rows = m.files
    .map(
      (f) =>
        `    {\n      key: ${JSON.stringify(f.key)},\n      url: ${JSON.stringify(f.url)},\n` +
        `      scope: ${JSON.stringify(f.scope)},\n      bytes: ${String(f.bytes)},\n` +
        `      sha256: ${JSON.stringify(f.sha256)},\n    },`,
    )
    .join("\n");
  return `// GENERATED by scripts/build-butler-model-manifests.mjs — do not hand-edit.
${about}

import type { FilesManifest } from "../files-install.ts";

export default {
  pkgId: ${JSON.stringify(m.pkgId)},
  modelId: ${JSON.stringify(m.modelId)},
  revision: ${JSON.stringify(m.revision)},
  totalBytes: ${String(m.totalBytes)},
  files: [
${rows}
  ],
} satisfies FilesManifest;
`;
}

/** @param {{revision:string,modelId:string}} m */
const webAbout = (m) => `// ${m.modelId}, pinned to mlc-ai revision ${m.revision}.
// Consumed by sdk/system/packages/internal/files-install.ts via the registry row's
// \`manifest\` thunk. \`key\` is the Cache API key WebLLM requests at
// runtime; \`url\` is the commit-pinned download source.`;
/** @param {string} repo @param {string} revision */
const ggufAbout = (repo, revision) => `// ${repo}, pinned to revision ${revision}.
// \`key\` is the file's name in the package store's folder; \`url\` is the
// commit-pinned download source.`;

const wanted = process.argv.slice(2);
/** @param {{pkgId:string}} spec */
const isWanted = (spec) => !wanted.length || wanted.includes(spec.pkgId);

/** @param {Awaited<ReturnType<typeof buildManifest>>} manifest @param {string} about */
async function write(manifest, about) {
  const out = join(OUT_DIR, `${manifest.pkgId}.ts`);
  await writeFile(out, renderModule(manifest, about));
  process.stdout.write(
    `  → ${out} (${String(manifest.files.length)} files, ${(manifest.totalBytes / 1e6).toFixed(0)} MB)\n`,
  );
}

await mkdir(OUT_DIR, { recursive: true });
for (const spec of MODELS.filter(isWanted)) {
  process.stdout.write(`${spec.pkgId} ← ${spec.modelId}\n`);
  const manifest = await buildManifest(spec);
  await write(manifest, webAbout(manifest));
}
for (const spec of GGUF.filter(isWanted)) {
  process.stdout.write(`${spec.pkgId} ← ${spec.repo}\n`);
  const manifest = await buildGgufManifest(spec);
  await write(manifest, ggufAbout(spec.repo, manifest.revision));
}
