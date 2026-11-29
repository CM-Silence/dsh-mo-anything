#!/usr/bin/env bash
set -euo pipefail

# Run on Linux with Zig 0.17.1, GCC, make, pkgconf, NASM, Meson 1.12.1, Ninja and tar with zstd support.
platform=$1
source_archive=$(realpath "$2")
dav1d_source_package=$(realpath "$3")
work=$(realpath "$4")
jobs=${5:-4}
script_dir=$(cd -- "$(dirname -- "$0")" && pwd)
zig=$(realpath "$(command -v zig)")

case "$platform" in
  linux-arm64)
    arch=aarch64 target_os=linux meson_os=linux target=aarch64-linux-musl
    ldflags='-static -Wl,-s'
    ;;
  darwin-arm64)
    arch=aarch64 target_os=darwin meson_os=darwin target=aarch64-macos.11.0
    ldflags='-Wl,-S'
    ;;
  darwin-x64)
    arch=x86_64 target_os=darwin meson_os=darwin target=x86_64-macos.10.15
    ldflags='-Wl,-S'
    ;;
  *) printf '%s\n' "Unsupported build target: $platform" >&2; exit 2 ;;
esac

nm_tool=nm
if [[ "$target_os" == darwin ]]; then
  nm_tool=${MO_FFMPEG_BUILD_NM:-llvm-nm}
fi

mkdir -p "$work/source" "$work/deps" "$work/dav1d" "$work/build"
tar -xf "$source_archive" --strip-components=1 -C "$work/source"
tar -xf "$dav1d_source_package" -C "$work/deps"
tar -xf "$work/deps/mingw-w64-dav1d/dav1d-1.5.4.tar.xz" --strip-components=1 -C "$work/dav1d"

{
  printf '#!/usr/bin/env bash\n'
  cat <<'EOF'
args=()
for flag in "$@"; do
  # FFmpeg passes these Apple linker flags on Darwin. Zig already links this way.
  [[ "$flag" == '-Wl,-dynamic,-search_paths_first' ]] || args+=("$flag")
done
EOF
  printf 'exec %q cc -target %q -fno-sanitize=all "${args[@]}"\n' "$zig" "$target"
} > "$work/target-cc"
printf '#!/usr/bin/env bash\nexec %q ar "$@"\n' "$zig" > "$work/target-ar"
printf '#!/usr/bin/env bash\nexec %q ranlib "$@"\n' "$zig" > "$work/target-ranlib"
chmod +x "$work/target-cc" "$work/target-ar" "$work/target-ranlib"
cat > "$work/dav1d-cross.ini" <<EOF
[binaries]
c = '$work/target-cc'
ar = '$work/target-ar'
ranlib = '$work/target-ranlib'
nasm = 'nasm'

[host_machine]
system = '$meson_os'
cpu_family = '$arch'
cpu = '$arch'
endian = 'little'

[properties]
needs_exe_wrapper = true
EOF

meson setup "$work/dav1d-build" "$work/dav1d" --cross-file "$work/dav1d-cross.ini" \
  --prefix="$work/install" --libdir=lib -Dbuildtype=release -Ddefault_library=static \
  -Denable_tools=false -Denable_tests=false
meson compile -C "$work/dav1d-build" -j "$jobs"
meson install -C "$work/dav1d-build"
export PKG_CONFIG_PATH="$work/install/lib/pkgconfig"

cd "$work/build"
bash "$script_dir/configure-readers.sh" "$work/source" \
  --enable-cross-compile --target-os="$target_os" --arch="$arch" --host-cc=gcc \
  --cc="$work/target-cc" --ar="$work/target-ar" --ranlib="$work/target-ranlib" --nm="$nm_tool" \
  --disable-shared --enable-static --disable-stripping --pkg-config-flags=--static --extra-ldflags="$ldflags"
make -j "$jobs"
bash "$script_dir/package-executables.sh" "$work/build" "$work/package"
