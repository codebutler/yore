# pc PR-preview infrastructure (Cloudflare R2 + Worker)

PR previews are an **overlay/union filesystem** on one R2 bucket, served by a
small Worker. This fully replaces the old gh-pages `pr-preview/` system (which
committed a ~400 MB copy of the whole site per PR into a shared branch — slow
and prone to cancellation).

## How it works

```
R2 bucket  pc-previews
├── base/<path>        full copy of `main` (synced by preview-base-sync.yml)
└── pr-<N>/<path>      ONLY the files PR #N changes vs main (synced by pr-preview.yml)
```

The Worker (`src/index.js`) resolves `GET /pr-<N>/<path>` as a union mount:
try `pr-<N>/<path>`, fall back to `base/<path>`. So:

- A preview stores only its **diff** → a push uploads a handful of files in seconds.
- The big vendored blobs (linux-wasm store, soundfonts — over Cloudflare Pages'
  25 MB/file cap, which is why we use R2, not Pages) live **once** in `base/`
  and are shared by every preview.
- Deletions are expressed with a `*.cb-whiteout` marker so absence still falls
  through to base correctly.
- The Worker stamps `COOP/COEP/CORP` on every response → cross-origin isolated
  (SharedArrayBuffer / Terminal WASI), which a bare R2 URL can't do.

Production stays on GitHub Pages (`deploy.yml`); only previews moved.

## One-time provisioning

1. **Create the R2 bucket** (Cloudflare dashboard → R2): `pc-previews`.

2. **Create an R2 API token** (R2 → Manage API Tokens → *Object Read & Write*,
   scoped to `pc-previews`). Note the **Access Key ID** and **Secret Access
   Key**, and your **Account ID**.

3. **Deploy the Worker**:
   ```sh
   cd infra/preview-worker
   bunx wrangler deploy        # uses wrangler.toml; binds the bucket
   ```
   Note the deployed URL, e.g. `https://pc-previews.<your-subdomain>.workers.dev`.

4. **Add repo secrets** (Settings → Secrets and variables → Actions → Secrets):
   - `CLOUDFLARE_ACCOUNT_ID`
   - `R2_ACCESS_KEY_ID`
   - `R2_SECRET_ACCESS_KEY`

5. **Add a repo variable** (same page → Variables):
   - `PREVIEW_BASE_URL` = the Worker URL from step 3 (no trailing slash).

6. **Seed the base layer**: run the **Sync preview base layer** workflow once
   (Actions → *Sync preview base layer* → *Run workflow*), or just push to
   `main`. Until base/ exists, overlays render but unchanged assets 404.

After that, every PR gets a preview at `${PREVIEW_BASE_URL}/pr-<N>/`, updated on
each push and torn down on close.

## Cost

R2 free tier: 10 GB storage, 1M Class-A (write) ops/mo. One base copy (~400 MB)
plus thin per-PR overlays stays well inside it.
