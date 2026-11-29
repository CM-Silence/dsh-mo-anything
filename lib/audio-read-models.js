import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileSize, materializeGzip } from './bundled-asset.js';

const assets = fileURLToPath(new URL('../audio-models/', import.meta.url));

async function materializeWhisperDecoder(directory, cache, signal) {
  const { sha256, bytes, parts } = JSON.parse(await readFile(path.join(directory, 'decoder.json'), 'utf8'));
  const target = path.join(cache, `whisper-base-decoder-int8-${sha256.slice(0, 16)}.onnx`);
  return materializeGzip({ parts: parts.map((part) => path.join(directory, part)), target, bytes, sha256 }, signal);
}

export async function audioReadModel(mode, directory, signal) {
  try {
    if (mode === 'events') {
      const root = path.join(assets, 'zipformer-small-int8');
      const model = path.join(root, 'model.int8.onnx');
      const labels = path.join(root, 'class_labels_indices.csv');
      if (!(await fileSize(model)) || !(await fileSize(labels))) throw new Error('内置声音模型文件缺失。');
      return { model, labels };
    }
    const root = path.join(assets, 'whisper-base-int8');
    const encoder = path.join(root, 'base-encoder.int8.onnx');
    const tokens = path.join(root, 'base-tokens.txt');
    if (!(await fileSize(encoder)) || !(await fileSize(tokens))) throw new Error('内置语音模型的编码器或词表缺失。');
    const decoder = await materializeWhisperDecoder(root, path.join(directory, 'audio-reader-models'), signal);
    return { encoder, decoder, tokens };
  } catch (error) {
    signal.throwIfAborted();
    throw new Error('无法打开内置音频模型。请检查插件安装是否完整。' + error.message, { cause: error });
  }
}
