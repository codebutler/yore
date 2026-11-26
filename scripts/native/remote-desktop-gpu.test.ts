import { required } from "../../sdk/std/testing/required.ts";
/** Native Skia client against a separately booted browser DOM host. The
 * browser is driven only through the repository-pinned agent-browser CLI. */
import { expect, test } from "bun:test";
import { $ } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  DesktopKeySample,
  DesktopPointerSample,
  RemoteDesktopDirectory as Directory,
} from "../../sdk/net/remote-desktop.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const browser = process.env.YORE_RD_BROWSER;
const clientBrowser = process.env.YORE_RD_BROWSER_CLIENT ?? browser;
const hostName = process.env.YORE_RD_HOST_NAME ?? "Host";
const skiaHost = process.env.YORE_RD_HOST_SKIA === "1";
let lastBrowserHostRequestAt = 0;
const gpu =
  library &&
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_RTC_LIBRARY &&
  process.env.YORE_NET_TEST_RELAY &&
  browser
    ? test
    : test.skip;

async function clickBrowserConsent(label: string): Promise<void> {
  if (skiaHost) {
    // Canvas mode has no DOM accessibility tree. At the fixed desktop test
    // viewport, the generic centered consent dialog puts its primary button
    // 135 px right and 30 px below center. The frame receipt below proves the
    // approval landed; this is only an agent-browser coordinate driver.
    await Bun.sleep(1200);
    const output =
      await $`bunx agent-browser --session ${required(browser, "scripts/native/remote-desktop-gpu.test.ts:33")} eval ${"({width:innerWidth,height:innerHeight})"}`.text();
    const size = JSON.parse(output) as { width: number; height: number };
    const x = Math.round(size.width / 2 + 135);
    const y = Math.round(size.height / 2 + 30);
    await $`bunx agent-browser --session ${required(browser, "scripts/native/remote-desktop-gpu.test.ts:37")} mouse move ${x} ${y}`.quiet();
    await $`bunx agent-browser --session ${required(browser, "scripts/native/remote-desktop-gpu.test.ts:38")} mouse down`.quiet();
    await $`bunx agent-browser --session ${required(browser, "scripts/native/remote-desktop-gpu.test.ts:39")} mouse up`.quiet();
    return;
  }
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline) {
    const output =
      await $`bunx agent-browser --session ${required(browser, "scripts/native/remote-desktop-gpu.test.ts:44")} snapshot -i --json`.text();
    const snapshot = JSON.parse(output) as {
      data?: { refs?: Record<string, { name?: string; role?: string }> };
    };
    const match = Object.entries(snapshot.data?.refs ?? {}).find(
      ([, ref]) => ref.role === "button" && ref.name === label,
    );
    if (match) {
      await $`bunx agent-browser --session ${required(browser, "scripts/native/remote-desktop-gpu.test.ts:52")} click ${`@${match[0]}`}`.quiet();
      return;
    }
    await Bun.sleep(250);
  }
  throw new Error(`Browser host did not show ${label}`);
}

async function browserConsentVisible(label: string): Promise<boolean> {
  const output =
    await $`bunx agent-browser --session ${required(browser, "scripts/native/remote-desktop-gpu.test.ts:61")} snapshot -i --json`.text();
  const snapshot = JSON.parse(output) as {
    data?: { refs?: Record<string, { name?: string; role?: string }> };
  };
  return Object.values(snapshot.data?.refs ?? {}).some(
    (ref) => ref.role === "button" && ref.name === label,
  );
}

async function browserValue<T>(expression: string): Promise<T> {
  const output =
    await $`bunx agent-browser --session ${required(clientBrowser, "scripts/native/remote-desktop-gpu.test.ts:71")} eval ${expression}`.text();
  return JSON.parse(output) as T;
}

async function browserHostValue<T>(expression: string): Promise<T> {
  const output =
    await $`bunx agent-browser --session ${required(browser, "scripts/native/remote-desktop-gpu.test.ts:76")} eval ${expression}`.text();
  return JSON.parse(output) as T;
}

async function nativeGuestFileCommand(
  connection: {
    pointer(sample: DesktopPointerSample): void;
    key(sample: DesktopKeySample): void;
  },
  x: number,
  y: number,
  name: string,
): Promise<void> {
  connection.pointer({ type: "down", x, y, button: 0, buttons: 1 });
  connection.pointer({ type: "up", x, y, button: 0, buttons: 0 });
  const send = (
    kind: "down" | "up",
    key: string,
    code: string,
    keyCode: number,
    shift = false,
    location = 0,
  ) => {
    connection.key({
      kind,
      key,
      code,
      keyCode,
      location,
      repeat: false,
      composing: false,
      modifiers: { ctrl: false, alt: false, shift, meta: false },
    });
  };
  for (const character of `echo hi > ${name}.txt\n`) {
    if (character === ">") send("down", "Shift", "ShiftLeft", 16, true, 1);
    const letter = /^[a-z]$/.test(character);
    const key = character === "\n" ? "Enter" : character;
    const code = letter
      ? `Key${character.toUpperCase()}`
      : character === " "
        ? "Space"
        : character === ">" || character === "."
          ? "Period"
          : "Enter";
    const keyCode = letter
      ? character.toUpperCase().charCodeAt(0)
      : character === " "
        ? 32
        : character === "\n"
          ? 13
          : 190;
    send("down", key, code, keyCode, character === ">");
    send("up", key, code, keyCode, character === ">");
    if (character === ">") send("up", "Shift", "ShiftLeft", 16, false, 1);
    await Bun.sleep(45);
  }
}

gpu(
  `native Skia receives and decodes an approved browser ${skiaHost ? "Skia" : "DOM"} desktop over YoreNet`,
  async () => {
    const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
    const { RemoteDesktopDirectory } = await import("../../sdk/net/remote-desktop.ts");
    const profile = await mkdtemp(join(tmpdir(), "yore-remote-desktop-native-"));
    const preferences = createNativeStorage(profile);
    preferences.local.set("yore.saver.disabled", "1");
    preferences.local.set("yore.welcome.disabled", "1");
    preferences.dispose();
    const desktop = await startNativeDesktop({
      library: required(library, "scripts/native/remote-desktop-gpu.test.ts:145"),
      profile,
      bootUser: "Native viewer",
      rtcLibrary: process.env.YORE_RTC_LIBRARY,
    });
    let directory: Directory | null = null;
    let connection: Awaited<ReturnType<Directory["connect"]>> | null = null;
    try {
      await desktop.ready;
      directory = await RemoteDesktopDirectory.open();
      const deadline = performance.now() + 30_000;
      let host = directory.hosts.find((entry) => entry.name === hostName);
      while (!host && performance.now() < deadline) {
        await Bun.sleep(250);
        host = directory.hosts.find((entry) => entry.name === hostName);
      }
      if (!host) throw new Error("Native viewer did not discover the browser DOM host");
      if (!skiaHost) {
        const controller = new AbortController();
        const pending = directory.connect(
          host,
          () => {},
          () => {},
          () => {},
          undefined,
          controller.signal,
        );
        const promptDeadline = performance.now() + 10_000;
        while (!(await browserConsentVisible("Allow viewing"))) {
          if (performance.now() > promptDeadline) throw new Error("Browser host did not prompt");
          await Bun.sleep(100);
        }
        controller.abort();
        {
          expect(pending).rejects.toThrow("cancelled");
          await Promise.resolve();
        }
        const closedDeadline = performance.now() + 10_000;
        while (await browserConsentVisible("Allow viewing")) {
          if (performance.now() > closedDeadline)
            throw new Error("Cancelled browser host prompt stayed open");
          await Bun.sleep(100);
        }
        // The host limits requests from one peer to one every five seconds.
        await Bun.sleep(5_100);
      }
      let frameResolve!: (frame: {
        pixels: { width: number; height: number; data: Uint8ClampedArray };
      }) => void;
      const frame = new Promise<{
        pixels: { width: number; height: number; data: Uint8ClampedArray };
      }>((resolve) => {
        frameResolve = resolve;
      });
      let closedBeforeFrame: string | null = null;
      const connecting = directory.connect(host, frameResolve, (reason) => {
        closedBeforeFrame = reason;
      });
      lastBrowserHostRequestAt = performance.now();
      await clickBrowserConsent("Allow viewing");
      connection = await connecting;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(closedBeforeFrame ?? "Native viewer did not receive a desktop frame"));
        }, 30_000);
      });
      const received = await Promise.race([frame, timeout]).finally(() => {
        if (timer) clearTimeout(timer);
      });
      expect(received.pixels.width).toBeGreaterThan(0);
      expect(received.pixels.height).toBeGreaterThan(0);
      expect(received.pixels.data.length).toBe(received.pixels.width * received.pixels.height * 4);
      expect(received.pixels.data.some((value) => value !== 0)).toBe(true);
      if (!skiaHost || process.env.YORE_RD_GUEST_INPUT === "1") {
        expect(connection.requestControl()).toBe(true);
        await clickBrowserConsent("Allow control");
        const controlDeadline = performance.now() + 10_000;
        while (!connection.control && performance.now() < controlDeadline) await Bun.sleep(50);
        expect(connection.control).toBe(true);
        if (!skiaHost) {
          const icon = await browserHostValue<{ x: number; y: number }>(
            "(()=>{const node=document.querySelector('[aria-label=Home]');const rect=node.getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()",
          );
          connection.pointer({ type: "down", x: icon.x, y: icon.y, button: 0, buttons: 1 });
          connection.pointer({ type: "up", x: icon.x, y: icon.y, button: 0, buttons: 0 });
          const selectionDeadline = performance.now() + 10_000;
          let selected = false;
          while (!selected && performance.now() < selectionDeadline) {
            selected = await browserHostValue<boolean>(
              "document.querySelector('[aria-label=Home]')?.getAttribute('aria-selected')==='true'",
            );
            if (!selected) await Bun.sleep(100);
          }
          expect(selected).toBe(true);
        }
      }
      if (process.env.YORE_RD_GUEST_INPUT === "1") {
        const fileName = Array.from({ length: 6 }, () =>
          "abcdefghijklmnopqrstuvwxyz".charAt(Math.floor(Math.random() * 26)),
        ).join("");
        const canvas = await browserHostValue<{
          left: number;
          top: number;
          width: number;
          height: number;
        }>(
          `(async()=>{
            await (await import('/sdk/system/apps.ts')).openApp('dosbox');
            const engine=await import('/apps/dosbox/engine.ts');
            for(let attempt=0;attempt<200 && !engine.getInstance();attempt++)
              await new Promise(resolve=>setTimeout(resolve,100));
            const rect=engine.getInstance()?.host.measure();
            if(!rect) throw new Error('DOSBox guest canvas did not boot');
            return rect;
          })()`,
        );
        expect(canvas.width).toBeGreaterThan(100);
        expect(canvas.height).toBeGreaterThan(100);
        await nativeGuestFileCommand(
          connection,
          canvas.left + canvas.width / 2,
          canvas.top + canvas.height / 2,
          fileName,
        );
        const path = `/Home/Library/dosbox/${fileName.toUpperCase()}.TXT`;
        const fileDeadline = performance.now() + 30_000;
        let bytes: number[] = [];
        while (performance.now() < fileDeadline) {
          bytes = await browserHostValue<number[]>(
            `(async()=>{
              const files=await import('/sdk/system/files.ts');
              if(!(await files.stat('${path}'))) return [];
              return [...new Uint8Array(await (await files.readBlob('${path}')).arrayBuffer())];
            })()`,
          );
          if (bytes.length >= 4) break;
          await Bun.sleep(100);
        }
        expect(bytes).toEqual([104, 105, 13, 10]);
      }
    } finally {
      connection?.close();
      directory?.close();
      await desktop.dispose();
      await rm(profile, { recursive: true, force: true });
    }
  },
  180_000,
);

gpu(
  `native Remote Desktop app displays a browser ${skiaHost ? "Skia" : "DOM"} host frame`,
  async () => {
    // The preceding test requests the same browser host from a native peer.
    // Its five-second anti-spam window survives closing that first session.
    const cooldown = 6_000 - (performance.now() - lastBrowserHostRequestAt);
    if (lastBrowserHostRequestAt && cooldown > 0) await Bun.sleep(cooldown);
    const { startPageJourney } = await import("./page-journey.ts");
    const journey = await startPageJourney(
      required(library, "scripts/native/remote-desktop-gpu.test.ts:305"),
      "remote-desktop-viewer-app",
    );
    try {
      await (await import("../../sdk/system/apps.ts")).openApp("porthole");
      await journey.until(
        "native Remote Desktop picker host",
        () => !!journey.find((content) => content.text === hostName)?.rect,
        30_000,
      );
      const row = required(
        required(
          journey.find((content) => content.text === hostName),
          "scripts/native/remote-desktop-gpu.test.ts:313",
        ).rect,
        "scripts/native/remote-desktop-gpu.test.ts:313",
      );
      const x = row.left + row.width / 2;
      const y = row.top + row.height / 2;
      for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, x, y);
      await clickBrowserConsent("Allow viewing");
      await journey.until(
        "native Remote Desktop viewer frame",
        () =>
          !!journey.find(
            (content) => typeof content.text === "string" && /frame \d+/.test(content.text),
          ),
        30_000,
      );
      const screenshot = journey.desktop.renderer.screenshot();
      expect([...screenshot.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      if (process.env.YORE_RD_NATIVE_SHOT)
        await Bun.write(process.env.YORE_RD_NATIVE_SHOT, screenshot);
    } finally {
      await journey.dispose();
    }
  },
  180_000,
);

gpu(
  `browser ${clientBrowser === browser ? "DOM" : "Skia"} receives an approved native Skia desktop over YoreNet`,
  async () => {
    const { createNativeStorage } = await import("./desktop.ts");
    const { startPageJourney } = await import("./page-journey.ts");
    const profile = await mkdtemp(join(tmpdir(), "yore-remote-desktop-native-host-"));
    const preferences = createNativeStorage(profile);
    preferences.local.set("yore.saver.disabled", "1");
    preferences.local.set("yore.welcome.disabled", "1");
    preferences.local.set("yore.remoteDesktop.serving", "1");
    preferences.dispose();
    await browserValue<boolean>(
      "(async()=>{(await import('/sdk/system/remote-desktop.ts')).setRemoteDesktopEnabled(false);return true})()",
    );
    const journey = await startPageJourney(
      required(library, "scripts/native/remote-desktop-gpu.test.ts:351"),
      "remote-desktop-host",
      { profile },
    );
    try {
      // This test follows a native-client boot in the same Bun process. The
      // preference property is module-owned, so activate it after this second
      // profile's storage host is bound as well as seeding its persisted value.
      (await import("../../sdk/system/remote-desktop.ts")).setRemoteDesktopEnabled(true);
      await browserValue<boolean>(
        `(async()=>{
          const {RemoteDesktopDirectory}=await import('/sdk/net/remote-desktop.ts');
          const directory=await RemoteDesktopDirectory.open();
          globalThis.__rdNativeProbe={directory,connection:null,frame:null,error:null};
          return true;
        })()`,
      );
      const discovered = performance.now() + 30_000;
      let hosts: string[] = [];
      while (performance.now() < discovered) {
        hosts = await browserValue<string[]>(
          "globalThis.__rdNativeProbe.directory.hosts.map(host=>host.name)",
        );
        if (hosts.includes("Page Test")) break;
        await Bun.sleep(250);
      }
      // startPageJourney's neutral boot identity is named Page Test.
      expect(hosts).toContain("Page Test");
      await browserValue<boolean>(
        `(async()=>{
          const probe=globalThis.__rdNativeProbe;
          const host=probe.directory.hosts.find(host=>host.name==='Page Test');
          probe.directory.connect(host,
            frame=>{probe.frame={width:frame.pixels.width,height:frame.pixels.height,nonzero:frame.pixels.data.some(byte=>byte!==0)}},
            reason=>{probe.error=reason}
          ).then(connection=>{probe.connection=connection}).catch(error=>{probe.error=String(error)});
          return true;
        })()`,
      );
      await journey.until(
        "native view consent",
        () => !!journey.find((content) => content.text === "Allow viewing")?.rect,
        30_000,
      );
      const button = required(
        required(
          journey.find((content) => content.text === "Allow viewing"),
          "scripts/native/remote-desktop-gpu.test.ts:392",
        ).rect,
        "scripts/native/remote-desktop-gpu.test.ts:392",
      );
      const x = button.left + button.width / 2;
      const y = button.top + button.height / 2;
      for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, x, y);
      const deadline = performance.now() + 30_000;
      let result: {
        frame: { width: number; height: number; nonzero: boolean } | null;
        error: string | null;
      } = {
        frame: null,
        error: null,
      };
      while (performance.now() < deadline) {
        result = await browserValue<typeof result>(
          "({frame:globalThis.__rdNativeProbe.frame,error:globalThis.__rdNativeProbe.error})",
        );
        if (result.frame || result.error) break;
        await Bun.sleep(250);
      }
      if (result.error) throw new Error(result.error);
      expect(result.frame?.width).toBeGreaterThan(0);
      expect(result.frame?.height).toBeGreaterThan(0);
      expect(result.frame?.nonzero).toBe(true);
      await journey.until(
        "browser viewer connection",
        () => browserValue<boolean>("!!globalThis.__rdNativeProbe.connection"),
        10_000,
      );
      expect(
        await browserValue<boolean>("globalThis.__rdNativeProbe.connection.requestControl()"),
      ).toBe(true);
      await journey.until(
        "native control consent",
        () => !!journey.find((content) => content.text === "Allow control")?.rect,
        10_000,
      );
      const controlButton = required(
        required(
          journey.find((content) => content.text === "Allow control"),
          "scripts/native/remote-desktop-gpu.test.ts:428",
        ).rect,
        "scripts/native/remote-desktop-gpu.test.ts:428",
      );
      const controlX = controlButton.left + controlButton.width / 2;
      const controlY = controlButton.top + controlButton.height / 2;
      for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, controlX, controlY);
      await journey.until(
        "browser viewer control grant",
        () => browserValue<boolean>("globalThis.__rdNativeProbe.connection?.control === true"),
        10_000,
      );
      const home = journey.find((content) => content.text === "Home")?.rect;
      expect(home).toBeDefined();
      const homeX =
        required(home, "scripts/native/remote-desktop-gpu.test.ts:439").left +
        required(home, "scripts/native/remote-desktop-gpu.test.ts:439").width / 2;
      const homeY =
        required(home, "scripts/native/remote-desktop-gpu.test.ts:440").top +
        required(home, "scripts/native/remote-desktop-gpu.test.ts:440").height / 2;
      const existingTrees = journey.trees().length;
      await browserValue<boolean>(
        `(()=>{const connection=globalThis.__rdNativeProbe.connection;
          for(let click=0;click<2;click++){
            connection.pointer({type:'down',x:${String(homeX)},y:${String(homeY)},button:0,buttons:1});
            connection.pointer({type:'up',x:${String(homeX)},y:${String(homeY)},button:0,buttons:0});
          }
          return true})()`,
      );
      await journey.until(
        "remote Home launch",
        () => journey.trees().length > existingTrees,
        10_000,
      );
      if (process.env.YORE_RD_GUEST_INPUT === "1") {
        await (await import("../../sdk/system/apps.ts")).openApp("dosbox");
        const guestCanvas = () =>
          journey.find(
            (content) =>
              (content.canvasSurface as { profile?: string } | undefined)?.profile === "worker",
          )?.rect;
        await journey.until("native DOSBox guest canvas", () => !!guestCanvas(), 20_000);
        await Bun.sleep(8_000);
        const canvas = guestCanvas();
        if (!canvas || canvas.width < 100 || canvas.height < 100)
          throw new Error("Native DOSBox did not expose a usable guest canvas");
        const guestX = canvas.left + canvas.width / 2;
        const guestY = canvas.top + canvas.height / 2;
        await browserValue<boolean>(
          `(async()=>{
            const connection=globalThis.__rdNativeProbe.connection;
            connection.pointer({type:'down',x:${String(guestX)},y:${String(guestY)},button:0,buttons:1});
            connection.pointer({type:'up',x:${String(guestX)},y:${String(guestY)},button:0,buttons:0});
            const mods=shift=>({ctrl:false,alt:false,shift,meta:false});
            const send=(kind,key,code,keyCode,shift=false,location=0)=>connection.key({
              kind,key,code,keyCode,location,repeat:false,composing:false,modifiers:mods(shift)
            });
            for(const character of 'echo hi > a.txt\\n'){
              if(character==='>') send('down','Shift','ShiftLeft',16,true,1);
              const letter=/^[a-z]$/.test(character);
              const key=character==='\\n'?'Enter':character;
              const code=letter?'Key'+character.toUpperCase():
                character===' '?'Space':character==='>'||character==='.'?'Period':'Enter';
              const keyCode=letter?character.toUpperCase().charCodeAt(0):
                character===' '?32:character==='\\n'?13:190;
              send('down',key,code,keyCode,character==='>');
              send('up',key,code,keyCode,character==='>');
              if(character==='>') send('up','Shift','ShiftLeft',16,false,1);
              await new Promise(resolve=>setTimeout(resolve,45));
            }
            return true;
          })()`,
        );
        const path = "/Home/Library/dosbox/A.TXT";
        let bytes: number[] = [];
        await journey.until(
          "browser-controlled native DOSBox file contents",
          async () => {
            if (!(await journey.files.stat(path))) return false;
            bytes = [...new Uint8Array(await (await journey.files.readBlob(path)).arrayBuffer())];
            return bytes.length >= 4;
          },
          30_000,
        );
        expect(bytes).toEqual([104, 105, 13, 10]);
      }
    } finally {
      await browserValue<boolean>(
        `(async()=>{
          const probe=globalThis.__rdNativeProbe;
          probe?.connection?.close();
          probe?.directory?.close();
          delete globalThis.__rdNativeProbe;
          if (${String(clientBrowser === browser)})
            (await import('/sdk/system/remote-desktop.ts')).setRemoteDesktopEnabled(true);
          return true;
        })()`,
      ).catch(() => {});
      await journey.dispose();
      await rm(profile, { recursive: true, force: true });
    }
  },
  180_000,
);
