# Inspectable signatures

Yore uses a system verifier and inspector for signed content in Surf, Buzz,
and Mail. Apps hand the original proof to the inspector; page HTML and app
labels do not supply a verification result.

## Proof format

A new proof is the flattened JWS JSON serialization from RFC 7515: exactly
`protected`, `payload`, and `signature`, each base64url without padding. The
protected header is exactly `{ "alg": "https://yore.computer/alg/bip340-secp256k1-v1", "kid": "<64 lowercase hex>" }`.
`kid` is Yore's x-only BIP-340 public key; it is not an EC JWK. The algorithm
signs the JWS signing input bytes directly with BIP-340 Schnorr on secp256k1.
It does not add a prehash. Yore does not fetch remote keys. Unknown algorithms,
extra JWS members, noncanonical encodings, and unsupported headers fail.

The decoded UTF-8 payload is a JSON object with `v: 1`, a `type`, and a
`signer` equal to the header's `kid`. Every app defines the rest of its
payload. The verifier checks the original encoded header and payload; it
never recreates signing bytes by serializing parsed JSON. Producers serialize
once and retain the proof. New Surf posts, Buzz messages, and Mail letters
mark their legacy signed envelope as requiring a proof, so removing the JWS
causes verification to fail. Existing older records remain readable.

| Type | Covered context and content |
| --- | --- |
| `yore.web.post` | signer, screen name, time, site key, path, query, all form fields |
| `yore.buzz.im` | signer, message ID, recipient key, timestamp, complete body |
| `yore.buzz.room` | signer, room, message ID, sender key, screen name, timestamp, complete body |
| `yore.mail.letter` | signer, message ID, sender and recipient keys/names, subject, body, sent time, kind |

The inspector shows a formatted, syntax-highlighted, read-only JSON view.
Formatting changes only the display: verification uses the original encoded
JWS header and payload bytes. If a proof has decodable JSON but fails
verification, the inspector still shows that payload with an invalid verdict
and an untrusted-content warning. A valid
signature proves control of the public key over those bytes. It does not
certify a screen name, a trusted timestamp, receipt, or equivalence between
arbitrary rendered web content and the proof. Apps bind the verified payload
to the selected item before offering it as that item's signature.

Surf retains its existing POST acceptance check, including the seven-day
freshness window. Historical proof inspection has no freshness window. A web
page may choose to save `Req.proof` under `proof-<Req.signature>` and link to
`/.yore/proof/<Req.signature>` with `target="_blank"`; Surf opens the proof in
the system inspector. The starter guestbook does this through a signature
icon; hovering over the icon shows the key. The host does not
publish every private form submission automatically.

Old Buzz messages and room backfill without a retained proof have no
inspectable signature, even if an older transport signature was accepted.
Mail retains its older delivery signature for peers that use the older wire
format; new messages also carry the JWS proof. Older Mail letters have no
JWS proof.
