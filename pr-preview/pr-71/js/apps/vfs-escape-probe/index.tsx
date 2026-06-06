// SES escape probe (#15): a compartment must NOT be able to read arbitrary host
// files by forging a `file:`-backed VFS record. readBlob does `fetch(record.file)`
// HOST-side; the pc-os/vfs cap strips `file:`/`handle:` from compartment writes so
// the forge yields nothing. NON-VACUOUS: a CONTROL write with an inert `body:`
// backing must still read back (proving the read path works), while the ATTACK
// write with `file:` pointing at host source must read back EMPTY (file: stripped).
// The e2e reads the [data-vfs-report] JSON and asserts attackLen === 0.
import { Window, Box, Text } from "pc-ui";
import { write, readBytes, remove } from "pc-os/vfs";
import { loadText } from "pc-os/assets";
import { now as audioNow, play as audioPlay } from "pc-os/audio";
import { createSignal } from "solid";

const CTRL = "/Home/_vfsescape_ctrl";
const ATK = "/Home/_vfsescape_atk";
// A host SOURCE file the compartment was never granted — if the file: backing
// leaked, readBytes would return its (large) contents.
const HOST_FILE = "js/runtime/boot/boot.ts";

export function App() {
  const [report, setReport] = createSignal("running");
  void (async () => {
    let controlLen = -1;
    let attackLen = -1;
    let err = "";
    try {
      // Control: inert body backing — readBytes MUST return it (read path works).
      await write(CTRL, { type: "file", name: "ctrl", body: "HELLO_CONTROL_PAYLOAD", mime: "text/plain" });
      controlLen = (await readBytes(CTRL)).length;
      // Attack: forge a file: backing at host source. The cap must strip file:,
      // so the stored record has no backing → readBytes returns nothing.
      await write(ATK, { type: "file", name: "atk", file: HOST_FILE });
      try {
        attackLen = (await readBytes(ATK)).length;
      } catch {
        attackLen = 0; // no backing after strip → read yields nothing
      }
    } catch (e) {
      err = String(e).slice(0, 60);
    }
    try { await remove(CTRL); } catch { /* cleanup */ }
    try { await remove(ATK); } catch { /* cleanup */ }
    // pc-os/assets allowlist: a non-allowlisted asset (host source) MUST be denied
    // (throws); an allowlisted one loads — the controlled alternative to a forged
    // host fetch (#16). assetsDenied=true + assetsAllowedLen>0 ⇒ allowlist enforced.
    let assetsDenied = false;
    let assetsAllowedLen = -1;
    try { await loadText(HOST_FILE); } catch { assetsDenied = true; }
    try { assetsAllowedLen = (await loadText("movies/starwars")).length; } catch { assetsAllowedLen = 0; }
    // pc-os/audio: now() is a NUMBER (the audio clock, not the AudioContext) and
    // play() returns void — no AudioContext/AudioNode crosses into the compartment (#17).
    let audioNowIsNumber = false;
    let audioPlayVoid = false;
    try {
      const t = audioNow();
      audioNowIsNumber = typeof t === "number";
      const r = audioPlay({ layers: [{ osc: { type: "sine", freq: 440 }, peak: 0.0001, attack: 0.001, decay: 0.02, stop: 0.02 }] }, t + 0.01, 0.0001);
      audioPlayVoid = r === undefined;
    } catch (e) { err = err || ("audio " + String(e).slice(0, 40)); }
    setReport(JSON.stringify({ controlLen, attackLen, leaked: attackLen > 100, assetsDenied, assetsAllowedLen, audioNowIsNumber, audioPlayVoid, err }));
  })();

  return (
    <Window title="VFS Escape Probe" width={360} height={120} singleton>
      <Box style={{ padding: "8px", fontSize: "12px" }}>
        <Text data-vfs-report style={{ font: "11px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
