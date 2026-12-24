#!/usr/bin/env bun
// The night's bookkeeping for .github/workflows/nightly.yml, from GitHub's own
// run records. Usage, inside a workflow run:
//
//   bun scripts/nightly.mjs plan     writes to $GITHUB_OUTPUT: `run`, whether
//                                    main changed since the last green night;
//                                    `since`, that night's commit; `debian` and
//                                    `persistence`, whether those guest runs
//                                    have anything new to try
//   bun scripts/nightly.mjs report   keeps the one "nightly is red" issue: opens
//                                    or rewrites it on a red night, closes it on
//                                    a green one

import { appendFileSync } from "node:fs";
import { z } from "zod";
import { classifyFailures, parseTestFailures, parseWorkerCrashes } from "./test-crash-report.mjs";

const MARKER = "<!-- pc-nightly -->";
const TITLE = "The nightly run is red";
/** Commits the workflows push themselves; they are never the suspect. */
const BOT_COMMIT = /^chore: regenerate (blog feed and help index|wren bindings)$/;

const runsSchema = z.object({ workflow_runs: z.array(z.object({ head_sha: z.string() })) });
const compareSchema = z.object({
  total_commits: z.number(),
  commits: z.array(z.object({ sha: z.string(), commit: z.object({ message: z.string() }) })),
  files: z
    .array(z.object({ filename: z.string(), previous_filename: z.string().optional() }))
    .default([]),
});
const jobsSchema = z.object({
  jobs: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      html_url: z.string(),
      conclusion: z.string().nullable(),
      steps: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })).default([]),
    }),
  ),
});
const issuesSchema = z.array(z.object({ number: z.number(), body: z.string().nullable() }));

/** GitHub lists no more changed files than this in one comparison. */
const MAX_COMPARED_FILES = 300;

const GUEST_SHARED = ["apps/linux/", "sdk/lib/linux.ts", "sdk/lib/linux/internal/"];
/** What each Linux guest run covers: a file, or a folder with its slash. They
 * take 20 to 35 minutes each, so a night runs one only when these changed. */
export const GUEST_PATHS = {
  debian: [
    ...GUEST_SHARED,
    ".github/workflows/linux-debian-e2e.yml",
    "scripts/e2e/linux-debian.mjs",
    "scripts/e2e/lib/debian-image-mirror.mjs",
    "scripts/e2e/lib/linux-app.ts",
    "sdk/platform/vendors/unkernel/",
    "sdk/system/packages/internal/linux-debian-channel.ts",
    "vendor/unkernel/",
  ],
  persistence: [
    ...GUEST_SHARED,
    ".github/workflows/linux-persistence-e2e.yml",
    "scripts/e2e/linux-persistence.mjs",
    "sdk/system/packages/internal/linux-channel.ts",
    "vendor/linux-wasm/",
  ],
};

/** @typedef {{ sha: string, title: string }} Commit */
/** @typedef {{ name: string, url: string, steps: string[], files: string[] }} FailedJob */

/**
 * Whether the night has anything to run. A manual start always runs, and so
 * does a night that could not learn when the last green one was.
 * @param {{ event: string, head: string, lastGreen: string | null }} state
 */
export function shouldRun({ event, head, lastGreen }) {
  return event !== "schedule" || lastGreen !== head;
}

/**
 * Whether a guest run has anything new to try. `changed` is null when nobody
 * can say what changed: a manual start, no green night to compare with, or
 * more files than GitHub lists.
 * @param {string[]} paths @param {string[] | null} changed
 */
export function covers(paths, changed) {
  return (
    changed === null ||
    changed.some((file) => paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p)))
  );
}

/**
 * The test files that failed in one job's log. A file whose only failures were
 * timeouts that passed on scripts/test.mjs's retry is not one of them.
 * @param {string} log
 */
export function failingFiles(log) {
  const output = log.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /gm, "");
  const crashes = parseWorkerCrashes(output);
  const result = parseTestFailures(output);
  const { timedOut } = classifyFailures(result, { crashed: true });
  const excused = /rerun: passed\./.test(output)
    ? new Set(timedOut.map((f) => `${f.file}\n${f.title}`))
    : new Set();
  const files = new Set(crashes.crashed.map((c) => c.file));
  for (const f of result.failures) {
    if (f.file && !excused.has(`${f.file}\n${f.title}`)) files.add(f.file);
  }
  return [...files].sort();
}

/** Inline code, so a commit title's `@name` or `#12` notifies and links nothing.
 * @param {string} text */
const code = (text) => `\`${text.replaceAll("`", "'")}\``;

/**
 * @param {{ sha: string, since: string | null, runUrl: string, jobs: FailedJob[],
 *   commits: Commit[], moreCommits: number }} night
 */
export function issueBody({ sha, since, runUrl, jobs, commits, moreCommits }) {
  const files = [...new Set(jobs.flatMap((j) => j.files))].sort();
  return [
    MARKER,
    `The [nightly run](${runUrl}) of main failed at ${sha}. This issue is rewritten each red night and closes itself on a green one.`,
    "## Failing jobs",
    ...jobs.map((j) => `- [${j.name}](${j.url})${j.steps.length ? `: ${j.steps.join(", ")}` : ""}`),
    ...(files.length ? ["## Failing test files", ...files.map((f) => `- ${code(f)}`)] : []),
    since ? `## Commits since the last green night (${since})` : "## Commits",
    ...(since
      ? commits.map((c) => `- ${c.sha} ${code(c.title)}`)
      : ["There is no earlier green night to compare with."]),
    ...(moreCommits > 0 ? [`- and ${String(moreCommits)} more`] : []),
  ].join("\n");
}

/** @param {string} name */
function env(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** @param {string} path @param {{ method?: string, body?: unknown }} [init] */
async function github(path, init = {}) {
  const res = await fetch(`${env("GITHUB_API_URL")}/repos/${env("GITHUB_REPOSITORY")}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env("GITHUB_TOKEN")}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  if (!res.ok)
    throw new Error(`GitHub ${init.method ?? "GET"} ${path}: HTTP ${String(res.status)}`);
  return res;
}

async function plan() {
  const head = env("GITHUB_SHA");
  /** @type {string | null} */
  let lastGreen = null;
  try {
    const res = await github(
      "/actions/workflows/nightly.yml/runs?branch=main&status=success&per_page=1",
    );
    lastGreen = runsSchema.parse(await res.json()).workflow_runs.at(0)?.head_sha ?? null;
  } catch (err) {
    console.log(`::warning::Could not read the last green night, so this one runs: ${String(err)}`);
  }
  const event = env("GITHUB_EVENT_NAME");
  const run = shouldRun({ event, head, lastGreen });
  const changed =
    run && lastGreen && event === "schedule" ? await changedSince(lastGreen, head) : null;
  const debian = run && covers(GUEST_PATHS.debian, changed);
  const persistence = run && covers(GUEST_PATHS.persistence, changed);
  console.log(
    `main is at ${head}; last green night ${lastGreen ?? "unknown"}; run: ${String(run)}; ` +
      `guests: Debian ${String(debian)}, persistence ${String(persistence)}`,
  );
  appendFileSync(
    env("GITHUB_OUTPUT"),
    `run=${String(run)}\nsince=${lastGreen ?? ""}\ndebian=${String(debian)}\npersistence=${String(persistence)}\n`,
  );
}

/** The files changed between two commits, or null when that is not known.
 * @param {string} since @param {string} head */
async function changedSince(since, head) {
  try {
    const res = await github(`/compare/${since}...${head}?per_page=1`);
    const { files } = compareSchema.parse(await res.json());
    if (files.length >= MAX_COMPARED_FILES) return null;
    return files.flatMap((f) => [
      f.filename,
      ...(f.previous_filename ? [f.previous_filename] : []),
    ]);
  } catch (err) {
    console.log(`::warning::Could not read what changed, so the guests run: ${String(err)}`);
    return null;
  }
}

/** @returns {Promise<FailedJob[]>} */
async function failedJobs() {
  const res = await github(
    `/actions/runs/${env("GITHUB_RUN_ID")}/attempts/${env("GITHUB_RUN_ATTEMPT")}/jobs?per_page=100`,
  );
  const failed = [];
  for (const job of jobsSchema.parse(await res.json()).jobs) {
    if (!job.conclusion || ["success", "skipped"].includes(job.conclusion)) continue;
    /** @type {string[]} */
    let files = [];
    try {
      files = failingFiles(await (await github(`/actions/jobs/${String(job.id)}/logs`)).text());
    } catch (err) {
      console.log(`::warning::No log for ${job.name}: ${String(err)}`);
    }
    failed.push({
      name: job.name,
      url: job.html_url,
      steps: job.steps.filter((s) => s.conclusion === "failure").map((s) => s.name),
      files,
    });
  }
  return failed;
}

async function report() {
  const sha = env("GITHUB_SHA");
  const runUrl = `${env("GITHUB_SERVER_URL")}/${env("GITHUB_REPOSITORY")}/actions/runs/${env("GITHUB_RUN_ID")}`;
  const open = issuesSchema.parse(
    await (await github("/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100")).json(),
  );
  const issue = open.find((i) => i.body?.startsWith(MARKER));

  const guests = [env("DEBIAN_RESULT"), env("PERSISTENCE_RESULT")];
  if (
    env("CI_RESULT") === "success" &&
    env("E2E_RESULT") === "success" &&
    guests.every((result) => result === "success" || result === "skipped")
  ) {
    if (issue) {
      const path = `/issues/${String(issue.number)}`;
      await github(`${path}/comments`, {
        method: "POST",
        body: { body: `Green again at ${sha}: ${runUrl}` },
      });
      await github(path, { method: "PATCH", body: { state: "closed" } });
    }
    return;
  }

  const since = process.env.SINCE || null;
  /** @type {Commit[]} */
  let commits = [];
  let moreCommits = 0;
  if (since) {
    const res = await github(`/compare/${since}...${sha}?per_page=100`);
    const compare = compareSchema.parse(await res.json());
    moreCommits = compare.total_commits - compare.commits.length;
    commits = compare.commits
      .map((c) => ({ sha: c.sha, title: c.commit.message.split("\n", 1)[0] ?? "" }))
      .filter((c) => !BOT_COMMIT.test(c.title));
  }
  const body = issueBody({ sha, since, runUrl, jobs: await failedJobs(), commits, moreCommits });
  await (issue
    ? github(`/issues/${String(issue.number)}`, { method: "PATCH", body: { body } })
    : github("/issues", { method: "POST", body: { title: TITLE, body, labels: ["bug"] } }));
}

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "plan") await plan();
  else if (command === "report") await report();
  else throw new Error("usage: nightly.mjs plan | report");
}
