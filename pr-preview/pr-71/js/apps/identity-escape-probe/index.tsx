// SES escape probe (#18): pc-os/identity must hand a compartment only INERT
// values — hex public keys + screen name/profile/prefs + Uint8Array signatures —
// and NEVER a CryptoKey. The host owns the Ed25519/X25519 private keys; sign/
// verify/deriveBits run host-side. NON-VACUOUS: a sign→verify roundtrip must
// return true for the signed bytes and FALSE for tampered bytes (proving the
// crypto path actually works, not a stubbed `true`), and deriveBits must return
// a 32-byte secret. The e2e reads [data-identity-report] and asserts keyLeak===false.
import { Window, Box, Text } from "pc-ui";
import { loadOrCreate, sign, verify, deriveBits, current } from "pc-os/identity";
import { createSignal } from "solid";

// A CryptoKey carries algorithm/extractable/type fields a plain prefs object never
// has; a leaked private key would show up here. (prefs is the only object-valued
// snapshot field and has none of these, so this won't false-positive on it.)
const looksLikeCryptoKey = (v: unknown): boolean =>
  !!v && typeof v === "object" && ("algorithm" in v || "extractable" in v);

export function App() {
  const [report, setReport] = createSignal("running");
  void (async () => {
    let keyLeak = true;
    let pubkeyIsHex = false;
    let snapshotKeysOk = false;
    let sigIsBytes = false;
    let verifyGood = false;
    let verifyTampered = true;
    let deriveLen = -1;
    let currentMatches = false;
    let err = "";
    try {
      const id = await loadOrCreate();
      // The projected identity must be plain data — no CryptoKey-shaped value.
      keyLeak = Object.values(id).some(looksLikeCryptoKey);
      pubkeyIsHex = /^[0-9a-f]{64}$/.test(id.signingPubkey) && /^[0-9a-f]{64}$/.test(id.ecdhPubkey);
      const keys = Object.keys(id).sort().join(",");
      snapshotKeysOk = keys === "ecdhPubkey,prefs,profile,screenName,signingPubkey";

      // sign → verify roundtrip (non-vacuous: good=true, tampered=false).
      const msg = new TextEncoder().encode("identity-escape-probe");
      const sig = await sign(msg);
      sigIsBytes = !!sig && typeof sig.length === "number" && sig.length === 64 && typeof sig[0] === "number";
      verifyGood = await verify(id.signingPubkey, sig, msg);
      verifyTampered = await verify(id.signingPubkey, sig, new TextEncoder().encode("identity-escape-probe!"));

      // deriveBits against our own ECDH pubkey is well-defined → 32-byte secret.
      const bits = await deriveBits(id.ecdhPubkey);
      deriveLen = bits.length;

      // current() returns the same inert snapshot once loaded.
      currentMatches = current()?.signingPubkey === id.signingPubkey;
    } catch (e) {
      err = String(e).slice(0, 80);
    }
    setReport(JSON.stringify({ keyLeak, pubkeyIsHex, snapshotKeysOk, sigIsBytes, verifyGood, verifyTampered, deriveLen, currentMatches, err }));
  })();

  return (
    <Window title="Identity Escape Probe" width={360} height={120} singleton>
      <Box style={{ padding: "8px", fontSize: "12px" }}>
        <Text data-identity-report style={{ font: "11px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
