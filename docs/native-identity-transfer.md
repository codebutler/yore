# Encrypted identity section for native profile migration

The browser identity is the desktop's Nostr private key plus its display name,
profile, script permissions and neighbor sharing settings. Losing it changes
the user's YoreNet identity. This section of #1264 carries those values to a
new native staging root. It does **not** activate a profile or include the
filesystem, preferences, service databases, host grants or engine journals.

`sealIdentityTransfer()` encrypts a validated record with AES-256-GCM. Its key
comes from PBKDF2-HMAC-SHA256 with a random 16-byte salt and 600,000 iterations;
each export has a fresh random 12-byte IV. The schema and purpose are bound as
authenticated data. The outer JSON contains only the salt, IV, KDF parameters
and ciphertext. Import fixes an old neighbor record's separate public key to
the validated system identity's public key. A mismatched private/public key,
unknown value shape, wrong passphrase or changed ciphertext is rejected before
any native identity is written. The 600,000-iteration setting follows
[OWASP's PBKDF2-HMAC-SHA256 guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html);
the 96-bit IV follows the [Web Crypto AES-GCM guidance](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams).

Use a **unique, long passphrase**. The format permits offline guessing of a
weak passphrase. The passphrase belongs in a user-facing secure entry field,
not a shell argument, URL, console command or log. Losing it makes the export
unreadable. The browser helper `saveBrowserIdentityTransfer(passphrase)` in
`scripts/profile/export-browser-identity.ts` must be called directly from a
user gesture after the module loads: it opens a file-backed save picker before
reading the browser identity and writes only ciphertext. A browser without
that picker refuses instead of downloading plaintext.

`stageIdentityTransfer(sourceFile, passphrase, newDirectory)` in
`scripts/native/stage-identity-transfer.ts` authenticates before creating a
new mode-0700 directory, writes the native identity SQLite store, reads it
back, and writes an `identity-import-receipt.json` with the encrypted file's
digest and public key. It refuses an existing destination and removes only a
directory it created if staging fails. The API deliberately has no CLI that
accepts the passphrase in process arguments. A future profile-migration UI
will supply it privately and combine this receipt with the other sections
before atomic activation.

Tests use generated throwaway keys. No real browser identity or transfer file
is copied into the repository or an agent scratch directory.
