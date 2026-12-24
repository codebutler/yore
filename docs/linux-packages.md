# Publishing the Linux desktop's packages

For whoever has the key, on a Mac. What the repository is, and how a computer gets
it, is in [linux-desktop.md](linux-desktop.md#the-repository).

The key is on this Mac and on no server: whoever has it installs what they like, as
root, on every computer that has the repository. The packages are built on this Mac too,
and nothing that was built elsewhere is signed: our CI runners are shared with jobs that
run what pull requests bring.

**Nothing is published yet, and there is no key.**

## Once

1. `brew install gnupg`, Docker (Desktop, OrbStack or another) for an Apple chip, and
   the Bun that the repository asks for.

2. Make the key, with a passphrase and *two* subkeys that sign. In bash or zsh, in the
   checkout:

   ```sh
   export GNUPGHOME=~/yore-key; mkdir -m 700 "$GNUPGHOME"
   gpg --quick-gen-key "Yore packages" ed25519 cert never
   KEY=$(gpg --list-keys --with-colons | awk -F: '/^fpr/ { print $10; exit }')
   gpg --quick-add-key "$KEY" ed25519 sign never
   gpg --quick-add-key "$KEY" ed25519 sign never
   gpg --armor --export "$KEY" > packaging/arch/repository/yore.asc
   gpg --list-keys --with-subkey-fingerprint
   FIRST=<the fingerprint of the first subkey>
   gpg --armor --export-secret-subkeys "$FIRST!" > "$GNUPGHOME/first.key"
   gpgconf --kill all; unset GNUPGHOME
   gpg --import ~/yore-key/first.key
   ```

   Copy the folder `~/yore-key` to two drives that stay in a drawer, and delete it
   here. It has the primary key, the second subkey and the revocation certificate.
   Only the first subkey is on this Mac now. None of them has an end date: a key that
   ends stops every update of every computer that has the repository.

3. Write the fingerprint of the primary key (`echo $KEY`) into linux-desktop.md, "A
   computer gets the repository", and commit it with `yore.asc` to
   `main`.

4. In Cloudflare, make the bucket `yore-pacman` and an R2 token that may read and
   write objects in that bucket alone. Put its two keys into the Keychain; each command
   asks for one:

   ```sh
   security add-generic-password -s yore-packages -a access-key-id -w
   security add-generic-password -s yore-packages -a secret-access-key -w
   ```

5. Add the bucket to `infra/production/wrangler.toml`, not before it is there (the
   Worker is not deployed otherwise):

   ```toml
   [[r2_buckets]]
   binding = "PACMAN"
   bucket_name = "yore-pacman"
   ```

## Each release

```sh
bun scripts/native/linux/repository/publish.ts    # the first time: --first-release
```

It takes the newest commit of `main` (or the one that is named, if it is on `main`), in a
checkout of its own: what is changed in this folder does not come into it. The program
itself runs from this folder, and refuses to when it is not as in `main`. It builds the
packages in containers, shows commit, versions and sizes, and signs nothing before the
number of the release is typed. GnuPG runs outside of the containers, which see neither
the key nor the keys of the bucket.

- **Time:** a release starts with nothing that an earlier build left, so that it cannot be
  an old Skia or somebody's trial. Expect about two hours on an M1 Pro with nothing else to do
  (measured one by one, not as a whole: Skia 30 minutes, Bun 30, the desktop and its apps
  10 to 20, and the container and the other libraries). `JOBS=8` before the command uses more
  of the Mac than the usual 4.
- **Disk:** keep 40 GB free. The container is 11 GB, what is built in it up to 15 GB, the
  root filesystem it starts from 0.8 GB, the packages 0.4 GB (another 0.4 to
  upload). All but the root filesystem (`~/.cache/yore-linux/rootfs`) is removed
  afterwards; Docker may keep the layers of the container until it needs the place
  (`docker builder prune`).
- **Meanwhile:** a container can reach what listens on this Mac, on `localhost` too, and
  the build runs code of others. Close what takes orders there without asking for a
  password, such as a browser with a debugging port or a development server.
- One release at a time: a second run says so. Ctrl+C ends the build and its container.
- If the build fails, or no number is typed, the command goes on from there when it is
  given that commit again. If the upload breaks off, it does with `--finish`. What a
  release that is given up leaves is the volume and the images `yore-release-<commit>`, and
  its packages beside `signed.json`.
- It is for aarch64 only, like the repository.

What it checks:

- What is served is signed by us, and is the last release signed on this Mac
  (`~/.local/state/yore-packages/signed.json`). An older one, or another, is refused:
  somebody with the bucket may have put it back. After a move to another Mac, or if you
  know why, the message says what to add. It is looked at once more before the upload.
- There is one `yore-desktop` and one `yore-repository`, newer than what is served, and
  at most one of each engine. What root runs of them is the script of `yore-repository`: no hook, nothing in `/etc/pacman.d`, and
  no file with setuid or setgid or of another owner than root.
- What is signed is what was shown: each package has the sha256 that the database names.
- The keys in `yore-repository` are those of `yore.asc`, and the one that signs is known to
  the computers by now.

**What others bring into it.** Pinned by hash or commit, and checked: the sources of Skia,
SDL, Yoga, libdatachannel, Mbed TLS and our Bun with what it is made of, those of the
engines and the compiler of Wine's Windows files, the crates and npm packages (by their
lock files), and rustup. Not pinned:

- Arch Linux ARM's packages (compilers, FFmpeg and other libraries, the Bun that Bun is
  built with): the newest of the day, as Yore has to fit what computers have. pacman checks
  their signatures. The root filesystem is checked against the signer's fingerprint.
- The Rust that builds our Bun: a nightly named by its date, which rustup checks against
  what the same server says.
- GnuPG in the Debian container that checks the root filesystem: Debian's newest, signed.

## Another key

A computer learns of a new subkey from a new `yore-repository`, which has to be signed
with one that it knows.

- **The first subkey got out, or this Mac is lost.** Take the folder from the drive (as
  `GNUPGHOME`), revoke the first (`gpg --edit-key "$KEY"`: `key 1`, `revkey`, `save`),
  add a third, export `yore.asc`, and import the second as above with
  `--export-secret-subkeys`. Raise `pkgrel` in `packaging/arch/repository/PKGBUILD`,
  commit both to `main`, and publish at once with `--key <the second>`.

  It refuses the first time, as what is served is signed with a key that is revoked now,
  or by a stranger, and says what to add: `--accept-served <sha256>`. Nothing of that
  database is taken over, not even a package that it has beside ours. The new one has what
  is built here, all of a higher version than what it names. If it names
  a version that none of ours can be higher than, somebody made it so: take `yore.db` out
  of the bucket in Cloudflare, move `signed.json` away, and say `--first-release`.

  A computer refuses the first subkey from when it has that update. It also refuses to go
  back to a Yore that was signed with it.
- **A change without haste.** Publish the `yore-repository` with the new subkey first,
  signed with the old one. Some weeks later sign with the new one: a computer that saw
  no update in between has to install `yore-repository` by hand again, and its window
  says so.
- **The primary key got out.** There is no way but a new repository key, installed by
  hand on every computer.

## The engines

Five packages change with what they are made of and not with Yore, and are only on
computers whose user has let an app install them: `yore-wine` and `yore-wine-fex`
(`packaging/arch/wine` and `wine-fex`), `yore-executor`, `yore-pumpkin` and
`yore-champagne`. On ARM they
come from nowhere else. `publish.ts` reads the version in each recipe and builds and
publishes those that are not served in it yet; the others stay in the database as they
are. So a change to a recipe needs a higher `pkgver` or `pkgrel`, or nobody gets it.

- One whose recipe names no commit yet, or a version that is no finished release (a
  release candidate of Wine), is left out, and the command says so.
- The first release with all of them takes some hours more, and about 12 GB more while it
  builds: Wine alone takes an hour or more and 8 GB.
- After `--accept-served` one that has the same version as a served one is left out until
  its `pkgrel` is higher: what is served may be a stranger's, and a name is never used
  twice. Computers that have it keep it. An update without it is out sooner, as Wine
  need not be built for it.
- `yore-wine` needs `yore-wine-fex`, so it is left out where that is.
- What builds them is other people's code. Each is built in a container with a volume and
  a folder of its own, away from `yore-desktop`, and only its one package is taken from
  there. `add-packages.sh` names the folders each may have files in. Another one, which a
  new version of an engine may bring, has to be added there first.
- An engine's package speaks for itself alone. The database takes `replaces`, `provides` and
  `conflict` out of the package, and with `replaces = yore-desktop` pacman would offer an engine
  to every computer in the desktop's place. So `engine-says.sh` takes no line of its `.PKGINFO`
  that is not known there and written as makepkg does, and only Wine may stand for another
  package, `wine`. Before anything is signed, `publish.ts` reads both databases again and holds
  them to the same.

Without publishing, `scripts/native/linux/build-wine.sh <folder>` and
`build-emulators.sh <folder> executor pumpkin champagne` build them.
