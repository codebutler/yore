import { chromium } from "playwright";

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage();
await page.goto("http://localhost:8000/?user=Probe2&mocknet=1", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 60000,
});
await page.evaluate(() => {
  localStorage.setItem("yore.tips.disabled", "1");
  // Keep WAN off for the first probe — match the headless unit-test stack shape.
  localStorage.setItem(
    "yore.vnet.wan",
    JSON.stringify({ enabled: false, provider: "wisp-cloudflare" }),
  );
  localStorage.setItem("yore.shellServer.serving", "0");
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 60000,
});
await page.waitForTimeout(2500);

/** @template T @param {string} label @param {()=>Promise<T>} fn */
async function probe(label, fn) {
  const r = await page.evaluate(fn);
  console.log(label, JSON.stringify(r));
  return r;
}

await probe("fresh-service-no-wan", async () => {
  const vnet = await import("/sdk/system/vnet.ts");
  const sockets = {
    // The stack itself: these probes test it, below the program-facing Socket.
    ...(await import("/sdk/system/vnet.ts")),
    ...(await import("/sdk/system/vnet/internal/services.ts")),
  };
  if (vnet.isEnabled()) await vnet.disable({ persist: false });
  await vnet.enable({ persist: false });
  const port = 17924;
  const banner = new TextEncoder().encode("probe-ok");
  const handle = sockets.registerService({
    port,
    service: "program",
    label: "probe",
    onConnection(conn) {
      const w = conn.writable.getWriter();
      void w.write(banner).finally(() => {
        w.releaseLock();
      });
    },
  });
  await new Promise((r) => setTimeout(r, 100));
  const t0 = Date.now();
  try {
    const sock = await Promise.race([
      sockets.hostConnect("10.0.2.1", port, "program"),
      new Promise(
        /** @param {(value:never)=>void} _ */ (_, rej) =>
          setTimeout(() => {
            rej(new Error("timeout"));
          }, 5000),
      ),
    ]);
    const bytes = await new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        reject(new Error("no data"));
      }, 3000);
      sock.onData = (b) => {
        clearTimeout(t);
        resolve([...b]);
      };
      sock.onClose = () => {
        clearTimeout(t);
        reject(new Error("closed"));
      };
    });
    sock.close();
    handle.unregister();
    return { ok: true, ms: Date.now() - t0, bytes };
  } catch (e) {
    handle.unregister();
    return { ok: false, ms: Date.now() - t0, err: String(e instanceof Error ? e.message : e) };
  }
});

await probe("ctl-1024-no-wan", async () => {
  const sockets = {
    // The stack itself: these probes test it, below the program-facing Socket.
    ...(await import("/sdk/system/vnet.ts")),
    ...(await import("/sdk/system/vnet/internal/services.ts")),
  };
  const t0 = Date.now();
  try {
    const sock = await Promise.race([
      sockets.hostConnect("10.0.2.1", 1024, "guest"),
      new Promise(
        /** @param {(value:never)=>void} _ */ (_, rej) =>
          setTimeout(() => {
            rej(new Error("timeout"));
          }, 5000),
      ),
    ]);
    // Send CLIPGET
    sock.send(new TextEncoder().encode("CLIPGET 0\n"));
    const bytes = await new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        reject(new Error("no data"));
      }, 3000);
      sock.onData = (b) => {
        clearTimeout(t);
        resolve(new TextDecoder().decode(b).slice(0, 40));
      };
      sock.onClose = () => {
        clearTimeout(t);
        reject(new Error("closed"));
      };
    });
    sock.close();
    return { ok: true, ms: Date.now() - t0, bytes };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, err: String(e instanceof Error ? e.message : e) };
  }
});

await probe("telnet-with-serving", async () => {
  const shell = await import("/sdk/system/shell-server.ts");
  const services = await import("/sdk/system/vnet/internal/services.ts");
  const sockets = {
    // The stack itself: these probes test it, below the program-facing Socket.
    ...(await import("/sdk/system/vnet.ts")),
    ...(await import("/sdk/system/vnet/internal/services.ts")),
  };
  shell.setServingEnabled(true);
  await new Promise((r) => setTimeout(r, 300));
  const list = services.listServices().filter((s) => s.port === 23 || s.port === 22);
  const t0 = Date.now();
  try {
    const sock = await Promise.race([
      sockets.hostConnect("10.0.2.1", 23, "terminal"),
      new Promise(
        /** @param {(value:never)=>void} _ */ (_, rej) =>
          setTimeout(() => {
            rej(new Error("timeout"));
          }, 5000),
      ),
    ]);
    const bytes = await new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        reject(new Error("no data"));
      }, 3000);
      sock.onData = (b) => {
        clearTimeout(t);
        resolve([...b].slice(0, 12));
      };
      sock.onClose = () => {
        clearTimeout(t);
        reject(new Error("closed"));
      };
    });
    sock.close();
    return { ok: true, ms: Date.now() - t0, bytes, list };
  } catch (e) {
    return {
      ok: false,
      ms: Date.now() - t0,
      err: String(e instanceof Error ? e.message : e),
      list,
    };
  }
});

await browser.close();
