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
bsdtar -xOf yore-repository-*.pkg.tar.gz .INSTALL |
  cmp - /src/packaging/arch/repository/yore-repository.install
# One that is older than what is there is left out, and publish.ts sees that.
repo-add --quiet --nocolor --prevent-downgrade /db/yore.db.tar.gz "$@"
rm -f /db/*.old /db/yore.db /db/yore.files
