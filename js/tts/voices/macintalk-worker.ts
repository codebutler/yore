// MacinTalk 3 engine worker — runs the 68k emulator OFF the main thread so
// synthesis (~0.5s of compute per second of audio) never janks the desktop.
// Module worker: owns the wasm instance, seeds MEMFS from vendor/macintalk/
// itself (same-origin fetches work here), applies voices, renders PCM.
//
// Protocol (postMessage):
//   in : { id, voice, text }               — synthesize `text` with `voice`
//   out: { id, pcm: ArrayBuffer, rate }    — Float32 PCM (transferred)
//        { id, error: string }             — failure (engine stays alive)

import createMacinTalk from "../../../vendor/macintalk/macintalk.mjs";

const VENDOR = new URL("../../../vendor/macintalk/", import.meta.url);

let modulePromise: Promise<any> = (null as Promise<any> | null);
let voicesPromise: Promise<any> = (null as Promise<any> | null);
let currentVoice = "";

function loadVoicesJson() {
  if (!voicesPromise) {
    voicesPromise = fetch(new URL("voices/voices.json", VENDOR)).then((r) => {
      if (!r.ok) throw new Error(`voices.json ${r.status}`);
      return r.json();
    });
  }
  return voicesPromise;
}

async function fetchInto(m: { FS: { writeFile: (arg0: any, arg1: Uint8Array<ArrayBuffer>) => void; }; }, url: URL | RequestInfo, memfsPath: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  m.FS.writeFile(memfsPath, new Uint8Array(await r.arrayBuffer()));
}

function loadModule() {
  if (!modulePromise) {
    modulePromise = (async () => {
      const m = await createMacinTalk({
        locateFile: (p: string | URL) => (p.endsWith(".wasm") ? new URL(p, VENDOR).href : p),
        print: () => {}, // the harness narrates every Toolbox trap; drop it
        printErr: (t: any) => console.warn("[macintalk]", t),
      });
      // Seed MEMFS with the engine resources: the manifest is the
      // authoritative file list (TYPE\tID\tres/<file> rows).
      const manifest = await (await fetch(new URL("res/manifest_mt3.txt", VENDOR))).text();
      m.FS.mkdir("/res");
      m.FS.writeFile("/res/manifest_mt3.txt", new TextEncoder().encode(manifest));
      const files = [
        ...new Set(
          manifest
            .split("\n")
            .map((l) => l.split("\t")[2])
            .filter(Boolean),
        ),
      ];
      await Promise.all(files.map((f) => fetchInto(m, new URL(f, VENDOR), "/" + f)));
      const boot = m.cwrap("mt_boot", "number", []);
      if (boot() !== 0) throw new Error("MacinTalk boot failed");
      m.FS.mkdir("/voices");
      return m;
    })();
  }
  return modulePromise;
}

async function applyVoice(m: { cwrap: (arg0: string, arg1: string, arg2: string[]) => any; }, want: string) {
  if (currentVoice === want) return;
  const { voices } = await loadVoicesJson();
  const v = voices.find((x: { id: any; }) => x.id === want) || voices[0];
  const ttvd = `/voices/${v.id}.ttvd`;
  await fetchInto(m, new URL(v.ttvd, VENDOR), ttvd);
  let ttvw = "";
  if (v.ttvw) {
    ttvw = `/voices/${v.id}.ttvw`;
    await fetchInto(m, new URL(v.ttvw, VENDOR), ttvw);
  }
  const useVoice = m.cwrap("mt_use_voice", "number", ["string", "string"]);
  if (useVoice(ttvd.slice(1), ttvw.slice(1)) !== 0) throw new Error(`UseVoice ${v.id} failed`);
  currentVoice = v.id;
}

// checkJs types `self` as Window; this is a WorkerGlobalScope.
const scope = (self as any);

scope.onmessage = async (e) => {
  const { id, voice, text } = e.data;
  try {
    const m = await loadModule();
    await applyVoice(m, voice || "fred");
    const speak = m.cwrap("mt_speak", "number", ["string"]);
    const n = speak(text);
    if (n <= 0) throw new Error(`mt_speak ${n}`);
    const ptr = m.ccall("mt_pcm", "number", [], []);
    const rate = m.ccall("mt_rate", "number", [], []) || 22254;
    // Copy out of the wasm heap (later calls reuse the buffer) and convert
    // unsigned 8-bit → Float32; transfer the buffer to the main thread.
    const u8 = m.HEAPU8.subarray(ptr, ptr + n);
    const pcm = new Float32Array(n);
    for (let i = 0; i < n; i++) pcm[i] = (u8[i] - 128) / 128;
    scope.postMessage({ id, pcm: pcm.buffer, rate }, [pcm.buffer]);
  } catch (err) {
    scope.postMessage({ id, error: String(err) });
  }
};
