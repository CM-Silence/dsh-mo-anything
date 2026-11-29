#!/usr/bin/env bash
set -euo pipefail

# Run with GCC, musl-gcc, make, pkgconf, NASM, Meson, Ninja and tar with zstd support.
source_archive=$(realpath "$1")
dav1d_source_package=$(realpath "$2")
work=$(realpath "$3")
jobs=${4:-4}
script_dir=$(cd -- "$(dirname -- "$0")" && pwd)

mkdir -p "$work/source" "$work/deps" "$work/dav1d" "$work/build" "$work/runtime"
tar -xf "$source_archive" --strip-components=1 -C "$work/source"
tar -xf "$dav1d_source_package" -C "$work/deps"
tar -xf "$work/deps/mingw-w64-dav1d/dav1d-1.5.4.tar.xz" --strip-components=1 -C "$work/dav1d"

compiler=${CC:-musl-gcc}
CC="$compiler" LDFLAGS="${LDFLAGS:+$LDFLAGS }-static" \
  meson setup "$work/dav1d-build" "$work/dav1d" --prefix="$work/install" --libdir=lib \
  -Dbuildtype=release -Ddefault_library=static -Denable_tools=false -Denable_tests=false
meson compile -C "$work/dav1d-build" -j "$jobs"
meson install -C "$work/dav1d-build"
export PKG_CONFIG_PATH="$work/install/lib/pkgconfig"

cd "$work/build"
bash "$script_dir/configure-readers.sh" "$work/source" \
  --target-os=linux --arch=x86_64 --cc="$compiler" --host-cc=gcc --disable-shared --enable-static \
  --pkg-config-flags=--static --extra-ldflags=-static
make -j "$jobs"
strip --strip-unneeded ffmpeg -o "$work/runtime/ffmpeg"
strip --strip-unneeded ffprobe -o "$work/runtime/ffprobe"

bash "$script_dir/package-executables.sh" "$work/runtime" "$work/package"
