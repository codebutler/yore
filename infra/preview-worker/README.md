# pc preview + package infrastructure (Cloudflare R2 + Worker)

One small Worker fronts **two R2 buckets** — PR previews (an overlay/union
filesystem) and disc packages (heavy on-demand `.iso` content). The preview half
replaces the old gh-pages `pr-preview/` system (which committed a ~400 MB copy of
the whole site per PR into a shared branch — slow and prone to cancellation).

## The two buckets

```
R2 bucket  pc-previews            (binding: PREVIEWS)  ~0.5 GB, thousands of small files
├── base/<path>        full copy of `main` (synced by preview-base-sync.yml)
└── pr-<N>/<path>      ONLY the files PR #N changes vs main (synced by pr-preview.yml)

R2 bucket  pc-packages            (binding: PACKAGES)  ~12 GB, a few big ISOs
├── <id>/<version>.iso            disc image, immutable, versioned (flattened — no packages/ prefix)
├── <id>/latest.json              channel pointer (mutable, served no-cache)
└── linux/<v>/nix-cache/*.nix     tiny linux nix index files (nars/narinfos proxy Cachix, not R2)
```

Routing in `src/index.js` (the Worker host is `pc-previews.<sub>.workers.dev`
for BOTH — only the backing bucket differs per route):

- `/base/*`, `/pr-<N>/*` → `PREVIEWS` (union mount, see below)
- `/packages/<id>/<version>.iso` → `PACKAGES` key `<id>/<version>.iso`
- `/cachix/<v>/{pkgs,paths}.nix` → `PACKAGES` key `linux/<v>/nix-cache/…`;
  everything else under `/cachix/*` proxies `nix-wasm.cachix.org`

Disc packages are documented in full at `.claude/rules/disc-packages.md`.

## How previews work

The Worker resolves `GET /pr-<N>/<path>` as a union mount:
try `pr-<N>/<path>`, fall back to `base/<path>`. So:

- A preview stores only its **diff** → a push uploads a handful of files in seconds.
- The big vendored blobs (linux-wasm store, soundfonts — over Cloudflare Pages'
  25 MB/file cap, which is why we use R2, not Pages) live **once** in `base/`
  and are shared by every preview.
- Deletions are expressed with a `*.yore-whiteout` marker so absence still falls
  through to base correctly.
- The Worker stamps `COOP/COEP/CORP` on every response → cross-origin isolated
  (SharedArrayBuffer / Terminal WASI), which a bare R2 URL can't do.

The production Worker uses a separate hostname and release workflow. See [production hosting](../production/README.md).

## One-time provisioning

1. **Create the R2 buckets** (Cloudflare dashboard → R2): `pc-previews` (site
   previews) and `pc-packages` (disc images).

2. **Create an R2 API token** (R2 → Manage API Tokens → *Object Read & Write*,
   scoped to both `pc-previews` and `pc-packages`). Note the **Access Key ID**
   and **Secret Access Key**, and your **Account ID**.

3. **Deploy the Worker**:
   ```sh
   cd infra/preview-worker
   bunx wrangler deploy        # uses wrangler.toml; binds both buckets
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
