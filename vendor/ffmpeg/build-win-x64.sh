#!/usr/bin/env bash
set -euo pipefail

# Run with MSYS2 UCRT64 and GCC, make, pkgconf, and NASM on PATH.
# Inputs are the upstream FFmpeg source archive and the pinned MSYS2 dav1d package.
source_archive=$(realpath "$1")
dav1d_package=$(realpath "$2")
work=$(realpath "$3")
jobs=${4:-4}
script_dir=$(cd -- "$(dirname -- "$0")" && pwd)

mkdir -p "$work/source" "$work/deps" "$work/build" "$work/runtime"
tar -xf "$source_archive" --strip-components=1 -C "$work/source"
tar -xf "$dav1d_package" -C "$work/deps"
dep=$(cygpath -m "$work/deps/ucrt64")
printf '%s\n' "prefix=$dep" 'Name: dav1d' 'Description: AV1 decoder' 'Version: 1.5.4' \
  'Libs: -L"${prefix}/lib" -ldav1d' 'Cflags: -I"${prefix}/include"' > "$work/deps/dav1d.pc"
export PKG_CONFIG_PATH=$(cygpath -m "$work/deps")

cd "$work/build"
bash "$script_dir/configure-readers.sh" "$work/source" \
  --target-os=mingw32 --arch=x86_64 --enable-shared --disable-static \
  --enable-w32threads --disable-pthreads --extra-ldflags=-static-libgcc

make -j "$jobs"
for binary in ffmpeg.exe ffprobe.exe libav*/*-[0-9]*.dll libsw*/*-[0-9]*.dll; do
  strip --strip-unneeded "$binary" -o "$work/runtime/$(basename "$binary")"
done
cp "$work/deps/ucrt64/bin/libdav1d-7.dll" "$work/runtime/"
cp "$(dirname -- "$(command -v gcc)")/libwinpthread-1.dll" "$work/runtime/"
