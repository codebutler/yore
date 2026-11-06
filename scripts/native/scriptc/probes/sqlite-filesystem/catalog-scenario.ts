import type { VfsInstance } from "../../../../../sdk/system/files/internal/vfs-instance.ts";

function expect(condition: boolean, label: string): void {
  if (!condition) throw new Error(label);
}

export async function exerciseCatalog(create: () => VfsInstance, readOnly: boolean): Promise<void> {
  const vfs = create();
  try {
    await vfs.init();
    const roots = (await vfs.list("/")).map((entry) => entry.name);
    expect(
      roots.includes("Home") && roots.includes("Apps") && roots.includes("System"),
      "Missing real mount",
    );
    const path = "/Home/Documents/catalog-proof.txt";
    if (!readOnly) {
      await vfs.mkdir("/Home/Documents");
      await vfs.write(path, { type: "file", body: "catalog storage\u0000雪" });
    }
    expect((await vfs.readText(path)) === "catalog storage\u0000雪", "Home content changed");
    const calcPath = "/Apps/Accessories/Calc.wap";
    const calc = await vfs.stat(calcPath);
    expect(
      calc?.appId === "calc" && calc.launchable === true && calc.writable === false,
      "Real Calc catalog metadata changed",
    );
    expect((await vfs.readText(calcPath)).length > 100, "Bundled Calc body is missing");
    let rejected = false;
    try {
      await vfs.write(calcPath, { type: "file", body: "must not replace the installed source" });
    } catch (error) {
      rejected = error instanceof Error && error.message.includes("read-only");
    }
    expect(rejected, "Apps mount admitted a write");
  } finally {
    await vfs.dispose();
  }
  console.log(
    readOnly
      ? "catalog reopen: persistent Home and real read-only Calc mount passed"
      : "catalog write: Home, Apps and System composition passed",
  );
}
