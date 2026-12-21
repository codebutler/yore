// Which Bun APIs work on the iOS Simulator (not a device: the Simulator does not sandbox like iOS).
const results: string[] = [];
async function check(name: string, fn: () => Promise<string> | string) {
  try {
    results.push(
      `${name}: ok ${await Promise.race([fn(), Bun.sleep(5000).then(() => "TIMEOUT")])}`,
    );
  } catch (e) {
    results.push(`${name}: FAILED ${String(e).slice(0, 160)}`);
  }
  console.log(results.at(-1));
}
await check("Bun.spawnSync(/usr/bin/true)", () =>
  String(Bun.spawnSync(["/usr/bin/true"]).exitCode),
);
if (!process.env.BI_SKIP_WATCH)
  await check("fs.watch(tmp)", async () => {
    const { watch, writeFileSync, mkdtempSync } = await import("node:fs");
    const dir = mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/bi-`);
    return await new Promise<string>((resolve, reject) => {
      const w = watch(dir, (ev, f) => {
        w.close();
        resolve(`${ev} ${String(f)}`);
      });
      w.on("error", reject);
      setTimeout(() => {
        writeFileSync(`${dir}/x`, "1");
      }, 100);
    });
  });
await check(
  "Worker",
  () =>
    new Promise<string>((resolve) => {
      const w = new Worker(
        URL.createObjectURL(new Blob(["postMessage(6*7)"], { type: "application/javascript" })),
      );
      w.onmessage = (e) => {
        resolve(String(e.data));
        w.terminate();
      };
    }),
);
await check("Bun.serve + fetch", async () => {
  using server = Bun.serve({ port: 0, fetch: () => new Response("pong") });
  return await (await fetch(server.url)).text();
});
await check("crypto.subtle.digest", async () =>
  Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("x")))
    .toString("hex")
    .slice(0, 16),
);
await check("bun:sqlite", async () => {
  const { Database } = await import("bun:sqlite");
  const row = new Database(":memory:").query<{ n: number }, []>("select 6*7 as n").get();
  return String(row?.n);
});
await check("Intl", () => new Intl.DateTimeFormat("de-DE").format(new Date(0)));
// The point of this row: whether the interpreter runs code made from a string with the JIT off.
// oxlint-disable-next-line no-eval
await check("eval", () => String(eval("6*7")));
await check("RegExp(runtime)", () =>
  String(new RegExp(String.fromCharCode(97) + "+").exec("caaab")?.[0]),
);
await check("Bun.secrets", async () => {
  await Bun.secrets.set({ service: "bi-probe", name: "k", value: "v" });
  return String(await Bun.secrets.get({ service: "bi-probe", name: "k" }));
});
