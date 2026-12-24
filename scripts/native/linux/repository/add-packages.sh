#!/bin/bash
# Adds packages to the database in /db (yore.db.tar.gz and yore.files.tar.gz),
# with pacman's own repo-add. publish.ts runs it in a container without a
# network, with the packages in /packages and their sources in /src:
#   add-packages.sh <package file>...
set -euo pipefail
cd /packages
# What root runs of the packages is the one script in the sources, which is
# yore-repository's: there is no hook, nothing of pacman's settings, and no file that is not simply root's.
# (awk has to have seen every line of the list, so one that fails is no pass.)
for package in *.pkg.tar.*; do
  bsdtar --numeric-owner -tvf "$package" | awk -v package="$package" '
    !/^[-dlh]([r-][w-][x-])([r-][w-][x-])([r-][w-][x-]) +[0-9]+ +0 +0 / ||
      /libalpm|etc\/pacman\.d|\.hook( |$)/ ||
      (package !~ /^yore-repository-/ && / \.INSTALL/) { print package ": " $0; bad = 1 }
    END { exit bad || !NR }' >&2 || { echo "$package has what it is not to have" >&2; exit 1; }
done
# An engine is other people's code: it has files in its own places and nowhere else, so
# nothing of it is started by itself, neither by root nor by a session. And it says of
# itself only its own name: `replaces` would put it in the place of another package.
for package in *.pkg.tar.*; do
  [[ $package =~ ^(yore(-[a-z]+)+)-[0-9] ]] || { echo "$package has no name of ours" >&2; exit 1; }
  name=${BASH_REMATCH[1]}
  above='lib/|share/|share/licenses/' says=''
  case $name in
    yore-desktop | yore-repository) continue ;;
    yore-executor) above+='|lib/yore/' own='lib/yore/executor' ;;
    yore-pumpkin) above+='|lib/yore/' own='lib/yore/pumpkin' ;;
    # (The folder for menu entries is empty.)
    yore-wine) above+='|share/applications/' own='bin|lib/wine|share/wine|share/man'
      says='conflict = wine|provides = wine=[0-9a-z.]+' ;;
    yore-wine-fex) above+='|lib/wine/' own='lib/wine/aarch64-windows' ;;
    *) echo "$name is no engine that is known here" >&2; exit 1 ;;
  esac
  files=$(bsdtar -tf "$package")
  if grep -E '(^|/)\.\.(/|$)' <<<"$files" >&2 || grep -vE "^(\.(BUILDINFO|MTREE|PKGINFO)|usr/($above)?|usr/($own|share/licenses/$name)/.*)\$" <<<"$files" >&2; then
    echo "$package has files outside its own places" >&2
    exit 1
  fi
  about=$(bsdtar -xOf "$package" .PKGINFO)
  if grep -E '^(pkgname|pkgbase|replaces|conflict|provides|install) ' <<<"$about" |
    grep -vxE "(pkgname|pkgbase) = $name${says:+|$says}" >&2; then
    echo "$package says that it is another package, or in the place of one" >&2
    exit 1
  fi
done
bsdtar -xOf yore-repository-*.pkg.tar.gz .INSTALL |
  cmp - /src/packaging/arch/repository/yore-repository.install
# One that is older than what is there is left out, and publish.ts sees that.
repo-add --quiet --nocolor --prevent-downgrade /db/yore.db.tar.gz "$@"
rm -f /db/*.old /db/yore.db /db/yore.files
