#!/usr/bin/env bash
# Build Wine 11.0 + wineyore.drv into a BoxedWine FS zip (Wine-$VERSION-wineyore.zip).
# Requires: gcc-multilib, mingw-w64 i686, flex/bison, X11/freetype i386 deps,
#           zip, wine (host, for wineboot of the new prefix).
# Roughly mirrors tools/buildWine/buildAll.sh's do_build for a single version,
# with dlls/wineyore.drv dropped in before configure.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
PC_VENDOR="$(cd "$ROOT/.." && pwd)"
WORK="${WINEYORE_BUILD:-/tmp/wineyore-fs-build}"
VERSION="${WINE_VERSION:-11.0}"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN)}"
BASE_ZIP_URL="${TINYCORE_ZIP_URL:-https://boxedwine.org/v2/5/TinyCore15WineBase.zip}"

mkdir -p "$WORK"
cd "$WORK"

if [[ ! -d wine-git/.git ]]; then
  git clone --depth 1 --branch "wine-$VERSION" https://github.com/wine-mirror/wine.git wine-git
fi

if [[ ! -f TinyCore15WineBase.zip ]]; then
  wget -q -O TinyCore15WineBase.zip "$BASE_ZIP_URL"
fi

# OSS header (wineoss) — optional but BoxedWine recipe expects it.
if [[ ! -f /usr/lib/oss/include/sys/soundcard.h ]]; then
  sudo mkdir -p /usr/lib/oss/include/sys
  if [[ ! -f "$WORK/soundcard.h" ]]; then
    cat >"$WORK/soundcard.h" <<'EOF'
#ifndef SOUNDCARD_H
#define SOUNDCARD_H
#include <linux/soundcard.h>
#endif
EOF
  fi
  sudo cp "$WORK/soundcard.h" /usr/lib/oss/include/sys/soundcard.h
fi

cd wine-git
git fetch --depth 1 origin "wine-$VERSION" 2>/dev/null || true
git checkout -f "wine-$VERSION"
git clean -fdx

# Drop in wineyore.drv sources
rm -rf dlls/wineyore.drv
cp -a "$ROOT/dlls/wineyore.drv" dlls/wineyore.drv

# Register module next to wineandroid / winex11
if ! grep -q 'WINE_CONFIG_MAKEFILE(dlls/wineyore.drv)' configure.ac; then
  if grep -q 'WINE_CONFIG_MAKEFILE(dlls/wineandroid.drv)' configure.ac; then
    sed -i '/WINE_CONFIG_MAKEFILE(dlls\/wineandroid.drv)/a WINE_CONFIG_MAKEFILE(dlls/wineyore.drv)' configure.ac
  else
    sed -i '/WINE_CONFIG_MAKEFILE(dlls\/winex11.drv)/a WINE_CONFIG_MAKEFILE(dlls/wineyore.drv)' configure.ac
  fi
fi

autoconf

echo "==> configure Wine $VERSION (i386)"
export CC="${CC:-gcc} -m32"
export CXX="${CXX:-g++} -m32"
export PKG_CONFIG_PATH="/usr/lib/i386-linux-gnu/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
export PKG_CONFIG_LIBDIR="/usr/lib/i386-linux-gnu/pkgconfig"
./configure LDFLAGS="-s" \
  CFLAGS="-DNDEBUG -O2 -msse2 -march=pentium4 -mfpmath=sse" \
  --without-cups --without-pulse --without-dbus --without-sane \
  --without-udev --without-usb --without-xshape --without-xshm \
  --without-alsa --prefix=/opt/wine --disable-tests
echo "==> make -j$JOBS"
make -j"$JOBS"

echo "==> install into $WORK/tmp_install"
rm -rf "$WORK/tmp_install"
mkdir -p "$WORK/tmp_install"
make install DESTDIR="$WORK/tmp_install"
if [[ -d "$WORK/tmp_install/opt/wine" ]]; then
  :
elif [[ -d "$WORK/tmp_install/usr/local" ]]; then
  mkdir -p "$WORK/tmp_install/opt"
  mv "$WORK/tmp_install/usr/local" "$WORK/tmp_install/opt/wine" || true
fi

cd "$WORK/tmp_install"
if [[ ! -d opt/wine ]]; then
  echo "error: install tree missing opt/wine" >&2
  find . -maxdepth 3 -type d | head -40 >&2
  exit 1
fi

if [[ ! -f opt/wine/lib/wine/i386-windows/wineyore.drv ]] && \
   [[ ! -f opt/wine/lib/wine/wineyore.drv ]]; then
  echo "error: wineyore.drv PE missing after install" >&2
  find opt/wine -name 'wineyore*' >&2 || true
  exit 1
fi
if [[ ! -f opt/wine/lib/wine/i386-unix/wineyore.so ]] && \
   [[ ! -f opt/wine/lib/wine/wineyore.so ]]; then
  echo "error: wineyore.so unixlib missing after install" >&2
  find opt/wine -name 'wineyore*' >&2 || true
  exit 1
fi

# Guest resolver → the vnet gateway, NOT a public nameserver.
#
# The upstream TinyCore base ships `nameserver 8.8.8.8`. Yore's vnet answers the
# manifest-driven internal zones (irc.buzz.internal, aim.buzz.internal — see
# js/vnet/proxy/dns.ts) on its own DNS server at the gateway, so a guest that
# asks 8.8.8.8 can never resolve them: the query is off-LAN, Yore raises the
# "route through a relay?" prompt, and the Buzz IRC/OSCAR proxies are
# unreachable by name. Measured with mIRC: `/server irc.buzz.internal 6667`
# produced real socket traffic to 8.8.8.8 and never reached the proxy.
#
# This is generic guest configuration, not app knowledge — every guest program's
# resolver reads this file. 10.0.2.1 is the vnet default gateway
# (js/vnet/config.ts DEFAULT_CONFIG.gatewayCidr); baking it here is the
# trade-off of fixing this in the image, so a NON-default gatewayCidr still
# needs the host-side write.
mkdir -p etc
printf 'nameserver 10.0.2.1\n' > etc/resolv.conf

mkdir -p home/username
printf '%s' "$VERSION" > wineVersion.txt
printf 'Wine %s + wineyore.drv' "$VERSION" > name.txt
cp "/tmp/Boxedwine-yore-build/tools/buildWine/version.txt" version.txt 2>/dev/null || \
  printf 'yore-wineyore\n' > version.txt
printf 'Wine %s with wineyore.drv (Yore rootless)\n' "$VERSION" > build.txt

if [[ -d opt/wine/lib/wine/i386-unix ]]; then
  rm -f opt/wine/lib/wine/i386-unix/winemenubuilder.exe.so
  if [[ -f opt/wine/lib/wine/i386-unix/libwine.so.1 ]]; then
    rm -f opt/wine/lib/wine/i386-unix/libwine.so.1
    printf 'libwine.so.1.0' > opt/wine/lib/wine/i386-unix/libwine.so.1.link
  fi
fi

# Host wineboot → prefix under home/username/.wine, then Graphics=yore.
export WINEPREFIX="$WORK/tmp_install/home/username/.wine"
export WINEARCH=win32
HOST_WINE="$WORK/tmp_install/opt/wine/bin/wine"
if [[ -x "$HOST_WINE" ]]; then
  echo "==> wineboot (host) with built Wine"
  rm -rf "$WINEPREFIX"
  mkdir -p "$(dirname "$WINEPREFIX")"
  WINEDEBUG=-all "$HOST_WINE" wineboot -u || true
else
  echo "warn: host wine binary missing; expecting an existing prefix" >&2
fi

mkdir -p "$WINEPREFIX"
# BoxedWine FS encodes dosdevices as plain files, not zip symlinks named c:/z:.
rm -f "$WINEPREFIX/dosdevices/c:" "$WINEPREFIX/dosdevices/z:" \
  "$WINEPREFIX/dosdevices/c(_colon_).link" "$WINEPREFIX/dosdevices/z(_colon_).link"
mkdir -p "$WINEPREFIX/dosdevices"
printf '%s' '../drive_c' >"$WINEPREFIX/dosdevices/c(_colon_).link"
printf '%s' '/' >"$WINEPREFIX/dosdevices/z(_colon_).link"

# BoxedWine's zip FS mtimes often disagree with host wineboot's stamp, which
# re-triggers "Wine configuration is being updated" on every guest launch.
# Wine treats the literal "disable" as skip-updates.
printf 'disable\n' >"$WINEPREFIX/.update-timestamp"

# Registry: Graphics=yore
USER_REG="$WINEPREFIX/user.reg"
if [[ -f "$USER_REG" ]]; then
  if grep -q '\[Software\\\\Wine\\\\Drivers\]' "$USER_REG"; then
    if grep -q '"Graphics"=' "$USER_REG"; then
      sed -i 's/"Graphics"=".*"/"Graphics"="yore"/' "$USER_REG"
    else
      sed -i '/\[Software\\\\Wine\\\\Drivers\]/a "Graphics"="yore"' "$USER_REG"
    fi
  else
    cat >>"$USER_REG" <<'EOF'

[Software\\Wine\\Drivers]
"Graphics"="yore"
EOF
  fi
  # Host wineboot may bake Z:\tmp\… font paths — rewrite to guest layout.
  sed -i 's|Z:\\\\tmp\\\\wineyore-fs-build\\\\tmp_install\\\\opt\\\\wine\\\\share\\\\wine\\\\fonts\\\\|Z:\\\\opt\\\\wine\\\\share\\\\wine\\\\fonts\\\\|g' "$USER_REG"
fi

# Copy PE into system32 for the prefix (wineboot may already have linked it).
SYS32="$WINEPREFIX/drive_c/windows/system32"
mkdir -p "$SYS32"
if [[ -f opt/wine/lib/wine/i386-windows/wineyore.drv ]]; then
  cp -a opt/wine/lib/wine/i386-windows/wineyore.drv "$SYS32/wineyore.drv"
fi

OUT="$WORK/Wine-$VERSION-wineyore.zip"
cp "$WORK/TinyCore15WineBase.zip" "$OUT"
# -y: store symlinks as symlinks (don't follow z: → / into the host FS).
# -q: quiet. Update in place over the TinyCore base.
zip -uryq "$OUT" *

# Build artifact name stays gitignored; shipping name is boxedwine.zip (Git LFS).
cp "$OUT" "$PC_VENDOR/Wine-$VERSION-wineyore.zip"
cp "$OUT" "$PC_VENDOR/boxedwine.zip"
echo "OK: $OUT"
echo "    $PC_VENDOR/Wine-$VERSION-wineyore.zip  (gitignored build name)"
echo "    $PC_VENDOR/boxedwine.zip             (shipping FS — git add via LFS)"
ls -la "$OUT" "$PC_VENDOR/boxedwine.zip"
find opt/wine -name 'wineyore*' -ls
ls -la "$WINEPREFIX/dosdevices/"
