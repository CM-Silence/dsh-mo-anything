# Optional offline audio models

| Model | Attribution | Official distribution | License |
|---|---|---|---|
| Zipformer Small INT8 audio tagging (2024-04-15) | k2-fsa and icefall contributors | [Model card](https://huggingface.co/k2-fsa/sherpa-onnx-zipformer-small-audio-tagging-2024-04-15) · [Release archive](https://github.com/k2-fsa/sherpa-onnx/releases/download/audio-tagging-models/sherpa-onnx-zipformer-small-audio-tagging-2024-04-15.tar.bz2) | [Apache-2.0](zipformer-small-int8/LICENSE) |
| Whisper Base INT8 multilingual | OpenAI. ONNX export by k2-fsa / sherpa-onnx | [Original model](https://github.com/openai/whisper#license) · [ONNX export](https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base) | [MIT](whisper-base-int8/LICENSE) |

The reader checks local files before asking for permission to install missing components. Approved downloads use the [v0.4.0 assets](https://github.com/CM-Silence/dsh-mo-anything/tree/v0.4.0/audio-models). The [manifest](../lib/reader-manifest.js) records file sizes, SHA-256 digests and the order of the two Whisper decoder gzip slices. The original expanded decoder remains usable without the slices.

The models and the platform-specific [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) runtime are stored under `$DSH_HOME/mo-anything/audio-reader-models/` independently of plugin updates.
