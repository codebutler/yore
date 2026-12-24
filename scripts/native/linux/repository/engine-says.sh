#!/bin/bash
# Refuses an engine's package for what it says of itself:
#   engine-says.sh <package name> <its .PKGINFO>
# That file comes out of the engine's build, and everything of the database is
# taken from it. repo-add makes a variable of its own of whatever stands before
# the `=`, and pacman reads more loosely than makepkg writes. So nothing is looked
# for in it: every line has to be one that is known here, written as makepkg does.
set -euo pipefail
name=$1 about=$2
refuse() { echo "$name: $*" >&2; exit 1; }
[ "$(LC_ALL=C tr -d '\n -~' <"$about" | wc -c)" -eq 0 ] || refuse "what it says of itself is no plain text"
case $name in
  # What pacman is to know instead of Wine from Arch: never both.
  yore-wine) stands_for=wine ;;
  *) stands_for= ;;
esac
LC_ALL=C awk -v name="$name" -v stands_for="$stands_for" '
  function no() { print name " says: " $0; bad = 1 }
  /^#/ { next }
  !/^[a-z]+ = [^ =%][^%]*$/ { no(); next }
  { key = $1; value = substr($0, length(key) + 4); count[key]++ }
  key == "pkgname" || key == "pkgbase" { if (value != name) no(); next }
  key == "pkgver" { if (value !~ /^[0-9][0-9a-z.]*-[0-9]+$/) no(); next }
  key == "xdata" { if (value != "pkgtype=pkg") no(); next }
  key == "conflict" { if (!stands_for || value != stands_for) no(); next }
  key == "provides" {
    if (!stands_for || index(value, stands_for "=") != 1 ||
        substr(value, length(stands_for) + 2) !~ /^[0-9][0-9a-z.]*$/) no()
    next
  }
  key !~ /^(pkgdesc|url|builddate|packager|size|arch|license|depend|optdepend|makedepend)$/ { no() }
  END {
    if (count["pkgname"] != 1 || count["pkgbase"] != 1 || count["pkgver"] != 1) {
      print name " has to say its name and its version once"
      bad = 1
    }
    exit bad
  }' "$about" >&2 || refuse "that is not for an engine to say"
