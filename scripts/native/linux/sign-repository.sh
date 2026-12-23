#!/bin/bash
# Signs the repository make-repository.sh has made, in its folder:
#   sign-repository.sh --repository <folder> --public-key <file> [--previous <folder>]
#
# Everything it signs is looked at first, and nothing of it is run. The database
# may name the packages in the folder, as they are, and besides them only what
# is served now, unchanged: --previous holds that database (yore.db and
# yore.files), its signatures, and the package yore-repository it names. Without
# --previous this is a first release.
#
# The secret key is $YORE_PACMAN_SIGNING_KEY (armored; its passphrase, if any,
# in $YORE_PACMAN_SIGNING_PASSPHRASE): one signing subkey, of the key whose
# public part is <file>. Computers that have the repository must know it by now,
# or none of them can update any more: it has to be in that yore-repository.
#
# It needs GnuPG, tar and awk, no network, and leaves no key behind.
set -euo pipefail
repository="" public="" previous=""
while [ $# -gt 0 ]; do
  case $1 in
    --repository) repository=$2 ;;
    --public-key) public=$2 ;;
    --previous) previous=$2 ;;
    *) echo "sign-repository.sh: what is $1?" >&2; exit 64 ;;
  esac
  shift 2
done
[ -d "$repository" ] && [ -n "$public" ] || { sed -n '2,3p' "$0" >&2; exit 64; }
[ -s "$public" ] || { echo "There is no public key at $public" >&2; exit 78; }
[ -n "${YORE_PACMAN_SIGNING_KEY:-}" ] || { echo "There is no signing key (YORE_PACMAN_SIGNING_KEY)" >&2; exit 78; }
fail() { echo "Not signed: $*" >&2; exit 1; }

work="$(mktemp -d)"
secret="$work/secret" known="$work/known" served="$work/served"
trap 'for home in "$secret" "$known" "$served"; do gpgconf --homedir "$home" --kill all 2>/dev/null || true; done; rm -rf "$work"' EXIT
mkdir -m 700 "$secret" "$known" "$served"
(
  umask 077
  printf 'batch\nno-tty\n' | tee "$known/gpg.conf" "$served/gpg.conf" > "$secret/gpg.conf"
  if [ -n "${YORE_PACMAN_SIGNING_PASSPHRASE:-}" ]; then
    printf '%s' "$YORE_PACMAN_SIGNING_PASSPHRASE" > "$secret/passphrase"
    printf 'pinentry-mode loopback\npassphrase-file %s\n' "$secret/passphrase" >> "$secret/gpg.conf"
  fi
)
printf '%s\n' "$YORE_PACMAN_SIGNING_KEY" | gpg --homedir "$secret" --quiet --import

# The keys of a keyring that can sign, one fingerprint a line; of the secret ones
# only those whose secret part is there.
signers() {
  gpg --homedir "$1" "$2" --with-colons | awk -F: '
    /^(pub|sub|sec|ssb):/ { signs = $12 ~ /s/ && $2 !~ /[re]/ && $15 != "#" }
    /^fpr:/ && signs { print $10; signs = 0 }'
}
signer="$(signers "$secret" --list-secret-keys)"
[ "$(wc -w <<< "$signer")" = 1 ] ||
  fail "YORE_PACMAN_SIGNING_KEY has to hold one key that can sign, and holds $(wc -w <<< "$signer")"
gpg --homedir "$known" --quiet --import "$public"
signers "$known" --list-keys | grep -qxF "$signer" || fail "$signer is not in $public"

# (bsdtar, which packed it all, writes down more than GNU tar knows.)
quiet_tar() { tar --warning=no-unknown-keyword "$@"; }
separator="$(printf '\001')"
# A database, one package a line, in an order of its own.
records() {
  quiet_tar -tzf "$1" | grep -vxE '[^/]+/((desc|files)?)' >&2 && fail "$1 holds something else than packages"
  quiet_tar -xzOf "$1" --wildcards '*/desc' |
    awk -v separator="$separator" '
      $0 == "%FILENAME%" && n++ { printf "\n" }
      { printf "%s%s", $0, separator }
      END { if (n) printf "\n" }' | sort
}
# The line after `name` in each record.
field() {
  awk -F "$separator" -v name="%$1%" '{ for (i = 1; i < NF; i++) if ($i == name) { print $(i + 1); next } print "" }'
}

records "$repository/yore.db" > "$work/new"
records "$repository/yore.files" | cmp -s - "$work/new" || fail "yore.db and yore.files name other packages"
: > "$work/old"
if [ -n "$previous" ]; then
  for part in db files; do
    gpg --homedir "$known" --quiet --verify "$previous/yore.$part.sig" "$previous/yore.$part" 2>/dev/null ||
      fail "yore.$part as it is served is not signed by a key in $public"
  done
  records "$previous/yore.db" > "$work/old"
  # What the computers that have the repository know.
  keys="$(grep "%NAME%${separator}yore-repository$separator" "$work/old" || true)"
  [ -n "$keys" ] || fail "no yore-repository is served, so no computer knows this key"
  package="$previous/$(field FILENAME <<< "$keys")"
  echo "$(field SHA256SUM <<< "$keys")  $package" | sha256sum --check --quiet - || fail "$package is not the one that is served"
  quiet_tar -xzOf "$package" usr/share/pacman/keyrings/yore.gpg | gpg --homedir "$served" --quiet --import
  signers "$served" --list-keys | grep -qxF "$signer" ||
    fail "computers do not know $signer yet. Publish a yore-repository that has it first, signed with a key they know"
  while IFS= read -r name; do
    field NAME < "$work/new" | grep -qxF -- "$name" || fail "$name is served now, and would be gone"
  done < <(field NAME < "$work/old")
fi

# Each package is new, and in the folder, or served, and as it was.
: > "$work/named"
while IFS= read -r record; do
  grep -qxF -- "$record" "$work/old" && continue
  name="$(field FILENAME <<< "$record")"
  [[ "$name" =~ ^[A-Za-z0-9@._+:-]+\.pkg\.tar\.(zst|gz|xz)$ ]] && [ -f "$repository/$name" ] || fail "there is no package $name"
  echo "$(field SHA256SUM <<< "$record")  $repository/$name" | sha256sum --check --quiet - || fail "$name is not the package that is named"
  ! field FILENAME < "$work/old" | grep -qxF -- "$name" || fail "$name is served already, and is another"
  echo "$name" >> "$work/named"
done < "$work/new"
printf 'yore.db\nyore.files\n' >> "$work/named"
(cd "$repository" && ls -A) | sort | cmp -s - <(sort "$work/named") || fail "$repository holds more than it names"

while IFS= read -r name; do
  gpg --homedir "$secret" --quiet --local-user "$signer!" --output "$repository/$name.sig" --detach-sign "$repository/$name"
  gpg --homedir "$known" --quiet --verify "$repository/$name.sig" "$repository/$name" 2>/dev/null || fail "$name: the signature is wrong"
done < "$work/named"
echo "Signed by $signer:"
ls -l "$repository"
