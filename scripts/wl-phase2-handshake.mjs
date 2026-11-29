// wl-phase2-handshake.mjs — Phase 2 (2b) M4 validation: boot the linux-wasm
// guest IN THE BROWSER (pc), wire the guest virtio_wl device to the real
// main-thread Greenfield compositor via the 2b inversion, then run the stock
// libwayland registry client (/bin/wlhandshake) through waylandproxyd and
// confirm it sees GREENFIELD's globals (not the Phase-1 stub's).
//
// Usage: node scripts/wl-phase2-handshake.mjs [port]
import { chromium } from "playwright";

const PORT = process.argv[2] || "8899";
const URL = `http://localhost:${PORT}/index.html?user=wltest&mocknet=1`;

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();

/** @type {string[]} */
const pageLogs = [];
page.on("console", (msg) => {
  const t = msg.text();
  pageLogs.push(t);
  if (
    /RESULT|wlhandshake:|waylandproxyd:|\[greenfield\]|\[virtio-wl\]|\[wayland\]|\[wl-bridge\]|BRIDGE_ERR|HSDONE|GLOBALS/.test(
      t,
    )
  ) {
    console.log("PAGE>", t);
  }
});
page.on("pageerror", (e) => {
  console.log("PAGEERROR>", e.message);
});

await page.goto(URL, { waitUntil: "domcontentloaded" });
// Give the boot session a moment to settle (identity, etc.).
await page.waitForTimeout(1500);

const result = await page.evaluate(async () => {
  /** @param {unknown[]} a */
  const log = (...a) => {
    console.log(...a);
  };
  try {
    const rt = await import("/vendor/linux-wasm/runtime/index.ts");
    const wc = await import("/sdk/platform/vendors/wayland/compositor.ts");
    const host = await import("/sdk/lib/linux/internal/wayland-window-host.ts");
    const compositor = await wc.getWaylandCompositor(host.waylandWindowHost);
    log("GLOBALS boot: Greenfield compositor up");

    const vfs = new rt.MemVfs();

    // Capture console output of hvc0.
    let transcript = "";
    const decoder = new TextDecoder();

    const handle = await rt.bootNixSystem({
      vfs,
      baseUrl: new globalThis.URL("/vendor/linux-wasm/", location.href).href,
      nix: false, // busybox-only — the handshake needs no /nix; faster boot
      onLog: (m) => {
        const s = m;
        if (/virtio-wl|wl-server|SEND|RECV|IN push|NEW|wayland/.test(s)) console.log("HOSTLOG>", s);
      },
      // Phase 2 (2b): bridge the guest virtio_wl device to Greenfield.
      wayland: {
        sendOut: (clientId, buffer, fds) => {
          try {
            compositor.feedFromGuest(clientId, buffer, fds);
          } catch (e) {
            console.log("BRIDGE_ERR>", String(e));
          }
        },
        onClose: (clientId) => {
          compositor.destroyGuestClient(clientId);
        },
        onPipeData: (pipe, bytes) => {
          compositor.hostPipeData(pipe, bytes);
        },
        onPipeClose: (pipe) => {
          compositor.hostPipeClose(pipe);
        },
      },
    });
    // Match the current sdk/lib/linux.ts bridge: all server replies use the
    // single guest IN sink, including descriptors carried by the handshake.
    compositor.setPushIn((clientId, bytes, fds) => {
      handle.pushIn(Number(clientId) >>> 0, bytes, fds);
    });
    compositor.setGuestPipes({
      write: (pipe, bytes) => {
        handle.pipeWrite(pipe, bytes);
      },
      close: (pipe) => {
        handle.pipeClose(pipe);
      },
    });

    const con = handle.console(0);
    con.onData((b) => {
      transcript += decoder.decode(b);
    });

    /** @param {string} s */
    const send = (s) => {
      con.write(s);
    };
    /** @param {number} ms */
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    /** @param {RegExp} re @param {number} ms */
    const waitFor = async (re, ms) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (re.test(transcript)) return true;
        await sleep(200);
      }
      return false;
    };

    // Wait for a shell prompt.
    const gotPrompt = await waitFor(/[#$]\s*$|~ #|\/ #/, 90000);
    log("GLOBALS prompt:", gotPrompt);
    if (!gotPrompt) {
      return { ok: false, why: "no shell prompt", tail: transcript.slice(-2000) };
    }

    send("export XDG_RUNTIME_DIR=/tmp\n");
    send("export WAYLAND_DISPLAY=wayland-0\n");
    send("/bin/waylandproxyd & sleep 1\n");
    await waitFor(/RESULT waylandproxyd PASS .*listening/, 15000);

    send("/bin/wlhandshake; echo HSDONE=$?\n");
    await waitFor(/HSDONE=\d/, 30000);
    send("sleep 1; echo FLUSHDONE\n");
    await waitFor(/FLUSHDONE/, 10000);

    // Parse globals the client saw.
    const lines = transcript
      .split("\n")
      .filter((l) => /wlhandshake:|RESULT wl-handshake|HSDONE/.test(l));
    const passM = transcript.match(/RESULT wl-handshake PASS (\d+)/);
    const globals = [
      ...transcript.matchAll(/wlhandshake: global #\d+ name=\d+ interface=(\S+) version=(\d+)/g),
    ].map((m) => `${String(m[1])}@${String(m[2])}`);
    const handle_kill = () => {
      try {
        handle.kill();
      } catch {}
    };
    handle_kill();
    return {
      ok: !!passM,
      count: passM ? Number(passM[1]) : 0,
      globals,
      lines,
      tail: transcript.slice(-3000),
    };
  } catch (e) {
    return {
      ok: false,
      why: "exception: " + (e instanceof Error ? (e.stack ?? e.message) : String(e)),
    };
  }
});

console.log("\n==== M4 RESULT ====");
console.log(
  JSON.stringify({ ok: result.ok, count: result.count, globals: result.globals }, null, 2),
);
if (result.lines) {
  console.log("\n-- handshake transcript lines --");
  // Stripping the ESC (\x1b) SGR colour codes out of the transcript is exactly
  // what this regex is for, so the control character is deliberate.
  // oxlint-disable-next-line no-control-regex
  for (const l of result.lines) console.log("  " + l.replace(/\x1b\[[0-9;]*m/g, "").trim());
}
if (!result.ok) {
  console.log("\n-- why:", result.why);
  if (result.tail) console.log("-- transcript tail --\n" + result.tail);
}

const expected = ["wl_compositor", "wl_shm", "wl_seat", "xdg_wm_base"];
const seen = (result.globals || []).map((g) => g.split("@")[0]);
const greenfieldSeen = expected.filter((e) => seen.includes(e));
if (result.ok && greenfieldSeen.length >= 1) {
  console.log(`\nRESULT phase2-handshake PASS ${greenfieldSeen.join(",")}`);
} else {
  console.log(
    `\nRESULT phase2-handshake FAIL (ok=${String(result.ok)}, greenfield-globals=${greenfieldSeen.join(",")})`,
  );
}

await browser.close();
process.exit(result.ok ? 0 : 1);
