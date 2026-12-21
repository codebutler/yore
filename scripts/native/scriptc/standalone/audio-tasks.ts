// Which audio tasks a packaged app can start. An app starts a task by the URL
// of its module (`createAudioTask(new URL("./x-task.ts", import.meta.url).href,
// options)`, sdk/platform/audio-task.ts), and on a native host the audio graph
// worker loads that module (sdk/platform/native/audio/graph-worker.ts). A
// packaged executable runs no code from disk, so the build compiles every task
// the app can start into its graph worker (build-app.ts,
// bun-audio-graph-worker.ts), looked up by the path its URL names under the
// packaged resource root.
//
// Where the build cannot read which module a task is started with, it fails
// rather than ship an app whose sound fails at run time: every call names its
// module with the literal form (also through a `const` of one, with or
// without `.href`).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-api";
import { repository } from "./build.ts";
import {
  bare,
  constInitializers,
  MODULE,
  place,
  relativeModuleUrl,
  repoPath,
  trusted,
  valueGraph,
} from "./module-urls.ts";

/** The calls that start an audio task, and which argument is its module. */
const STARTS: Readonly<Record<string, number>> = { createAudioTask: 0 };

/** A URL expression without a trailing `.href` (and parentheses, casts). */
function urlOf(node: ts.Expression): ts.Expression {
  const value = bare(node);
  return ts.isPropertyAccessExpression(value) && value.name.text === "href"
    ? bare(value.expression)
    : value;
}

/** What `file` says about audio tasks: the modules it starts them with
 *  (repo-relative) and the starts whose module it does not name. */
export function readAudioTaskStarts(
  file: string,
  source: string,
  root = repository,
): { readonly programs: readonly string[]; readonly unreadable: readonly string[] } {
  const programs: string[] = [];
  const unreadable: string[] = [];
  if (!Object.keys(STARTS).some((name) => source.includes(name))) return { programs, unreadable };
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const constants = constInitializers(tree);
  const named = (argument: ts.Expression): string | null => {
    const value = urlOf(argument);
    const url = relativeModuleUrl(value);
    if (url !== null) return repoPath(file, url, root);
    if (!ts.isIdentifier(value)) return null;
    const values = constants.get(value.text);
    const only = values?.length === 1 ? values[0] : undefined;
    const literal = only && relativeModuleUrl(urlOf(only));
    return literal ? repoPath(file, literal, root) : null;
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : null;
      const index = name === null ? undefined : STARTS[name];
      const argument = index === undefined ? undefined : node.arguments[index];
      if (argument) {
        const program = named(argument);
        if (program === null) unreadable.push(place(file, tree, node));
        else programs.push(program);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { programs, unreadable };
}

/** The audio-task modules an app whose graph starts at `entries` can start,
 *  repo-relative and sorted. Fails where a task is started with a module the
 *  build cannot read, or one that does not exist. */
export function audioTaskModules(entries: readonly string[], root = repository): string[] {
  const { files, failures } = valueGraph(entries, root);
  if (failures.length)
    throw new Error(`Cannot read ${entries.join(", ")}'s import graph:\n${failures.join("\n")}`);
  const programs = new Set<string>();
  const unreadable: string[] = [];
  for (const file of files) {
    if (trusted(file) || !MODULE.test(file)) continue;
    const reading = readAudioTaskStarts(file, readFileSync(join(root, file), "utf8"), root);
    for (const program of reading.programs) programs.add(program);
    unreadable.push(...reading.unreadable);
  }
  if (unreadable.length)
    throw new Error(
      "A packaged app carries only the audio tasks its build can read, and these start one " +
        'it cannot: name the module with `new URL("./task.ts", import.meta.url).href`.\n' +
        unreadable.join("\n"),
    );
  const absent = [...programs].filter((program) => !existsSync(join(root, program)));
  if (absent.length)
    throw new Error(`These audio tasks' modules do not exist:\n${absent.sort().join("\n")}`);
  return [...programs].sort();
}
