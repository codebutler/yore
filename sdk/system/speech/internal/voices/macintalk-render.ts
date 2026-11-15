// MacinTalk processor, called only inside the shared synthesis worker.
// Owns the WASM instance and its resources for that voice's worker lifetime.

import createMacinTalk from "../../../../../vendor/macintalk/macintalk.mjs";

const VENDOR = new URL("../../../../../vendor/macintalk/", import.meta.url);

interface MacinTalkModule {
  FS: {
    mkdir: (path: string) => void;
    writeFile: (path: string, data: Uint8Array<ArrayBuffer>) => void;
  };
  cwrap: (name: string, returnType: string, argTypes: string[]) => (...args: unknown[]) => number;
  ccall: (name: string, returnType: string, argTypes: unknown[], args: unknown[]) => number;
  HEAPU8: Uint8Array;
}

// Shape of vendor/macintalk's voices/voices.json manifest — the subset this
// file reads (applyVoice picks a voice by id and fetches its resources).
interface MacinTalkVoiceEntry {
  id: string;
  ttvd: string;
  ttvw?: string;
}
interface MacinTalkVoicesJson {
  voices: MacinTalkVoiceEntry[];
}

let modulePromise: Promise<MacinTalkModule> | null = null;
let voicesPromise: Promise<MacinTalkVoicesJson> | null = null;
let currentVoice = "";

function loadVoicesJson(): Promise<MacinTalkVoicesJson> {
  if (!voicesPromise) {
    voicesPromise = fetch(new URL("voices/voices.json", VENDOR)).then((r) => {
      if (!r.ok) throw new Error(`voices.json ${String(r.status)}`);
      return r.json() as Promise<MacinTalkVoicesJson>;
    });
  }
  return voicesPromise;
}

async function fetchInto(m: MacinTalkModule, url: URL, memfsPath: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${String(url)} ${String(r.status)}`);
  m.FS.writeFile(memfsPath, new Uint8Array(await r.arrayBuffer()));
}

function loadModule() {
  if (!modulePromise) {
    modulePromise = (async () => {
      const response = await fetch(new URL("macintalk.wasm", VENDOR));
      if (!response.ok) throw new Error(`MacinTalk wasm: ${String(response.status)}`);
      const m = (await createMacinTalk({
        wasmBinary: new Uint8Array(await response.arrayBuffer()),
        locateFile: (p: string) => (p.endsWith(".wasm") ? new URL(p, VENDOR).href : p),
        print: () => {}, // the harness narrates every Toolbox trap; drop it
        printErr: (t: unknown) => {
          console.warn("[macintalk]", t);
        },
      })) as MacinTalkModule;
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
            .filter((path): path is string => Boolean(path)),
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

async function applyVoice(m: MacinTalkModule, want: string) {
  if (currentVoice === want) return;
  const { voices } = await loadVoicesJson();
  const v = voices.find((x) => x.id === want) || voices[0];
  if (!v) throw new Error("MacinTalk voice manifest is empty");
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

export async function renderMacinTalk(voice: string, text: string) {
  const m = await loadModule();
  await applyVoice(m, voice);
  const speak = m.cwrap("mt_speak", "number", ["string"]);
  const n = speak(text);
  if (n <= 0) throw new Error(`mt_speak ${String(n)}`);
  const ptr = m.ccall("mt_pcm", "number", [], []);
  const sampleRate = m.ccall("mt_rate", "number", [], []) || 22254;
  const u8 = m.HEAPU8.subarray(ptr, ptr + n);
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const sample = u8[i];
    if (sample === undefined) throw new RangeError("MacinTalk PCM buffer ended unexpectedly");
    pcm[i] = (sample - 128) / 128;
  }
  return { pcm, sampleRate };
}
