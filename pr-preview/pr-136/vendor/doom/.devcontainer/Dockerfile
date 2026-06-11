# Devcontainer for building cloudflare/doom-wasm reproducibly. Based on
# the official emscripten/emsdk image — pins emcc + clang + node so the
# wasm we vendor is byte-identical across machines. The image is only
# used at build time; the runtime grid app is a static-file SPA that has
# no Docker dependency.
#
# Build the image once:
#   docker build -t grid-doom-builder .devcontainer/
# Or open the folder in VS Code → "Reopen in Container".
#
# Pin to a specific emsdk version when the chocolate-doom build is known
# to work — `latest` is fine for now but should be frozen the moment we
# ship our first vendored wasm.

FROM emscripten/emsdk:3.1.74

ENV DEBIAN_FRONTEND=noninteractive

# Build deps for autotools-based projects (chocolate-doom uses
# autoconf/automake). emsdk image already has git, curl, make,
# pkg-config, python3 — we add the autotools chain + extra m4 macro
# packages (autoconf-archive provides AS_IF etc. that chocolate-doom's
# configure.ac depends on) + a couple of small utilities.
RUN apt-get update && apt-get install -y --no-install-recommends \
        autoconf \
        autoconf-archive \
        automake \
        libtool \
        m4 \
        pkg-config \
        gettext \
        bsdmainutils \
        unzip \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Default to the workspace mount path used by both VS Code's devcontainer
# CLI and the plain `docker run -v $(pwd):/workspace …` invocation.
WORKDIR /workspace
