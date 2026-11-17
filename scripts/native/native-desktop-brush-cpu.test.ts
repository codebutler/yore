import { required } from "../../sdk/std/testing/required.ts";
import { tmpdir } from "node:os";
import { APP_TABLE } from "../../shell/app-table.ts";
import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

interface BrushCpuResult {
  readonly type: "brush-cpu-result";
  readonly pid: number;
  readonly mode: "draw" | "reopen";
  readonly rootDirectory: string;
  readonly catalogApps: number;
  readonly windows: number;
  readonly canvasProfile: "drawing";
  readonly pointerClassification: "synthetic-router" | "none";
  readonly initialDraftCount: number;
  readonly inode: string;
  readonly path: string;
  readonly recordType: string;
  readonly bodySha256: string;
  readonly pixelSha256: string;
}

const repository = resolve(import.meta.dir, "../..");
const child = resolve(import.meta.dir, "native-desktop-brush-cpu-child.ts");

async function runChild(
  mode: BrushCpuResult["mode"],
  rootDirectory: string,
): Promise<BrushCpuResult> {
  const processHandle = Bun.spawn(
    [process.execPath, child, JSON.stringify({ mode, rootDirectory })],
    {
      cwd: repository,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env },
    },
  );
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`${mode} Brush CPU child timed out`));
      }, 30_000);
    });
    const [exitCode, stdout, stderr] = await Promise.race([
      Promise.all([
        processHandle.exited,
        new Response(processHandle.stdout).text(),
        new Response(processHandle.stderr).text(),
      ]),
      deadline,
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const lines = stdout.trim().split("\n");
    expect(lines).toHaveLength(1);
    const result = JSON.parse(
      required(lines[0], "scripts/native/native-desktop-brush-cpu.test.ts:58"),
    ) as BrushCpuResult;
    expect(result.type).toBe("brush-cpu-result");
    expect(result.pid).toBe(processHandle.pid);
    expect(result.mode).toBe(mode);
    expect(result.rootDirectory).toBe(rootDirectory);
    return result;
  } catch (error) {
    processHandle.kill("SIGKILL");
    await processHandle.exited.catch(() => {});
    throw error;
  } finally {
    const readTimer = (): typeof timer => timer;
    const currentTimer = readTimer();
    if (currentTimer) clearTimeout(currentTimer);
  }
}

test("full catalog Brush draws through the CPU router and reopens one SQLite inode in a fresh process", async () => {
  const rootDirectory = await mkdtemp(resolve(tmpdir(), "yore-native-brush-cpu-"));
  const drawn = await runChild("draw", rootDirectory);
  const reopened = await runChild("reopen", rootDirectory);
  const evidence = {
    classification: "cpu-canvaskit-synthetic-router-and-fresh-process-sqlite",
    rootDirectory,
    drawn,
    reopened,
  };
  await writeFile(
    resolve(rootDirectory, "brush-cpu-evidence.json"),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );

  expect(drawn.pid).not.toBe(reopened.pid);
  expect(drawn.catalogApps).toBe(Object.keys(APP_TABLE).length);
  expect(reopened.catalogApps).toBe(Object.keys(APP_TABLE).length);
  expect(drawn.canvasProfile).toBe("drawing");
  expect(reopened.canvasProfile).toBe("drawing");
  expect(drawn.pointerClassification).toBe("synthetic-router");
  expect(reopened.pointerClassification).toBe("none");
  expect(drawn.initialDraftCount).toBe(0);
  expect(reopened.initialDraftCount).toBe(1);
  expect(reopened.inode).toBe(drawn.inode);
  expect(reopened.path).toBe(drawn.path);
  expect(reopened.recordType).toBe("image");
  expect(reopened.bodySha256).toBe(drawn.bodySha256);
  expect(reopened.pixelSha256).toBe(drawn.pixelSha256);
  expect(drawn.bodySha256).not.toBe("");
  expect(drawn.pixelSha256).not.toBe("");

  console.info(`Brush CPU/SQLite evidence preserved at ${rootDirectory}`);
}, 70_000);
