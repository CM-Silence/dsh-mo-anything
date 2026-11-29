# Bundled offline audio models

| Model | Attribution | Official distribution | License |
|---|---|---|---|
| Zipformer Small INT8 audio tagging (2024-04-15) | k2-fsa and icefall contributors | [Model card](https://huggingface.co/k2-fsa/sherpa-onnx-zipformer-small-audio-tagging-2024-04-15) · [Release archive](https://github.com/k2-fsa/sherpa-onnx/releases/download/audio-tagging-models/sherpa-onnx-zipformer-small-audio-tagging-2024-04-15.tar.bz2) | [Apache-2.0](zipformer-small-int8/LICENSE) |
| Whisper Base INT8 multilingual | OpenAI. ONNX export by k2-fsa / sherpa-onnx | [Original model](https://github.com/openai/whisper#license) · [ONNX export](https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base) | [MIT](whisper-base-int8/LICENSE) |

The packages contain the upstream INT8 weights and their label or token files. The Whisper decoder is stored as consecutive slices of one gzip stream to fit GitHub's file size limit. Its manifest records the slice order, uncompressed size and SHA-256. The plugin verifies the reconstructed decoder before caching it. [Decoder manifest](whisper-base-int8/decoder.json)

The native Node.js runtime is installed as a platform dependency of the plugin. [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)
