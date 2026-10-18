# Locally uploaded media in native profile migration

When a browser upload cannot use a public Blossom server, the service worker
stores the bytes in Cache Storage under `yore-media-local-v1` and gives the
upload a same-origin `/media/<sha256>` URL. That URL may appear in Chirp posts
or the Nostr upload audit. Moving those rows without the cache loses the image
or audio they name.

From a user gesture in the browser, call `saveBrowserLocalMediaTransfer()` in
`scripts/profile/export-browser-local-media.ts`. It opens a file-backed save
picker before reading the cache and writes one bounded response at a time. It
rejects a missing response, oversized object, mismatched URL/content hash or
foreign origin. The resulting NDJSON includes the original absolute URL,
Content-Type, bytes, SHA-256 digest and a final hash chain/count. These checks
detect damage and truncation; they do not authenticate the file. The export is
**unencrypted personal media** and must be handled privately.

```sh
bun scripts/native/stage-local-media-transfer.ts /path/to/yore-local-media.ndjson /path/to/new-staging-directory
```

The native importer refuses an existing destination, writes content-addressed
files into a new mode-0700 root, verifies their bytes on disk and records the
original URLs in `local-media-import-receipt.json`. On failure it removes only
the root it created. The native asset reader serves an exact imported URL from
those verified files; unrelated URLs still use the normal remote fetch path.
This covers reading migrated local uploads. Creating new native local uploads
needs a separate native media service.

The receipt is not an activation marker. The profile coordinator must compare
its URLs with the staged Nostr upload rows, account for other Cache Storage
scopes (including downloaded package artifacts), and activate all required
sections together. Tests and browser verification use synthetic bytes; no
real user media is exported by the agent.
