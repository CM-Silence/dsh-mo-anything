# Optional FFmpeg and ffprobe

The plugin starts these programs as local subprocesses. Builds include common audio and video decoders, offline input protocols, format probing, frame extraction and audio resampling. See the [configured components](configure-readers.sh) for the full list.

The reader reuses installed tools or requests permission to install the required files for Windows x64, macOS x64 and arm64, or Linux x64 and arm64. Downloads come from the [v0.4.0 build](https://github.com/CM-Silence/dsh-mo-anything/tree/v0.4.0/vendor/ffmpeg/bin) and are verified against the [manifest](../../lib/reader-manifest.js) before use under `$DSH_HOME/mo-anything/media-tools/`. The macOS executables use the operating system's libraries. Apple Silicon executables have ad hoc signatures.

## Sources and licenses

- FFmpeg 9.0.3 uses [LGPL-2.1-or-later](licenses/COPYING.LGPLv2.1). The [original source directory](https://github.com/CM-Silence/dsh-mo-anything/tree/v0.4.0/vendor/ffmpeg/source) includes the release archive, detached signature, release key and MSYS2 source package for dav1d.
- dav1d 1.5.4 uses [BSD-2-Clause](licenses/dav1d.COPYING) and includes a [patent notice](licenses/dav1d.PATENTS). The MSYS2 source package includes the [upstream dav1d source](https://code.videolan.org/videolan/dav1d/-/tree/1.5.4) and the Windows package recipe.
- The Windows binaries include the [MSYS2 UCRT64 libwinpthread runtime](https://packages.msys2.org/package/mingw-w64-ucrt-x86_64-libwinpthread), version `13.0.0.r560.g3197fc7d6-1`. See the [libwinpthread license notices](licenses/libwinpthread.COPYING).
- Linux x64 statically links musl libc 1.2.4. See the [musl license and notices](licenses/musl.COPYING). Linux arm64 statically links the musl shipped with [Zig 0.17.1](https://ziglang.org/download/). The [Zig license](licenses/zig.COPYING) and [its musl notices](licenses/zig-musl.COPYING) are included.

| Archive | SHA-256 |
| --- | --- |
| `source/ffmpeg-9.0.3.tar.xz` | `ca9648b3add91f598ae8fecdddc18d8e58adc210efff22fd14a3ed39664aa7da` |
| `source/dav1d.src.tar.zst` | `dd7bdbd140996eb26e857c2cfe80d0952641c997a5826c15d5bb204571d2518e` |
| `mingw-w64-ucrt-x86_64-dav1d-1.5.4-1-any.pkg.tar.zst` | `ccf26c6f29fd36f5692d57fd5e0fe3becec492e0b875fd5e04f47a9582eb8b37` |

## Rebuild the packaged tools

Restore the original `source/` directory from v0.4.0 and create the target directories under `bin/` first. Run the commands below from the `vendor/ffmpeg` directory. The number at the end sets the parallel build jobs. Use fresh build directories outside the package before copying the outputs.

On Windows x64, use MSYS2 UCRT64 with GCC, make, pkgconf, NASM and tar with zstd support. Obtain the pinned [dav1d 1.5.4-1 binary package](https://repo.msys2.org/mingw/ucrt64/mingw-w64-ucrt-x86_64-dav1d-1.5.4-1-any.pkg.tar.zst) or rebuild it from the included MSYS2 source package.

```sh
work=$(mktemp -d)
bash build-win-x64.sh source/ffmpeg-9.0.3.tar.xz mingw-w64-ucrt-x86_64-dav1d-1.5.4-1-any.pkg.tar.zst "$work" 8
cp "$work"/runtime/* bin/win32-x64/
```

On Linux x64, use GCC, musl-gcc, make, pkgconf, NASM, Meson, Ninja and tar with zstd support. `package/` contains the compressed executable files and the checksums used for local extraction.

```sh
work=$(mktemp -d)
bash build-linux-x64.sh source/ffmpeg-9.0.3.tar.xz source/dav1d.src.tar.zst "$work" 8
cp "$work"/package/* bin/linux-x64/
```

Build Linux arm64 and both macOS targets from a Linux host using Zig 0.17.1, GCC, make, pkgconf, NASM, Meson 1.12.1, Ninja and tar with zstd support. The macOS targets use `llvm-nm` to inspect Mach-O symbols. Set `MO_FFMPEG_BUILD_NM` to its path if it is installed under a versioned name.

```sh
for target in linux-arm64 darwin-x64 darwin-arm64; do
  work=$(mktemp -d)
  bash build-cross-readers.sh "$target" source/ffmpeg-9.0.3.tar.xz source/dav1d.src.tar.zst "$work" 8
  cp "$work"/package/* "bin/$target/"
done
```
