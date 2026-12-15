// A packaged app's audio tasks: which modules build-app.ts compiles into the
// app's audio graph worker (audio-tasks.ts), and what the worker's tasks
// read at run time. Amp is the case that exposed it: its MIDI backend ran
// as a task the package never carried, so the graph worker could not load
// it, and the synthesizer and SoundFont it reads were not in the bundle.
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { audioTaskModules, readAudioTaskStarts } from "./audio-tasks.ts";
import { AUDIO_GRAPH_WORKER, audioGraphWorkerEntry } from "./build-app.ts";
import { packagedWorkers } from "./module-workers.ts";
import { reachedBindings, SERVICE_BINDINGS } from "./service-bindings.ts";

const folder = await realpath(await mkdtemp(join(tmpdir(), "yore-audio-tasks-")));
afterAll(() => rm(folder, { recursive: true, force: true }));

test("an audio task's module is read where it starts, with or without .href, through a const", () => {
  const source = [
    'const TASK = new URL("./const-task.ts", import.meta.url).href;',
    'createAudioTask(new URL("./a-task.ts", import.meta.url).href, {});',
    'createAudioTask(new URL("./b-task.ts?v=1", import.meta.url), {});',
    "createAudioTask(TASK, {});",
    "backends.createAudioTask(name, {});",
    'createAudioTask("/apps/x/c-task.ts", {});',
  ].join("\n");
  const reading = readAudioTaskStarts("apps/x/view.ts", source, "/repo");
  expect([...reading.programs].sort()).toEqual([
    "apps/x/a-task.ts",
    "apps/x/b-task.ts",
    "apps/x/const-task.ts",
  ]);
  expect(reading.unreadable).toEqual([
    "apps/x/view.ts:5: backends.createAudioTask(name, {})",
    'apps/x/view.ts:6: createAudioTask("/apps/x/c-task.ts", {})',
  ]);
});

test("an app that starts an audio task the build cannot read, or one that is not there, fails to build", async () => {
  const root = join(folder, "unreadable");
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  await write(
    "apps/probe/main.ts",
    "export const go = (name: string) => createAudioTask(name, {});\n",
  );
  expect(() => audioTaskModules(["apps/probe/main.ts"], root)).toThrow(
    /start one it cannot[^]*apps\/probe\/main\.ts:1: createAudioTask\(name, \{\}\)/,
  );
  await write(
    "apps/probe/main.ts",
    'createAudioTask(new URL("./gone-task.ts", import.meta.url).href, {});\n',
  );
  expect(() => audioTaskModules(["apps/probe/main.ts"], root)).toThrow(
    /apps\/probe\/gone-task\.ts/,
  );
});

test("Amp carries its MIDI task in an audio graph worker, and the synthesizer and SoundFonts it reads", async () => {
  const tasks = audioTaskModules(["apps/amp/manifest.ts"]);
  expect(tasks).toEqual(["apps/amp/backend-task.ts"]);
  const graph = [
    "apps/amp/manifest.ts",
    ...(await reachedBindings("apps/amp/manifest.ts", SERVICE_BINDINGS)).map((row) => row.binding),
  ];
  const { programs, files } = packagedWorkers(graph, tasks);
  expect(programs).toContain(AUDIO_GRAPH_WORKER);
  expect(programs).toContain("sdk/platform/native/audio/decoder-worker.ts");
  for (const file of [
    "soundfonts/GeneralUser-GS.sf3",
    "soundfonts/Meowsic-Cat.sf3",
    "vendor/js-synthesizer/js-synthesizer.js",
    "vendor/js-synthesizer/js-synthesizer.worklet.js",
    "vendor/js-synthesizer/libfluidsynth-2.4.6-with-libsndfile.js",
    "vendor/tonejs-midi/Midi.js",
  ])
    expect(files).toContain(file);
  expect(audioGraphWorkerEntry(tasks, "/repo").join("\n")).toContain(
    '"apps/amp/backend-task.ts": () => import("/repo/apps/amp/backend-task.ts"),',
  );
}, 60_000);
