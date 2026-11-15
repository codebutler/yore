// Only these fixture suites may be omitted. Whole-repository migration
// contracts live separately and always run. An absent/failed path filter,
// local invocation, branch push, or manual dispatch keeps the full suite.
const migrationFixtures = new Set([
  "scripts/migrate-tree.test.js",
  "scripts/migrate-toolkit-class-imports.test.js",
  "scripts/migrate-text-widgets.test.js",
  "scripts/migrate-button-widgets.test.js",
  "scripts/migrate-box-widgets.test.js",
  "scripts/migrate-list-widgets.test.js",
  "scripts/migrate-rest-widgets.test.js",
]);

/** @param {string[]} paths
 * @param {Record<string, string | undefined>} env
 * @returns {string[]} */
export function selectTestPaths(paths, env) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_EVENT_NAME !== "pull_request_target" ||
    env.CI_MIGRATION_TESTS !== "false"
  )
    return paths;
  return paths.filter((path) => !migrationFixtures.has(path.replace(/^\.\//, "")));
}
