# Third-party notices

## dsh-mo-image

The image generation and editing implementation is derived from
[dsh-mo-image](https://github.com/CM-Silence/dsh-mo-image).

Copyright (c) 2026 CM-Silence. The MIT license text is included in [LICENSE](LICENSE).

## dsh-codex-selector

The media selector's Codex rail uses the palette and visual effects adapted by
`dsh-mo-image` from [dsh-codex-selector](https://github.com/CM-Silence/dsh-codex-selector).

Copyright (c) 2026 ABING1111 and CM-Silence. The MIT license text is included in [LICENSE](LICENSE).

## Offline audio reading

Audio event tagging uses k2-fsa’s Zipformer Small INT8 model and the Apache-2.0
sherpa-onnx runtime. Speech transcription uses OpenAI's multilingual Whisper
Base weights under the MIT license, exported to INT8 ONNX by k2-fsa. See the
[model sources and licenses](https://github.com/CM-Silence/dsh-mo-anything/tree/v0.4.0/audio-models).
These components are optional and installed on demand with the user's approval.

## FFmpeg and dav1d

The optional `ffmpeg` and `ffprobe` downloads use FFmpeg 9.0.3 under LGPL-2.1-or-later
and the dav1d 1.5.4 AV1 decoder under BSD-2-Clause. The Linux build uses musl libc.
The Windows build includes libwinpthread. The [corresponding source, build instructions and license notices](https://github.com/CM-Silence/dsh-mo-anything/tree/v0.4.0/vendor/ffmpeg)
are available alongside the executables in the original release.
