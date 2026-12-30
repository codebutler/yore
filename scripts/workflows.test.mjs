import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

// What the checks and preview workflows promise each other and the ruleset. A
// PR that changes only workflow files runs this file and nothing else
// (`bun run check:workflows`).

const REPO_ROOT = join(import.meta.dir, "..");

const permissions = z.record(z.string(), z.string());
const workflow = z.object({
  on: z.record(z.string(), z.unknown()),
  permissions: permissions.optional(),
  jobs: z.record(
    z.string(),
    z.object({
      name: z.string().optional(),
      if: z.string().optional(),
      uses: z.string().optional(),
      needs: z.union([z.string(), z.array(z.string())]).optional(),
      permissions: permissions.optional(),
    }),
  ),
});

/** @param {string} name */
const read = (name) => readFileSync(join(REPO_ROOT, ".github/workflows", name), "utf8");
/** @param {string} name */
const parse = (name) => workflow.parse(Bun.YAML.parse(read(name)));

describe("ci.yml", () => {
  test("runs on ready PRs, at night and by hand, never on a push", () => {
    const ci = parse("ci.yml");
    expect(Object.keys(ci.on).sort()).toEqual([
      "pull_request_target",
      "workflow_call",
      "workflow_dispatch",
    ]);
    const { types } = z.object({ types: z.array(z.string()) }).parse(ci.on.pull_request_target);
    expect(types).toContain("ready_for_review");
    expect(ci.jobs.checks?.if).toContain("!github.event.pull_request.draft");
  });

  // GitHub counts a job skipped by `if:` as a success. Under the required name
  // that success would let auto-merge land a PR the moment it is made ready, or
  // pass checks on an untrusted fork PR without running anything.
  test("a job skipped for a draft, closed, or fork PR never carries the required check's name", () => {
    const checks = parse("ci.yml").jobs.checks;
    const required = "'check (checks, xs)'";
    expect(checks?.name).toBe(
      "${{ (github.event.action == 'closed' || github.event.pull_request.draft || " +
        "(github.event_name == 'pull_request_target' && " +
        "github.event.pull_request.head.repo.full_name != github.repository)) && " +
        `'checks not run' || ${required} }}`,
    );
    expect(checks?.if).toBe(
      "github.event.action != 'closed' && !github.event.pull_request.draft && " +
        "(github.event_name != 'pull_request_target' || " +
        "github.event.pull_request.head.repo.full_name == github.repository)",
    );
  });

  test("ci.yml fetches PR changed files safely and passes CI_CHANGED_FILES_PATH to test", () => {
    const workflowSchema = z.object({
      jobs: z.object({
        checks: z.object({
          steps: z.array(
            z.object({
              id: z.string().optional(),
              name: z.string().optional(),
              if: z.string().optional(),
              "continue-on-error": z.boolean().optional(),
              env: z.record(z.string(), z.string()).optional(),
              run: z.string().optional(),
            }),
          ),
        }),
      }),
    });
    const parsed = workflowSchema.parse(
      Bun.YAML.parse(readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8")),
    );
    const steps = parsed.jobs.checks.steps;
    const fetchIdx = steps.findIndex((s) => s.id === "changed-files");
    const installIdx = steps.findIndex((s) => s.run?.includes("bun install"));
    const testStep = steps.find((s) => s.name === "test");

    expect(fetchIdx).toBeGreaterThan(-1);
    expect(installIdx).toBeGreaterThan(fetchIdx);
    const fetchStep = steps[fetchIdx];
    expect(fetchStep?.["continue-on-error"]).toBe(true);
    expect(fetchStep?.if).toContain("pull_request_target");
    expect(fetchStep?.run).toContain(">= 3000");
    expect(fetchStep?.run).toContain("previous_filename");
    expect(testStep?.env?.CI_CHANGED_FILES_PATH).toContain("steps.changed-files.outcome");
    expect(testStep?.env?.GITHUB_TOKEN).toBeUndefined();
  });
});

describe("nightly.yml", () => {
  test("runs all of ci.yml and e2e.yml, which start on no merge of their own", () => {
    const nightly = parse("nightly.yml");
    expect(Object.keys(nightly.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    for (const name of ["ci", "e2e"]) {
      expect(nightly.jobs[name]?.uses).toBe(`./.github/workflows/${name}.yml`);
      expect(Object.keys(parse(`${name}.yml`).on)).not.toContain("push");
    }
    expect(nightly.jobs.report?.needs).toEqual(["plan", "ci", "e2e", "debian", "persistence"]);
  });

  test("runs a Linux guest only when the plan says that what it covers changed", () => {
    const nightly = parse("nightly.yml");
    for (const name of ["debian", "persistence"]) {
      const file = `linux-${name}-e2e.yml`;
      expect(nightly.jobs[name]?.uses).toBe(`./.github/workflows/${file}`);
      expect(nightly.jobs[name]?.if).toContain(`needs.plan.outputs.${name} == 'true'`);
      expect(Object.keys(parse(file).on).sort()).toEqual(["workflow_call", "workflow_dispatch"]);
      // Else a run started by hand on main and the night cancel each other.
      expect(read(file)).toMatch(/group: .*github\.workflow/);
    }
  });

  // GitHub refuses to start a run whose called workflow asks for more.
  test("grants what the workflows it calls ask for", () => {
    const granted = parse("nightly.yml").permissions;
    for (const name of ["ci.yml", "e2e.yml", "linux-debian-e2e.yml", "linux-persistence-e2e.yml"]) {
      for (const [scope, access] of Object.entries(parse(name).permissions ?? {})) {
        expect(granted?.[scope], `${name}: ${scope}`).toBe(access);
      }
    }
  });
});

test("a draft gets a preview only with the `preview` label, and fork PRs never run", () => {
  const preview = parse("pr-preview.yml");
  const { types } = z.object({ types: z.array(z.string()) }).parse(preview.on.pull_request_target);
  for (const type of ["ready_for_review", "labeled", "closed"]) expect(types).toContain(type);
  expect(preview.jobs.deploy?.if).toContain(
    "github.event.pull_request.head.repo.full_name == github.repository",
  );
  expect(preview.jobs.deploy?.if).toContain("!github.event.pull_request.draft");
  expect(preview.jobs.deploy?.if).toContain("labels.*.name, 'preview')");
  expect(preview.jobs.teardown?.if).toBe(
    "github.event.action == 'closed' && github.event.pull_request.head.repo.full_name == github.repository",
  );
});

test("busybox-rebuild never runs fork PRs on the self-hosted runner", () => {
  const busybox = parse("busybox-rebuild.yml");
  expect(busybox.jobs.rebuild?.if).toBe(
    "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository",
  );
});

// Its commit must be skipped by message, or a rebuild would start another one.
test("the catalog job skips the commit it pushes", () => {
  const catalogs = read("rebuild-catalogs.yml");
  const message = /git commit -m "([^"]+)"/.exec(catalogs)?.[1];
  expect(message).toBeString();
  expect(parse("rebuild-catalogs.yml").jobs.rebuild?.if).toContain(`!= '${String(message)}'`);
});
