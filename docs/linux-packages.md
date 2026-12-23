# Publishing the Linux desktop's packages

For whoever has the key, on a Mac. What the repository is, and how a computer gets
it, is in [linux-desktop.md](linux-desktop.md#the-repository).

The key is on this Mac and on no server: whoever has it installs what they like, as
root, on every computer that has the repository. The workflow only builds.

**Nothing is published yet, and there is no key.**

## Once

1. `brew install gnupg gh`, and `gh auth login`.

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
   computer gets the repository", and commit it with `yore.asc`. Without it
   `make-package.sh` makes no `yore-repository`.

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
gh workflow run linux-packages.yml --ref main      # hours
gh run list --workflow linux-packages.yml          # its number, once it is done
bun scripts/native/linux/repository/publish.ts <number>    # the first time: --first-release
```

The last fetches the packages, shows what would change on the computers, and signs
nothing before the number of the release is typed. If the upload breaks off, the same
with `--finish` goes on.

The runner that builds is shared with jobs that run what pull requests bring. To rely on
nothing but this Mac, build here instead, with Docker, from a clean checkout of `main`:

```sh
export YORE_LINUX_VOLUME=yore-release YORE_LINUX_IMAGE=yore-release YORE_LINUX_BASE=yore-release-base
scripts/native/linux/build.sh && scripts/native/linux/make-package.sh ~/yore-packages
bun scripts/native/linux/repository/publish.ts --packages ~/yore-packages
```

What it checks before it asks:

- The packages are ours, for this architecture, newer than what is served, and built
  from a commit on `main`. The scripts they run as root are those of that commit.
- What is served is signed by us, and is the last release signed on this Mac
  (`~/.local/state/yore-packages/signed.json`). An older one, or another, is refused:
  somebody with the bucket may have put it back. After a move to another Mac, or if you
  know why, the message says what to add.
- The key that signs is one the computers have by now.

It cannot see whether the programs in a package are what the sources say.

## Another key

A computer learns of a new subkey from a new `yore-repository`, which has to be signed
with one that it knows.

- **The first subkey got out, or this Mac is lost.** Take the folder from the drive (as
  `GNUPGHOME`), revoke the first (`gpg --edit-key "$KEY"`: `key 1`, `revkey`, `save`),
  add a third, export `yore.asc`, and import the second as above with
  `--export-secret-subkeys`. Raise `pkgrel` in `packaging/arch/repository/PKGBUILD`,
  build, and publish at once with `--key <the second>`. A computer refuses the first
  from when it has that update.
- **A change without haste.** Publish the `yore-repository` with the new subkey first,
  signed with the old one. Some weeks later sign with the new one: a computer that saw
  no update in between has to install `yore-repository` by hand again, and its window
  says so.
- **The primary key got out.** There is no way but a new repository key, installed by
  hand on every computer.
