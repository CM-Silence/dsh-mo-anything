#!/usr/bin/env bash
set -euo pipefail

runtime=$1
output=$2
mkdir -p "$output"
for tool in ffmpeg ffprobe; do
  gzip -n -9 -c "$runtime/$tool" > "$output/$tool.gz"
done
printf '{\n  "ffmpeg": { "bytes": %s, "sha256": "%s" },\n  "ffprobe": { "bytes": %s, "sha256": "%s" }\n}\n' \
  "$(stat -c %s "$runtime/ffmpeg")" "$(sha256sum "$runtime/ffmpeg" | cut -d' ' -f1)" \
  "$(stat -c %s "$runtime/ffprobe")" "$(sha256sum "$runtime/ffprobe" | cut -d' ' -f1)" > "$output/manifest.json"
