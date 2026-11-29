# Toolchain for vendor/basiliskii/build.sh: Infinite Mac's Dockerfile minus
# Rust. build.sh copies _em_build_mpfr.sh from the macemu checkout beside it.
FROM ubuntu:24.04
RUN apt update && apt install -y python3 cmake git build-essential autoconf \
    libsdl1.2-dev libsdl2-dev wget lzip curl yacc xz-utils
RUN git clone https://github.com/emscripten-core/emsdk.git /emsdk && cd /emsdk \
    && ./emsdk install 4.0.22 && ./emsdk activate 4.0.22 \
    && echo "source /emsdk/emsdk_env.sh" >> $HOME/.bashrc
COPY _em_build_mpfr.sh /tmp/_em_build_mpfr.sh
RUN bash /tmp/_em_build_mpfr.sh
